from django.contrib.auth import get_user_model
from django.test import TestCase, override_settings
from rest_framework.test import APIClient
from dic.test_participant_portal import PortalFixtures, TEST_DELIVERY
from .models import Audit, Event
from . import recitation


@override_settings(DIC_COMPETITIONS_ENABLED=True, **TEST_DELIVERY)
class NamedJudgeTests(PortalFixtures, TestCase):
    def test_passwordless_named_judges_are_event_scoped_and_revocable(self):
        users = get_user_model()
        host = users.objects.create_superuser(username='named-host', password='test-only')
        count = users.objects.count()
        staff = APIClient()
        staff.force_login(host)
        state = recitation.setup([])
        state['question_scoring'] = True
        event = Event.objects.create(edition=self.edition, kind='quran', name='Named judge test', created_by=host, state=state)
        path = f'/api/v1/dic/operations/competitions/events/{event.pk}/?edition={self.edition.pk}'
        desk_path = f'/api/v1/dic/competitions/judges/{event.pk}/'

        def action(operation, status=200, **fields):
            r = staff.post(path, dict(action=operation, version=Event.objects.get(pk=event.pk).version, **fields), format='json')
            self.assertEqual(r.status_code, status, r.data)
            return r.data

        for name in ['Aminah', 'Bilal', 'Maryam']:
            action('add_judge_slot', name=name)
        action('add_judge_slot', status=400, name='aminah')
        self.assertEqual(users.objects.count(), count)
        event.refresh_from_db()
        ids = event.state['judge_ids']
        self.assertEqual(ids, [-1, -2, -3])
        clients = []
        invites = []
        for slot in ids:
            invite = action('issue', role='judge', judge_id=slot)
            client = APIClient()
            client.credentials(HTTP_AUTHORIZATION='Bearer ' + invite['token'])
            r = client.get(desk_path)
            self.assertEqual(r.status_code, 200, r.data)
            self.assertEqual(r.data['judge_name'], event.state['judge_slots'][str(slot)])
            self.assertNotIn('sessionid', client.cookies)
            self.assertNotIn('judge_slots', r.data)
            self.assertEqual(client.post(desk_path, {'action':'add_judge_slot', 'name':'untrusted'}, format='json').status_code, 403)
            self.assertIn(client.get(path).status_code, (401,403))
            clients.append(client)
            invites.append(invite)
        action('close_judge_invite', judge_id=ids[0], access_id=invites[0]['judge_access_id'])
        self.assertEqual(clients[0].get(desk_path).status_code, 401)
        self.assertEqual(clients[1].get(desk_path).status_code, 200)
        action('remove_judge_slot', judge_id=ids[1])
        self.assertEqual(clients[1].get(desk_path).status_code, 401)
        action('add_judge_slot', name='Khadijah')
        event.refresh_from_db()
        self.assertEqual(event.state['judge_ids'], [-1,-3,-4])
        self.assertTrue(Audit.objects.filter(event=event, action='add_judge_slot', details__judge_slot=-4).exists())
        # Three independent named judges can complete the same passage while
        # retaining distinct private marks and an audit identity without users.
        judges = []
        for slot in event.state['judge_ids']:
            if slot == -3:
                judges.append(clients[2])
                continue
            invite = action('issue', role='judge', judge_id=slot)
            client = APIClient()
            client.credentials(HTTP_AUTHORIZATION='Bearer ' + invite['token'])
            judges.append(client)
        event.refresh_from_db()
        recitation.register(event.state, 'synthetic', 'Synthetic contestant', [30])
        recitation.apply(event.state, 'call', {'entry': 'synthetic'})
        recitation.choose_question(event.state, 'synthetic', 0)
        recitation.open_selection(event.state, {'entry': 'synthetic'})
        event.save(update_fields=['state'])
        play_path = f'/api/v1/dic/competitions/play/{event.pk}/'
        projector = APIClient()
        projector.credentials(HTTP_AUTHORIZATION='Bearer '+action('issue',role='display')['token'])
        participant = APIClient()
        participant.credentials(HTTP_AUTHORIZATION='Bearer '+action('issue',role='participant')['token'])
        before_bytes = after_bytes = polls = 0
        revisions = []
        for client,url in [(staff,path), *((judge,desk_path) for judge in judges), (projector,play_path),(participant,play_path)]:
            token = 'full'
            for _ in range(6):
                old = client.get(url)
                new = client.get(url+('&' if '?' in url else '?')+'sync='+token)
                self.assertEqual((old.status_code,new.status_code),(200,200))
                before_bytes += len(old.content)
                after_bytes += len(new.content)
                polls += 1
                data = new.json()
                if token != 'full':
                    self.assertTrue(data['unchanged'])
                    self.assertEqual(set(data),{'unchanged','sync_revision','server_time','version'})
                token = data['sync_revision']
            revisions.append(token)
        self.assertLess(after_bytes,before_bytes)
        print(f'Conditional Hifz: {polls} GETs each, {before_bytes} -> {after_bytes} bytes ({100*(before_bytes-after_bytes)/before_bytes:.1f}% lower JSON payload)')
        details = dict(entry='synthetic', slot=0)
        def mark(client, operation, **extra):
            result = client.post(desk_path, dict(action=operation, **details, **extra), format='json')
            self.assertEqual(result.status_code, 200, result.data)
            return result.data
        mark(judges[0], 'mark_question', kind='minor_tajweed', action_id='private-tajweed-001', cursor=0)
        self.assertEqual(judges[1].get(desk_path).data['my_question']['scores']['Tajweed'], 30)
        updated = judges[0].get(desk_path+'?sync='+revisions[1]).json()
        self.assertNotIn('unchanged',updated)
        # Private marks cannot force the public or number-only device to
        # download a passage or infer the marked criterion. Versions still
        # advance for subsequent stale-write protection.
        for client, revision in ((projector, revisions[4]), (participant, revisions[5])):
            unchanged = client.get(play_path+'?sync='+revision).json()
            self.assertTrue(unchanged['unchanged'])
            self.assertEqual(set(unchanged),{'unchanged','sync_revision','server_time','version'})
            self.assertEqual(unchanged['version'], updated['version'])
        # Public reading-position tracking must still update the projector.
        mark(judges[0], 'track_position', mode='move', position=2, tracking_revision=0)
        tracked = projector.get(play_path+'?sync='+revisions[4]).json()
        self.assertNotIn('unchanged',tracked)
        self.assertEqual(tracked['tracking'], {'position':2,'paused':False,'revision':1})
        self.assertTrue(participant.get(play_path+'?sync='+revisions[5]).json()['unchanged'])
        self.assertEqual(updated['my_question']['scores']['Tajweed'],29)
        saved = judges[1].get(desk_path).data['my_question']
        peer_revision = judges[1].get(desk_path+'?sync=full').data['sync_revision']
        host_revision = staff.get(path+'&sync=full').data['sync_revision']
        public_revision = projector.get(play_path+'?sync=full').data['sync_revision']
        participant_revision = participant.get(play_path+'?sync=full').data['sync_revision']
        changed = mark(judges[0], 'mark_question', kind='judge_correction', action_id='private-memory-judge-a', cursor=0)
        self.assertEqual(judges[1].get(desk_path).data['my_question'], saved)
        for client,url,revision in ((judges[1],desk_path,peer_revision), (projector,play_path,public_revision),
                                    (participant,play_path,participant_revision)):
            compact = client.get(url+'?sync='+revision).data
            self.assertTrue(compact['unchanged'])
            self.assertEqual(compact['version'], changed['version'])
            self.assertEqual(set(compact), {'unchanged','sync_revision','server_time','version'})
        self.assertIn('judge_assessments', staff.get(path+'&sync='+host_revision).data)
        self.assertEqual(judges[1].get(desk_path).data['errors'], [])
        self.assertEqual(judges[0].get(desk_path).data['interventions'], 0)
        mark(judges[1], 'mark_question', kind='judge_correction', action_id='private-memory-judge-b', cursor=0)
        self.assertEqual(judges[1].get(desk_path).data['my_question']['scores']['Memorisation'], 10.5)
        peer_revision = judges[1].get(desk_path+'?sync=full').data['sync_revision']
        changed = mark(judges[0], 'undo_question', action_id='private-memory-judge-a')
        compact = judges[1].get(desk_path+'?sync='+peer_revision).data
        self.assertTrue(compact['unchanged'])
        self.assertEqual(compact['version'], changed['version'])
        self.assertEqual(judges[0].get(desk_path).data['my_question']['scores']['Memorisation'], 12.5)
        self.assertEqual(judges[1].get(desk_path).data['my_question']['scores']['Memorisation'], 10.5)
        self.assertEqual(staff.get(path).data['judge_assessments'][str(event.state['judge_ids'][1])]['actions'][0]['id'], 'private-memory-judge-b')
        self.assertNotIn('judge_assessments', judges[2].get(desk_path).data)
        mark(judges[2], 'mark_question', kind='self_correction', action_id='private-self-judge-c', cursor=0)
        self.assertEqual(judges[2].get(desk_path).data['my_question']['scores']['Memorisation'],11.5)
        for cursor in range(3):
            mark(judges[0], 'official_intervention', kind='judge_correction', action_id=f'named-correction-00{cursor}', cursor=cursor)
        self.assertTrue(judges[2].get(desk_path).data['closed'])
        self.assertEqual(judges[1].get(desk_path).data['my_question']['scores']['Memorisation'], 6.5)
        self.assertEqual(judges[2].get(desk_path).data['my_question']['scores']['Memorisation'], 6.5)
        self.assertEqual(judges[2].get(desk_path).data['my_question']['actions'][0]['cost'], 1)
        mark(judges[1], 'undo_question', action_id='private-memory-judge-b')
        self.assertEqual(judges[1].get(desk_path).data['my_question']['scores']['Memorisation'], 6.5)
        self.assertEqual(judges[1].get(desk_path).data['interventions'], 3)
        self.assertEqual(judges[1].get(desk_path).data['my_question']['actions'], [])
        for client in judges:
            mark(client, 'submit_question', voice=10)
        self.assertEqual(staff.get(path).data['question_submissions'], 3)
        self.assertEqual(Audit.objects.filter(event=event, action='submit_question', actor__isnull=True).count(), 3)

    def test_save_panel_creates_distinct_invites_and_preserves_existing_assignments(self):
        users = get_user_model()
        host = users.objects.create_superuser(username='panel-host', password='test-only')
        staff = APIClient()
        staff.force_login(host)
        count = users.objects.count()
        state = recitation.setup([])
        state['question_scoring'] = True
        event = Event.objects.create(edition=self.edition, kind='quran', name='Panel', created_by=host, state=state)
        path = f'/api/v1/dic/operations/competitions/events/{event.pk}/?edition={self.edition.pk}'
        data = dict(action='save_judge_panel', judges=[dict(name=n) for n in ('Aminah','Bilal','Maryam','Khadijah')], lead_index=1)
        first = staff.post(path, data, format='json')
        self.assertEqual(first.status_code, 200, first.data)
        self.assertEqual(first.data['lead_id'], -2)
        invites = first.data['judge_invites']
        self.assertEqual(len({x['token'] for x in invites.values()}), 4)
        self.assertEqual(users.objects.count(), count)
        again = staff.post(path, data, format='json')
        self.assertEqual(again.status_code, 200, again.data)
        self.assertEqual(again.data['judge_invites'], {})
        self.assertEqual(again.data['judge_ids'], first.data['judge_ids'])
        for uid, invitation in invites.items():
            client = APIClient()
            client.credentials(HTTP_AUTHORIZATION='Bearer '+invitation['token'])
            result = client.get(f'/api/v1/dic/competitions/judges/{event.pk}/')
            self.assertEqual(result.status_code, 200, result.data)
            self.assertEqual(result.data['judge_name'], first.data['judge_slots'][uid])
            self.assertEqual(result.data['is_lead'], uid == '-2')

    def test_existing_shared_round_and_completed_results_remain_compatible(self):
        from . import engine
        state = recitation.setup([1,2,3])
        state['question_scoring'] = True
        recitation.register(state, 'old', 'Historical contestant', [30])
        recitation.apply(state, 'call', {'entry':'old'})
        recitation.choose_question(state, 'old', 0)
        recitation.open_selection(state, {'entry':'old'})
        row = state['rounds']['old'][-1]
        row.pop('private_scoring')  # simulate persisted round opened on #160
        recitation.apply_live_judge(state,'mark_question',dict(entry='old',slot=0,
            kind='judge_correction',action_id='historical-shared-mark',cursor=0),2)
        self.assertEqual(recitation.live_scores(state,row,'1')['Memorisation'],10.5)
        self.assertEqual(recitation.live_scores(state,row,'2')['Memorisation'],10.5)
        recitation.apply_live_judge(state,'complete_question',dict(entry='old',slot=0),1)
        for uid in [1,2,3]:
            recitation.apply_live_judge(state,'submit_question',dict(entry='old',slot=0,voice=10),uid)
        # Subsequent questions on the same event are private. The final mark
        # contains the historical shared deduction once, plus own new deductions.
        for slot in [1,2,3]:
            recitation.choose_question(state,'old',slot)
            recitation.open_selection(state,{'entry':'old'})
            if slot == 1:
                recitation.apply_live_judge(state,'mark_question',dict(entry='old',slot=slot,
                    kind='judge_correction',action_id='new-private-mark-one',cursor=0),1)
            recitation.apply_live_judge(state,'complete_question',dict(entry='old',slot=slot),1)
            for uid in [1,2,3]:
                recitation.apply_live_judge(state,'submit_question',dict(entry='old',slot=slot,voice=10),uid)
        self.assertEqual(state['marks']['old']['1']['Memorisation'],46)
        self.assertEqual(state['marks']['old']['2']['Memorisation'],48)
        self.assertEqual(engine.quran_results(state)[0]['score'],97.33)
        # Historical final marks stored with only three criteria keep the
        # original formula (the shared historical memory component is added once).
        state['marks']['old'] = {str(uid):{'Tajweed':30,'Fluency':10,'Voice':10} for uid in [1,2,3]}
        self.assertEqual(engine.quran_results(state)[0]['score'],98)
