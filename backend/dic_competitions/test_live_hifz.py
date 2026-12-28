from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from hashlib import sha256
from threading import Barrier

from django.contrib.auth import get_user_model
from django.contrib.auth.models import Permission
from django.db import close_old_connections, connection
from django.test import TestCase, TransactionTestCase, override_settings
from django.utils import timezone
from rest_framework.test import APIClient
from dic.test_participant_portal import PortalFixtures, TEST_DELIVERY

from . import recitation
from .models import Access, Audit, Event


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

        def invite(judge_id):
            issued = post(staff, path, 'issue', role='judge', judge_id=judge_id).data
            desk = APIClient()
            desk.credentials(HTTP_AUTHORIZATION='Bearer ' + issued['token'])
            self.assertEqual(desk.get(desk_path).status_code, 200)
            self.assertNotIn('sessionid', desk.cookies)
            self.assertFalse(Access.objects.filter(digest=sha256(issued['token'].encode()).hexdigest()).exists())
            return desk, issued

        invites = [invite(user.pk) for user in judges[:3]]
        for (x, issued), judge_user in zip(invites, judges):
            self.assertEqual(issued['judge_access_id'], staff.get(path).data['judge_access'][str(judge_user.pk)]['id'])
            post(staff, path, 'issue', role='judge', judge_id=judge_user.pk, expected=400)
            self.assertIn(x.get(path).status_code, (401, 403))
            self.assertEqual(x.get(play).status_code, 404)
            post(x, desk_path, 'call', expected=403)
        second = Event.objects.create(edition=self.edition, kind='quran', name='Other isolated event',
            created_by=host, state=recitation.setup([u.pk for u in judges[:3]]))
        self.assertEqual(invites[0][0].get(f'/api/v1/dic/competitions/judges/{second.pk}/').status_code, 401)
        expired_desk, expired = invites[0]
        Access.objects.filter(pk=expired['judge_access_id']).update(created_at=timezone.now() - timedelta(hours=25))
        self.assertEqual(expired_desk.get(desk_path).status_code, 401)
        old_desk, old = invites[1]
        post(staff, path, 'close_judge_invite', judge_id=judges[1].pk, access_id=old['judge_access_id'])
        self.assertEqual(old_desk.get(desk_path).status_code, 401)
        desks[:3] = [invite(judges[0].pk)[0], invite(judges[1].pk)[0], invites[2][0]]
        post(staff, path, 'close_judge_invite', judge_id=judges[1].pk, access_id=old['judge_access_id'])
        self.assertEqual(desks[1].get(desk_path).status_code, 200)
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
                # Reading position is distinct from mistakes and persists across clients.
                position = dict(slot=slot, mode='move', position=2, tracking_revision=0)
                before = desks[0].get(desk_path).data['my_question']['scores']
                post(desks[1], desk_path, 'track_position', expected=403, **position)
                post(participant, play, 'track_position', expected=403, **position)
                post(projector, play, 'track_position', expected=403, **position)
                post(staff, path, 'track_position', **position)
                for client, url in [(staff, path), (desks[0], desk_path), (desks[1], desk_path), (projector, play)]:
                    self.assertEqual(client.get(url).data['tracking'], {'position': 2, 'paused': False, 'revision': 1})
                self.assertNotIn('tracking', participant.get(play).data)
                self.assertEqual(desks[0].get(desk_path).data['my_question']['scores'], before)
                self.assertEqual(desks[0].get(desk_path).data['interventions'], 0)
                post(desks[0], desk_path, 'track_position', expected=400, **position)
                post(desks[0], desk_path, 'track_position', slot=slot, mode='pause', tracking_revision=1)
                self.assertTrue(projector.get(play).data['tracking']['paused'])
                post(staff, path, 'track_position', expected=400, **dict(position, tracking_revision=2))
                post(staff, path, 'track_position', slot=slot, mode='resume', tracking_revision=2)
                post(desks[0], desk_path, 'track_position', **dict(position, position=1, tracking_revision=3))
                self.assertEqual(projector.get(play).data['tracking']['position'], 1)
                # Local voice tracking has the same role and revision boundaries
                # as manual tracking; no transcript, token or score is projected.
                session = '12345678-1234-1234-1234-123456789abc'
                auto = dict(slot=slot, mode='start_auto', session=session, tracking_revision=4)
                post(desks[1], desk_path, 'track_position', expected=403, **auto)
                post(participant, play, 'track_position', expected=403, **auto)
                post(projector, play, 'track_position', expected=403, **auto)
                self.assertFalse(staff.get(path).data['automatic_tracking_enabled'])
                self.assertFalse(desks[0].get(desk_path).data['automatic_tracking_enabled'])
                post(staff, path, 'track_position', expected=400, **auto)
                post(desks[0], desk_path, 'configure_auto_tracking', expected=403, enabled=True)
                post(projector, play, 'configure_auto_tracking', expected=403, enabled=True)
                post(participant, play, 'configure_auto_tracking', expected=403, enabled=True)
                post(staff, path, 'configure_auto_tracking', expected=400, enabled='true')
                enabled = post(staff, path, 'configure_auto_tracking', enabled=True)
                self.assertTrue(enabled.data['automatic_tracking_enabled'])
                self.assertTrue(desks[0].get(desk_path).data['automatic_tracking_enabled'])
                self.assertNotIn('automatic_tracking_enabled', projector.get(play).data)
                self.assertNotIn('automatic_tracking_enabled', participant.get(play).data)
                post(staff, path, 'track_position', **auto)
                self.assertEqual(projector.get(play).data['tracking'],
                                 {'position': 1, 'paused': False, 'revision': 5, 'mode': 'automatic', 'epoch': 5})
                self.assertNotIn('tracking', participant.get(play).data)
                self.assertNotIn(session, str(projector.get(play).data))
                self.assertNotIn(session, str(desks[1].get(desk_path).data))
                movement = dict(slot=slot, mode='auto_move', session=session, tracking_revision=5, position=4)
                post(desks[0], desk_path, 'track_position', expected=403, **movement)
                post(staff, path, 'track_position', expected=400, **dict(movement, transcript='not allowed'))
                post(staff, path, 'track_position', expected=400, **dict(movement, position=99))
                projector_initial = projector.get(play + '?sync=full').data
                moved = post(staff, path, 'track_position', **movement)
                self.assertTrue(moved.data['tracking_only'])
                self.assertNotIn('passage', moved.data)
                self.assertNotIn('marks', moved.data)
                compact = projector.get(play + '?sync=' + projector_initial['sync_revision'] +
                                        '&tracking_base=' + projector_initial['tracking_base'])
                self.assertTrue(compact.data['tracking_only'])
                self.assertEqual(compact.data['tracking']['position'], 4)
                self.assertNotIn('passage', compact.data)
                self.assertLess(len(compact.content), len(projector.get(play).content))
                self.assertEqual(compact['Cache-Control'], 'no-store')
                full = projector.get(play + '?sync=unknown&tracking_base=wrong-role').data
                self.assertIn('passage', full)
                for client, url in [(staff, path), (desks[0], desk_path), (desks[1], desk_path), (projector, play)]:
                    self.assertEqual(client.get(url).data['tracking']['position'], 4)
                self.assertEqual(desks[0].get(desk_path).data['my_question']['scores'], before)
                self.assertEqual(desks[0].get(desk_path).data['interventions'], 0)
                self.assertFalse(Audit.objects.filter(event_id=pk, details__session=session).exists())
                post(staff, path, 'track_position', expected=400, **movement)
                # A stable same-word match must not generate a write or audit.
                prior_version = Event.objects.get(pk=pk).version
                post(staff, path, 'track_position', **dict(movement, tracking_revision=6))
                self.assertEqual(Event.objects.get(pk=pk).version, prior_version)
                post(desks[0], desk_path, 'track_position', slot=slot, mode='move',
                     position=2, tracking_revision=6)
                post(staff, path, 'track_position', expected=400, **dict(movement, tracking_revision=7))
                post(desks[0], desk_path, 'track_position', expected=403, **dict(auto, tracking_revision=7))
                post(staff, path, 'track_position', **dict(auto, tracking_revision=7))
                post(staff, path, 'track_position', **dict(movement, tracking_revision=8, position=5))
                post(staff, path, 'pause')
                post(staff, path, 'resume')
                after_pause = projector.get(play).data['tracking']
                self.assertNotIn('mode', after_pause)
                post(staff, path, 'track_position', expected=400,
                     **dict(movement, tracking_revision=after_pause['revision']))
                self.assertEqual(projector.get(play).data['tracking']['position'], 5)
                self.assertEqual(desks[0].get(desk_path).data['my_question']['scores'], before)
                # Host disable is independent of scores and does not depend on a
                # potentially stale game version from before a microphone write.
                post(staff, path, 'track_position',
                     **dict(auto, tracking_revision=after_pause['revision']))
                state_before_disable = projector.get(play).data['tracking']
                response = staff.post(path, {'action':'configure_auto_tracking','version':0,'enabled':False},
                                      format='json')
                self.assertEqual(response.status_code, 200, response.data)
                self.assertFalse(response.data['automatic_tracking_enabled'])
                disabled = projector.get(play).data['tracking']
                self.assertEqual(disabled['position'], state_before_disable['position'])
                self.assertNotIn('mode', disabled)
                self.assertFalse(desks[0].get(desk_path).data['automatic_tracking_enabled'])
                post(staff, path, 'track_position', expected=400,
                     **dict(movement, tracking_revision=disabled['revision'], position=7))
                post(desks[0], desk_path, 'track_position', slot=slot, mode='move',
                     position=6, tracking_revision=disabled['revision'])
                self.assertEqual(projector.get(play).data['tracking']['position'], 6)
                self.assertEqual(desks[0].get(desk_path).data['my_question']['scores'], before)
                # The rehearsal endpoint never creates or edits official records.
                snapshot = Event.objects.get(pk=pk)
                audit_count = Audit.objects.count()
                rehearsal_path = '/api/v1/dic/operations/competitions/voice-rehearsal/'
                rehearsal = staff.get(rehearsal_path)
                self.assertEqual(rehearsal.status_code, 200, rehearsal.data)
                self.assertEqual(rehearsal['Cache-Control'], 'no-store')
                self.assertEqual(set(rehearsal.data), {'passage'})
                self.assertEqual(rehearsal.data['passage'], recitation.microphone_rehearsal_passage())
                self.assertEqual(staff.post(rehearsal_path, {}, format='json').status_code, 405)
                self.assertIn(desks[0].get(rehearsal_path).status_code, (401, 403))
                self.assertIn(APIClient().get(rehearsal_path).status_code, (401, 403))
                current = Event.objects.get(pk=pk)
                self.assertEqual(current.state, snapshot.state)
                self.assertEqual(current.version, snapshot.version)
                self.assertEqual(Audit.objects.count(), audit_count)
                marks = [('hesitation', 1), ('minor_tajweed', 1), ('major_tajweed', 1),
                         ('self_correction', 0), ('judge_correction', 2), ('judge_correction', 2), ('judge_correction', 2)]
                for index, (kind, desk) in enumerate(marks):
                    mark = f'synthetic-mark-{index:02}'
                    p = dict(action_id=mark, kind=kind, cursor=index, **details)
                    official = kind in recitation.MEMORY_ACTIONS
                    operation = 'official_intervention' if official else 'mark_question'
                    target = desks[0] if official else desks[desk]
                    post(target, desk_path, operation, **p)
                    post(target, desk_path, operation, **p)  # response retry
                    if index in (4, 6):
                        post(desks[1], desk_path, operation, expected=403,
                             **dict(p, action_id=f'second-judge-mark-{index}'))
                        post(target, desk_path, operation,
                             **dict(p, action_id=f'same-official-mark-{index}'))
                self.assertTrue(desks[0].get(desk_path).data['closed'])
                self.assertEqual(desks[0].get(desk_path).data['interventions'], 3)
                self.assertEqual(desks[0].get(desk_path).data['my_question']['scores']['Memorisation'], 5.5)
                self.assertEqual(desks[2].get(desk_path).data['my_question']['actions'], [])
                self.assertEqual(desks[2].get(desk_path).data['my_question']['scores']['Tajweed'], 30)
                self.assertEqual(desks[1].get(desk_path).data['my_question']['scores']['Tajweed'], 27)
                post(desks[0], desk_path, 'official_undo', action_id='synthetic-mark-06', **details)
                self.assertFalse(desks[0].get(desk_path).data['closed'])
                post(desks[0], desk_path, 'official_intervention', expected=400, kind='judge_correction',
                     action_id='second-judge-mark-6', cursor=6, **details)
                post(desks[0], desk_path, 'official_intervention', kind='judge_correction',
                     action_id='synthetic-mark-07', cursor=5, occurrence=2, generation=1, **details)
            else:
                self.assertEqual(desks[1].get(desk_path).data['interventions'], 0)
                post(desks[1], desk_path, 'complete_question', expected=403, **details)
                post(desks[0], desk_path, 'complete_question', **details)
            self.assertNotIn('passage', projector.get(play).data)
            self.assertNotIn('tracking', projector.get(play).data)
            for voice, desk in zip((10, 9.5, 10), desks[:3]):
                post(desk, desk_path, 'submit_question', voice=voice, **details)
                post(desk, desk_path, 'submit_question', voice=voice, **details)
                post(desk, desk_path, 'submit_question', expected=400, voice=0, **details)
            self.assertEqual(staff.get(path).data['question_submissions'], 3)
            self.assertNotIn('judge_submissions', desks[0].get(desk_path).data)
            self.assertNotIn('results', projector.get(play).data)
        self.assertEqual(staff.get(path).data['assessment_submissions'], [])
        post(staff, path, 'publish', expected=400)
        for desk in desks[:3]:
            self.assertEqual(len(desk.get(desk_path).data['my_review']), 4)
            post(desk, desk_path, 'submit_assessment')
            post(desk, desk_path, 'submit_assessment')
        self.assertEqual(Audit.objects.filter(event_id=pk, action='submit_assessment').count(), 3)
        post(staff, path, 'publish', expected=400)
        post(staff, path, 'finalize_results')
        self.assertNotIn('results', projector.get(play).data)
        post(staff, path, 'publish')
        self.assertEqual(participant.get(play).status_code, 404)
        self.assertEqual(projector.get(play).data['results'][0]['score'], 92.54)
        self.assertEqual(Audit.objects.filter(event_id=pk, action='submit_question').count(), 12)
        self.assertEqual(Audit.objects.filter(event_id=pk, action='mark_question').count(), 3)
        self.assertEqual(Audit.objects.filter(event_id=pk, action='official_intervention').count(), 5)


