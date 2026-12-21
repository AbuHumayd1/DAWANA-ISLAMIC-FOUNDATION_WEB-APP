from django.contrib.auth import get_user_model
from django.contrib.auth.models import Permission
from django.test import TestCase, override_settings
from rest_framework.test import APIClient
from dic.test_participant_portal import PortalFixtures, TEST_DELIVERY

from . import recitation
from .models import Audit, Event


@override_settings(DIC_COMPETITIONS_ENABLED=True, **TEST_DELIVERY)
class LiveHifzTests(PortalFixtures, TestCase):
    def test_full_hifz_round_private_judges_and_scoped_screens(self):
        model = get_user_model()
        host = model.objects.create_superuser(username='hifz-host', password='test-only')
        judge_perm = Permission.objects.get(content_type__app_label='dic_competitions', codename='judge_event')
        judges = [model.objects.create_user(username=f'hifz-judge-{i}', is_staff=True)
                  for i in range(4)]
        for user in judges:
            user.user_permissions.add(judge_perm)
        staff, *desks = [APIClient() for _ in range(5)]
        staff.force_login(host)
        for desk, user in zip(desks, judges):
            desk.force_login(user)
        root = '/api/v1/dic/operations/competitions/'
        edition = f'?edition={self.edition.pk}'
        created = staff.post(root + 'events/' + edition, {
            'kind': 'quran', 'name': 'Hifz rehearsal', 'guided': True, 'live_hifz': True,
            'private_projection': True, 'judge_ids': [u.pk for u in judges[:3]],
        }, format='json')
        self.assertEqual(created.status_code, 201, created.data)
        pk = created.data['id']
        path, play = root + f'events/{pk}/' + edition, f'/api/v1/dic/competitions/play/{pk}/'
        desk_path = f'/api/v1/dic/competitions/judges/{pk}/'
        camper, _ = self.login()
        entry = str(self.item.participant_id)
        self.assertEqual(camper.post('/api/v1/dic/participant/quran/',
            {'item_id': self.item.pk, 'event': pk, 'parts': [30]},
            content_type='application/json', HTTP_X_CSRFTOKEN=self.csrf(camper)).status_code, 200)

        def post(client, url, action, expected=200, **extra):
            v = Event.objects.get(pk=pk).version
            res = client.post(url, {'action': action, 'version': v, 'entry': entry, **extra}, format='json')
            self.assertEqual(res.status_code, expected, res.data)
            return res

        def link(role):
            token = post(staff, path, 'issue', role=role).data['token']
            public = APIClient()
            public.credentials(HTTP_AUTHORIZATION='Bearer ' + token)
            return public

        projector = link('display')
        self.assertEqual(APIClient().get(play).status_code, 404)
        self.assertEqual(desks[3].get(desk_path).status_code, 404)
        self.assertEqual(desks[0].get(path).status_code, 403)
        post(desks[0], desk_path, 'call', expected=403)
        post(staff, path, 'call')
        participant = link('participant')
        self.assertEqual(participant.get(play).data['count'], 4)
        for slot in range(4):
            details = {'slot': slot}
            post(projector, play, 'select', expected=403, **details)
            post(participant, play, 'select', **details)
            post(participant, play, 'select', **details)
            self.assertEqual(staff.get(path).data['selected_slot'], slot)
            self.assertNotIn('passage', projector.get(play).data)
            post(staff, path, 'open_selected')
            display = projector.get(play)
            self.assertEqual(display['Cache-Control'], 'no-store')
            self.assertEqual(len(display.data['passage']['lines']), 10)
            self.assertEqual(display.data['question_number'], slot+1)
            for key in ('errors', 'cursor', 'criteria', 'question_marks', 'my_question', 'marks', 'judge_ids', 'interventions'):
                self.assertNotIn(key, display.data)
            for key in ('passage', 'start', 'end', 'entries', 'current_id', 'my_question', 'errors', 'results'):
                self.assertNotIn(key, participant.get(play).data)
            self.assertNotIn('passage', desks[1].get(desk_path).data['my_question'])
            if slot == 0:
                marks = [('hesitation', 1), ('minor_tajweed', 1), ('major_tajweed', 1),
                         ('self_correction', 0), ('judge_correction', 0), ('judge_correction', 0), ('judge_correction', 0)]
                for index, (kind, desk) in enumerate(marks):
                    mark = f'synthetic-mark-{index:02}'
                    p = dict(action_id=mark, kind=kind, cursor=index, **details)
                    if index == 4:
                        post(desks[2], desk_path, 'mark_question', expected=403, **p)
                    post(desks[desk], desk_path, 'mark_question', **p)
                    post(desks[desk], desk_path, 'mark_question', **p)  # response retry
                self.assertTrue(desks[0].get(desk_path).data['closed'])
                self.assertEqual(desks[0].get(desk_path).data['interventions'], 3)
                self.assertEqual(desks[0].get(desk_path).data['my_question']['scores']['Memorisation'], 5.5)
                self.assertEqual(desks[2].get(desk_path).data['my_question']['actions'], [])
                post(desks[0], desk_path, 'undo_question', action_id='synthetic-mark-06', **details)
                self.assertFalse(desks[0].get(desk_path).data['closed'])
                post(desks[0], desk_path, 'mark_question', kind='judge_correction',
                     action_id='synthetic-mark-07', cursor=6, **details)
            else:
                post(desks[0], desk_path, 'complete_question', **details)
            self.assertNotIn('passage', projector.get(play).data)
            for voice, desk in zip((10, 9.5, 10), desks[:3]):
                post(desk, desk_path, 'submit_question', voice=voice, **details)
                post(desk, desk_path, 'submit_question', voice=voice, **details)
                post(desk, desk_path, 'submit_question', expected=400, voice=0, **details)
            self.assertEqual(staff.get(path).data['question_submissions'], 3)
            self.assertNotIn('judge_submissions', desks[0].get(desk_path).data)
            self.assertNotIn('results', projector.get(play).data)
        post(staff, path, 'publish')
        self.assertEqual(participant.get(play).status_code, 404)
        self.assertEqual(projector.get(play).data['results'][0]['score'], 92.54)
        self.assertEqual(Audit.objects.filter(event_id=pk, action='submit_question').count(), 12)
        self.assertEqual(Audit.objects.filter(event_id=pk, action='mark_question').count(), 8)
