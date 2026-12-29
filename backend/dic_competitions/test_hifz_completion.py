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

    def test_two_answered_questions_can_end_early_without_fabricating_unplayed_marks(self):
        host = get_user_model().objects.create_superuser(username='early-host', password='test-only')
        staff = APIClient()
        staff.force_login(host)
        state = recitation.setup([])
        state['question_scoring'] = True
        recitation.register(state, 'sample', 'Synthetic contestant', [30])
        event = Event.objects.create(edition=self.edition, kind='quran', name='Early completion test',
                                     created_by=host, state=state)
        path = f'/api/v1/dic/operations/competitions/events/{event.pk}/?edition={self.edition.pk}'
        desk = f'/api/v1/dic/competitions/judges/{event.pk}/'
        play = f'/api/v1/dic/competitions/play/{event.pk}/'

        def post(client, url, action, expected=200, **fields):
            response = client.post(url, dict(action=action, version=Event.objects.get(pk=event.pk).version,
                                             entry='sample', **fields), format='json')
            self.assertEqual(response.status_code, expected, getattr(response, 'data', None))
            return response.data

        post(staff, path, 'save_judge_panel', judges=[dict(name=f'Judge {i+1}') for i in range(3)], lead_index=0)
        shared = post(staff, path, 'issue_shared_judges')
        joiner = APIClient()
        joiner.credentials(HTTP_AUTHORIZATION='Bearer '+shared['token'])
        judges = []
        for code in shared['codes'].values():
            claimed = joiner.post(desk+'join/', {'code':code}, format='json')
            self.assertEqual(claimed.status_code, 201)
            judge = APIClient()
            judge.credentials(HTTP_AUTHORIZATION='Bearer '+claimed.data['token'])
            judges.append(judge)

        post(staff, path, 'call')
        participant = APIClient()
        participant.credentials(HTTP_AUTHORIZATION='Bearer '+post(staff,path,'issue',role='participant')['token'])
        projector = APIClient()
        projector.credentials(HTTP_AUTHORIZATION='Bearer '+post(staff,path,'issue',role='display')['token'])
        self.assertTrue(staff.get(path).data['can_select'])
        post(staff,path,'finish_contestant_early',expected=400)
        for slot in (0, 1):
            post(participant,play,'select',slot=slot)
            post(staff,path,'open_selected',slot=slot)
            post(judges[0],desk,'mark_question',slot=slot,kind='self_correction',cursor=1,
                 action_id=f'early-private-{slot:04}')
            self.assertEqual(judges[0].get(desk).data['my_question']['scores']['Memorisation'],11.5)
            self.assertEqual(judges[1].get(desk).data['my_question']['scores']['Memorisation'],12.5)
            event.refresh_from_db()
            self.assertEqual(len(event.state['rounds']['sample'][slot]['private_actions']),1)
            export = f'/api/v1/dic/operations/competitions/events/{event.pk}/results/?edition={self.edition.pk}&export=xlsx'
            report = staff.get(export)
            self.assertEqual(report.status_code, 200)
            book = load_workbook(BytesIO(report.content))
            self.assertIsNone(book['Results']['H5'].value)
            self.assertIn('Recorded deductions', book.sheetnames)
            self.assertEqual(book['Recorded deductions'].max_row, slot + 3)
            self.assertIn('Provisional', book['Question review'].cell(slot * 3 + 3, 5).value)
            self.assertIn(judges[0].get(export).status_code, (401, 403))
            post(staff,path,'finish_contestant_early',expected=400)
            post(staff,path,'finish_passage',slot=slot)
            self.assertFalse(staff.get(path).data['can_select'])
            post(participant,play,'select',expected=400,slot=2)
            for judge in judges[:-1]:
                post(judge,desk,'submit_question',slot=slot,voice=10)
            post(staff,path,'finish_contestant_early',expected=400)
            post(judges[-1],desk,'submit_question',slot=slot,voice=10)
            self.assertTrue(staff.get(path).data['can_select'])
            self.assertTrue(participant.get(play).data['can_select'])
            self.assertTrue(staff.get(path).data['can_finish_early'])
            self.assertEqual(staff.get(path).data['answered_count'],slot+1)

        post(participant,play,'select',slot=2)
        post(judges[0],desk,'finish_contestant_early',expected=403)
        ended = post(staff,path,'finish_contestant_early')
        self.assertTrue(ended['early_finished'])
        self.assertFalse(ended['can_select'])
        self.assertIsNone(ended['selected_slot'])
        self.assertFalse(ended['can_finish_early'])
        post(staff,path,'finish_contestant_early')  # idempotent
        self.assertEqual(Audit.objects.filter(event=event,action='finish_contestant_early').count(),1)
        post(staff,path,'open_selected',expected=400)
        post(participant,play,'select',expected=400,slot=3)
        self.assertNotIn('passage',participant.get(play).data)
        self.assertNotIn('results',projector.get(play).data)
        self.assertNotIn('early_finished',projector.get(play).data)
        self.assertEqual(judges[0].get(desk).data['my_assessment']['Memorisation'],46)
        self.assertEqual(judges[1].get(desk).data['my_assessment']['Memorisation'],50)
        post(staff,path,'finalize_results',expected=400)
        for judge in judges:
            self.assertEqual(len(judge.get(desk).data['my_review']),2)
            post(judge,desk,'submit_assessment')
        event.refresh_from_db()
        self.assertEqual(len(event.state['rounds']['sample']),2)
        self.assertEqual(event.state['early_finished']['sample'],2)
        post(staff,path,'finalize_results')
        post(staff,path,'publish')
        result = projector.get(play).data['results'][0]
        self.assertEqual(result['score'],98.67)
        self.assertEqual((result['questions_answered'],result['questions_allocated']),(2,4))
        self.assertNotIn('private_actions',result)

    def test_report_includes_house_for_real_uuid_participant(self):
        from dic.models import House, HouseAllocation
        host = get_user_model().objects.create_superuser(username='house-export-host', password='test-only')
        staff = APIClient()
        staff.force_login(host)
        camper = self.item.participant
        house = House.objects.create(edition=self.edition, name='Synthetic House',
                                     gender=camper.sex.lower(), capacity=20)
        HouseAllocation.objects.create(edition=self.edition, participant=camper, house=house,
                                       status='allocated', allocated_by=host)
        state = recitation.setup([])
        state['question_scoring'] = True
        recitation.register(state, str(camper.pk), camper.full_name, [30])
        event = Event.objects.create(edition=self.edition, kind='quran', name='House report',
                                     created_by=host, state=state)
        url = f'/api/v1/dic/operations/competitions/events/{event.pk}/results/?edition={self.edition.pk}&export=xlsx'
        response = staff.get(url)
        self.assertEqual(response.status_code,200)
        self.assertEqual(load_workbook(BytesIO(response.content))['Results']['D5'].value, 'Synthetic House')

    def test_earned_single_desk_and_reusable_contestant_link(self):
        from . import earned
        host = get_user_model().objects.create_superuser(username='earned-host', password='test-only')
        staff = APIClient()
        staff.force_login(host)
        state = recitation.setup([])
        state.update(earned=True, criteria=earned.LIMITS, question_scoring=True)
        for name in ('first','second'):
            recitation.register(state, name, name, [30])
        event = Event.objects.create(edition=self.edition, kind='quran', name='Earned test', created_by=host, state=state)
        path = f'/api/v1/dic/operations/competitions/events/{event.pk}/?edition={self.edition.pk}'
        desk = f'/api/v1/dic/competitions/judges/{event.pk}/'
        play = f'/api/v1/dic/competitions/play/{event.pk}/'

        def post(client, url, action, expected=200, **fields):
            event.refresh_from_db()
            response = client.post(url, dict(action=action, version=event.version, **fields), format='json')
            self.assertEqual(response.status_code, expected, getattr(response,'data',None))
            return response.data

        judge = APIClient()
        panel = post(staff,path,'save_judge_panel',judges=[dict(name='Collective')])
        token = next(iter(panel['judge_invites'].values()))['token']
        judge.credentials(HTTP_AUTHORIZATION='Bearer '+token)
        player = APIClient()
        player.credentials(HTTP_AUTHORIZATION='Bearer '+post(staff,path,'issue',role='participant',session=True)['token'])
        self.assertIsNone(player.get(play).data['current'])
        post(staff,path,'call',entry='first')
        turn = player.get(play).data['turn']
        post(staff,path,'remove_judge_slot',expected=400,judge_id=-1)
        for slot in range(4):
            post(player,play,'select',turn=turn,slot=slot)
            opened = post(staff,path,'open_selected',entry='first',slot=slot,seconds=0)
            self.assertIsNone(opened['deadline'])
            self.assertNotIn('passage',player.get(play).data)
            post(staff,path,'finish_passage',entry='first',slot=slot,revision=opened['round_id'])
        post(judge,desk,'configure_grading',expected=403,mode='manual')
        post(staff,path,'configure_grading',mode='manual')
        post(staff,path,'call',entry='second')
        post(player,play,'select',expected=400,turn=turn,slot=0)
        self.assertEqual(player.get(play).data['current']['name'],'second')
        work = judge.get(desk).data['work'][0]
        self.assertEqual(work['entry'],'first')
        for row in work['questions']:
            post(judge,desk,'grade_sheet',entry='first',revision=row['revision'],sheet_version=0,field='lines',value=0)
        versions = judge.get(desk).data['work'][0]['versions']
        post(judge,desk,'confirm_sheet',entry='first',versions=versions)
        self.assertEqual(staff.get(path).data['results'][0]['score'],0)
        self.assertNotIn('work',player.get(play).data)
        post(staff,path,'finalize_results',expected=400)
        post(staff,path,'return_sheet',entry='first',judge=str(panel['judge_ids'][0]),reason='Review lines')
        self.assertEqual(staff.get(path).data['results'],[])
        post(judge,desk,'confirm_sheet',entry='first',versions=versions,expected=400)
        fresh = judge.get(desk).data['work'][0]
        self.assertNotEqual(fresh['versions'],versions)
        post(judge,desk,'confirm_sheet',entry='first',versions=fresh['versions'])
        self.assertEqual(staff.get(path).data['results'][0]['score'],0)
        second_turn = player.get(play).data['turn']
        post(player,play,'select',turn=second_turn,slot=0)
        opened = post(staff,path,'open_selected',entry='second',slot=0,seconds=0)
        post(staff,path,'configure_grading',mode='automatic',expected=400)
        work = judge.get(desk).data['work'][0]
        self.assertEqual(work['questions'][0]['grading_mode'],'manual')
        self.assertNotIn('grading_mode',player.get(play).data)
        post(judge,desk,'grade_sheet',entry='second',revision=opened['round_id'],sheet_version=0,
             field='manual_marks',value=dict(Memorisation=50,Accuracy=17,Tajweed=9,Fluency=8))
        self.assertEqual(judge.get(desk).data['work'][0]['questions'][0]['scores']['Memorisation'],50)
        post(staff,path,'finish_passage',entry='second',slot=0,revision=opened['round_id'])
        post(staff,path,'finish_contestant_early',entry='second')
        versions = judge.get(desk).data['work'][0]['versions']
        post(judge,desk,'confirm_sheet',entry='second',versions=versions)
        self.assertEqual(staff.get(path).data['results'][0]['score'],84)