@override_settings(DIC_COMPETITIONS_ENABLED=True, **TEST_DELIVERY)
class ConcurrentJudgeTests(PortalFixtures, TransactionTestCase):
    def test_simultaneous_same_mistake_counts_once_and_third_closes(self):
        if connection.vendor != 'postgresql':
            self.skipTest('PostgreSQL is required to verify row-lock concurrency.')
        model = get_user_model()
        host = model.objects.create_superuser(username='parallel-hifz-host', password='test-only')
        judge_perm = Permission.objects.get(content_type__app_label='dic_competitions', codename='judge_event')
        judges = []
        for index in range(3):
            judge = model.objects.create_user(username=f'parallel-hifz-{index}', is_staff=True)
            judge.user_permissions.add(judge_perm)
            judges.append(judge)
        state = recitation.setup([judge.pk for judge in judges])
        state['question_scoring'] = True
        recitation.register(state, 'synthetic-entry', 'Synthetic', [30])
        recitation.apply(state, 'call', {'entry': 'synthetic-entry'})
        recitation.choose_question(state, 'synthetic-entry', 0)
        recitation.open_selection(state, {'entry': 'synthetic-entry'})
        event = Event.objects.create(edition=self.edition, kind='quran', name='Concurrent marking',
                                     created_by=host, state=state)
        desk_path = f'/api/v1/dic/competitions/judges/{event.pk}/'
        desks = [APIClient() for _ in judges]
        for desk, judge in zip(desks, judges):
            desk.force_login(judge)

        def mark(desk, identifier, cursor, operation='official_intervention'):
            return desk.post(desk_path, dict(action=operation, entry='synthetic-entry', slot=0,
                             kind='judge_correction', cursor=cursor, action_id=identifier), format='json')

        for cursor in range(2):
            self.assertEqual(mark(desks[0], f'before-barrier-{cursor:02}', cursor).status_code, 200)
        # Concurrent independently assessed memory deduction does not share
        # annotations or advance official interventions.
        self.assertEqual(mark(desks[1], 'independent-private-mark', 2, 'mark_question').status_code, 200)
        self.assertEqual(desks[2].get(desk_path).data['my_question']['actions'], [])
        clone = APIClient()
        clone.force_login(judges[0])
        lead_desks = [desks[0], clone]
        ready = Barrier(2)

        def concurrent(i):
            close_old_connections()
            try:
                ready.wait(timeout=10)
                res = mark(lead_desks[i], f'same-mistake-from-{i}', 2)
                return res.status_code, res.data.get('interventions')
            finally:
                close_old_connections()

        with ThreadPoolExecutor(max_workers=2) as pool:
            self.assertEqual(list(pool.map(concurrent, range(2))), [(200, 3), (200, 3)])
        event.refresh_from_db()
        passage = event.state['rounds']['synthetic-entry'][0]
        self.assertTrue(passage['closed'])
        self.assertEqual(recitation.official_interventions(passage), 3)
        self.assertEqual(recitation.live_scores(event.state, passage, str(judges[2].pk))['Memorisation'], 6.5)
        self.assertEqual(Audit.objects.filter(event=event, action='official_intervention').count(), 3)
        self.assertEqual(Audit.objects.filter(event=event, action='mark_question').count(), 1)
        self.assertEqual(recitation.live_scores(event.state, passage, str(judges[1].pk))['Memorisation'], 6.5)
