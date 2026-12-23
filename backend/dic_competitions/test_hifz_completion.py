from io import BytesIO
from django.contrib.auth import get_user_model
from django.test import TestCase, override_settings
from rest_framework.test import APIClient
from openpyxl import load_workbook
from dic.test_participant_portal import PortalFixtures, TEST_DELIVERY
from .models import Event, Audit
from . import recitation


@override_settings(DIC_COMPETITIONS_ENABLED=True, **TEST_DELIVERY)
class HifzCompletionTests(PortalFixtures, TestCase):
    def test_shared_join_final_assessments_all_categories_and_exports(self):
        host = get_user_model().objects.create_superuser(username='completion-host', password='test-only')
        staff = APIClient()
        staff.force_login(host)
        for parts in ([30], [1, 2], [3, 4, 5]):
            with self.subTest(parts=parts):
                state = recitation.setup([])
                state['question_scoring'] = True
                # Synthetic direct allocation, not real camper data.
                recitation.register(state, 'sample', '=Synthetic contestant', parts)
                event = Event.objects.create(edition=self.edition, kind='quran', name='Completion test',
                                             created_by=host, state=state)
                path = f'/api/v1/dic/operations/competitions/events/{event.pk}/?edition={self.edition.pk}'
                export = f'/api/v1/dic/operations/competitions/events/{event.pk}/results/?edition={self.edition.pk}'
                desk = f'/api/v1/dic/competitions/judges/{event.pk}/'
                play = f'/api/v1/dic/competitions/play/{event.pk}/'

                def post(client, url, action, expected=200, **fields):
                    response = client.post(url, dict(action=action, version=Event.objects.get(pk=event.pk).version,
                                                     entry='sample', **fields), format='json')
                    self.assertEqual(response.status_code, expected, getattr(response, 'data', None))
                    return response.data

                post(staff, path, 'save_judge_panel',
                     judges=[dict(name=f'Judge {i+1}') for i in range(4)], lead_index=0)
                shared = post(staff, path, 'issue_shared_judges')
                joiner = APIClient()
                joiner.credentials(HTTP_AUTHORIZATION='Bearer '+shared['token'])
                self.assertEqual(joiner.get(desk).status_code, 401)
                self.assertEqual(joiner.get(play).status_code, 404)
                self.assertEqual(joiner.post(desk+'join/', {'code':'INVALIDCODE!'}, format='json').status_code, 404)
                early_report = staff.get(export+'&export=xlsx')
                self.assertEqual(early_report.status_code, 200, early_report.content[:300])
                judges = []
                for code in shared['codes'].values():
                    claimed = joiner.post(desk+'join/', {'code':code}, format='json')
                    self.assertEqual(claimed.status_code, 201, claimed.data)
                    client = APIClient()
                    client.credentials(HTTP_AUTHORIZATION='Bearer '+claimed.data['token'])
                    self.assertEqual(client.get(desk).status_code, 200)
                    self.assertNotIn('judge_access', client.get(desk).data)
                    self.assertEqual(joiner.post(desk+'join/', {'code':code}, format='json').status_code, 404)
                    denied = client.get(export+'&export=xlsx')
                    self.assertIn(denied.status_code, (401,403), denied.content[:300])
                    judges.append(client)

                post(staff, path, 'call')
                participant = APIClient()
                participant.credentials(HTTP_AUTHORIZATION='Bearer '+post(staff,path,'issue',role='participant')['token'])
                projector = APIClient()
                projector.credentials(HTTP_AUTHORIZATION='Bearer '+post(staff,path,'issue',role='display')['token'])
                number = 4 if len(parts)==1 else 6
                for slot in range(number):
                    if slot == 0:
                        post(staff, path, 'select_question', slot=slot)
                    else:
                        post(participant, play, 'select', slot=slot)
                    post(staff, path, 'open_selected')
                    self.assertNotIn('passage',participant.get(play).data)
                    self.assertEqual(len(projector.get(play).data['passage']['lines']),10 if len(parts)==1 else 15)
                    post(judges[1], desk, 'mark_question', slot=slot, kind='minor_tajweed',
                         action_id=f'private-marking-{slot:04}')
                    self.assertEqual(judges[0].get(desk).data['my_question']['scores']['Tajweed'], 30)
                    self.assertEqual(judges[1].get(desk).data['my_question']['scores']['Tajweed'], 29)
                    post(staff,path,'finish_passage',slot=slot)
                    for judge in judges:
                        post(judge,desk,'submit_question',slot=slot,voice=10)
                    if slot < number-1:
                        post(judges[0],desk,'submit_assessment',expected=400)
                self.assertEqual(staff.get(path).data['assessment_submissions'], [])
                post(staff,path,'publish',expected=400)
                for judge in judges:
                    data=judge.get(desk).data
                    self.assertEqual(len(data['my_review']),number)
                    self.assertNotIn('judge_assessments',data)
                    post(judge,desk,'submit_assessment')
                    post(judge,desk,'submit_assessment')
                self.assertEqual(Audit.objects.filter(event=event,action='submit_assessment').count(),4)
                self.assertNotIn('results',projector.get(play).data)
                report=staff.get(export+'&export=xlsx')
                self.assertEqual(report.status_code,200)
                self.assertIn('no-store',report['Cache-Control'])
                book=load_workbook(BytesIO(report.content))
                self.assertEqual(book['Results']['C5'].data_type,'s')
                self.assertEqual(book['Results']['C5'].value,'=Synthetic contestant')
                self.assertTrue(staff.get(export+'&export=pdf').content.startswith(b'%PDF'))
                printed=staff.get(export+'&export=print')
                self.assertTrue(printed.content.startswith(b'%PDF'))
                self.assertTrue(printed['Content-Disposition'].startswith('inline'))
                post(staff,path,'publish',expected=400)
                post(staff,path,'finalize_results')
                self.assertNotIn('results',projector.get(play).data)
                post(staff,path,'publish')
                self.assertEqual(projector.get(play).data['results'][0]['score'],99.75)
                self.assertEqual(participant.get(play).status_code,404)
