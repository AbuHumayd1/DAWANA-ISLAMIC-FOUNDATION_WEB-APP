from concurrent.futures import ThreadPoolExecutor
from datetime import date
from time import perf_counter
from unittest.mock import patch

from django.contrib.auth import get_user_model
from django.db import close_old_connections, connections
from django.test import TransactionTestCase, override_settings
from django.utils import timezone
from rest_framework.test import APIClient

from dic.models import AcademicClass, CampEdition, House
from .models import Audit, Event, Question


@override_settings(DIC_COMPETITIONS_ENABLED=True)
class MultiplayerArenaTests(TransactionTestCase):
    def setUp(self):
        self.edition = CampEdition.objects.create(
            name='Practice-only test', year=2099,
            camp_start_date=date(2099, 12, 23), camp_end_date=date(2099, 12, 31),
        )
        self.host = APIClient()
        self.host.force_login(get_user_model().objects.create_superuser('host-arena', password='synthetic-only'))
        self.base = '/api/v1/dic/operations/competitions/events/'
        self.query = f'?edition={self.edition.pk}'

    def create(self, kind='live', **fields):
        response = self.host.post(self.base+self.query, dict(kind=kind, name='Practice', rehearsal=True, **fields), format='json')
        self.assertEqual(response.status_code, 201, response.data)
        return Event.objects.get(pk=response.json()['id'])

    def command(self, game, action, **fields):
        game.refresh_from_db()
        result = self.host.post(self.base+str(game.pk)+'/'+self.query,
                                dict(action=action, version=game.version, **fields), format='json')
        self.assertLess(result.status_code, 300, result.data)
        return result.json()

    def player(self, token):
        client = APIClient()
        client.credentials(HTTP_AUTHORIZATION='Bearer '+token)
        return client

    def join(self, game, label):
        result = APIClient().post('/api/v1/dic/competitions/join/', dict(pin=game.pin,name=label), format='json')
        self.assertEqual(result.status_code, 201, result.data)
        return result.json()['token']

    def test_projector_ready_is_authorized_one_use_and_full_interval(self):
        from datetime import timedelta
        game = self.create(kind='quest')
        display = self.player(self.command(game, 'issue', role='display')['token'])
        seat = self.player(self.command(game, 'issue', role='seat', seat=0)['token'])
        url = f'/api/v1/dic/competitions/play/{game.pk}/'
        start = timezone.now()
        with patch('dic_competitions.views.timezone.now', return_value=start):
            shown = self.command(game, 'select', tile=0, await_projector=True)
            self.assertIsNone(shown['deadline'])
            self.assertEqual(shown['pending_clock']['seconds'], 30)
            clock = shown['pending_clock']['id']
        with patch('dic_competitions.views.timezone.now', return_value=start+timedelta(seconds=5)):
            projection = display.get(url).json()
            self.assertEqual(projection['pending_clock']['id'], clock)
            self.assertIn('question', projection)
            self.assertNotIn('correct', projection['question'])
            self.assertEqual(seat.post(url, dict(action='projector_ready', clock_id=clock), format='json').status_code, 400)
            self.assertIn(APIClient().post(url, dict(action='projector_ready', clock_id=clock), format='json').status_code, (403,404))
            self.assertEqual(display.post(url, dict(action='projector_ready', clock_id='stale'), format='json').status_code,400)
            active = display.post(url, dict(action='projector_ready', clock_id=clock), format='json')
            self.assertEqual(active.status_code, 200, active.data)
            self.assertEqual(active.data['deadline'], start.timestamp()+35)
        with patch('dic_competitions.views.timezone.now', return_value=start+timedelta(seconds=8)):
            duplicate = display.post(url, dict(action='projector_ready', clock_id=clock), format='json')
            self.assertEqual(duplicate.data['deadline'], start.timestamp()+35)
            self.assertEqual(Audit.objects.filter(event=game,action='projector_ready').count(),1)
            self.assertEqual(self.command(game,'submit',option=1)['scores'], [0,0])
            self.assertEqual(self.command(game,'resolve')['scores'], [10,0])
            self.command(game,'next')
            self.assertEqual(display.post(url, dict(action='projector_ready', clock_id=clock), format='json').status_code,400)

    def test_classic_concurrent_answers_and_reconnect(self):
        game = self.create(format='classic')
        tokens = [self.join(game, f'Volunteer {i}') for i in range(12)]
        display = self.player(self.command(game,'issue',role='display')['token'])
        url = f'/api/v1/dic/competitions/play/{game.pk}/'
        self.assertEqual(len(display.get(url).json()['nicknames']),12)
        self.command(game,'start')
        self.assertNotIn('correct', display.get(url).json()['question'])

        def answer(token):
            close_old_connections()
            try:
                start = perf_counter()
                response = self.player(token).post(url, dict(action='answer',index=0,option=1), format='json')
                return response.status_code, (perf_counter()-start)*1000
            finally:
                connections.close_all()

        with ThreadPoolExecutor(max_workers=12) as pool:
            replies = list(pool.map(answer,tokens))
        self.assertEqual([status for status,_ in replies],[200]*12)
        elapsed = sorted(ms for _,ms in replies)
        print(f'Classic 12 concurrent PostgreSQL API posts, median {elapsed[6]:.1f} ms, max {elapsed[-1]:.1f} ms')
        result = display.get(url).json()
        self.assertEqual(result['phase'], 'question')
        self.assertNotIn('correct', result['question'])
        self.assertNotIn('feedback', self.player(tokens[0]).get(url).json())
        self.command(game, 'resolve')
        result = display.get(url).json()
        self.assertEqual(result['phase'],'reveal')
        self.assertEqual(result['distribution'],[0,12,0,0])
        reconnect = self.player(tokens[0])
        self.assertTrue(reconnect.get(url).json()['feedback']['correct'])
        self.assertEqual(answer(tokens[0])[0],200)
        self.assertEqual(Audit.objects.filter(event=game,action='answer').count(),12)
        self.assertEqual(reconnect.post(url,dict(action='answer',index=0,option=0),format='json').status_code,400)
        self.assertEqual(self.command(game,'leaderboard')['phase'],'leaderboard')
        self.assertEqual(self.command(game,'start')['index'],1)
        self.assertFalse(Question.objects.exists())

    def test_sprint_deadline_recovery_and_podium_privacy(self):
        game = self.create(format='sprint')
        players = [self.player(self.join(game,name)) for name in ('Alpha','Beta','Gamma')]
        display = self.player(self.command(game,'issue',role='display')['token'])
        url = f'/api/v1/dic/competitions/play/{game.pk}/'
        start = timezone.now()
        with patch('dic_competitions.views.timezone.now',return_value=start):
            state = self.command(game,'start')
            self.assertEqual(state['deadline'],start.timestamp()+10)
            for player in players:
                self.assertEqual(player.post(url,dict(action='answer',index=0,option=1),format='json').status_code,200)
            view = display.get(url).json()
            self.assertEqual(view['index'],0)
            self.assertNotIn('correct',view['question'])
        from datetime import timedelta
        with patch('dic_competitions.views.timezone.now',return_value=start+timedelta(seconds=11)):
            late = players[0].post(url,dict(action='answer',index=0,option=2),format='json')
            self.assertEqual(late.status_code,400)
            view = display.get(url).json()
            self.assertEqual(view['index'],1)
            self.assertEqual(view['deadline'],start.timestamp()+20)
        with patch('dic_competitions.views.timezone.now',return_value=start+timedelta(seconds=120)):
            for client in (display,*players):
                view = client.get(url).json()
                self.assertEqual(view['phase'],'finale')
                self.assertEqual(view['podium'],[])
                self.assertNotIn('score',view.get('me',{}))
                self.assertNotIn('leaderboard',view)
        for places in ([3],[3,2],[3,2,1]):
            self.command(game,'reveal_place')
            self.assertEqual([row['place'] for row in display.get(url).json()['podium']], places)

    def test_open_play_resumes_and_restarts_quran_outside_camp(self):
        payload = dict(kind='quran', name='Qur’an Competition', open_play=True)
        opened = self.host.post(self.base+self.query, payload, format='json')
        self.assertEqual(opened.status_code, 201, opened.data)
        quran = Event.objects.get(pk=opened.json()['id'])
        self.assertTrue(quran.state['rehearsal'])
        self.assertTrue(opened.json()['open_play'])
        existing = self.host.post(self.base+self.query, payload, format='json')
        self.assertEqual(existing.status_code, 200, existing.data)
        self.assertEqual(existing.json()['id'], str(quran.pk))
        old_id = quran.state['entries'][0]['id']
        self.command(quran, 'call', entry=old_id)
        self.command(quran, 'pick', entry=old_id, slot=0)
        corrected = self.command(quran, 'self_correction', entry=old_id, cursor=1)
        self.assertEqual((corrected['self_corrections'], corrected['interventions']), (1, 0))
        self.assertEqual(corrected['errors'], [1])
        corrected = self.command(quran, 'judge_correction', entry=old_id, cursor=2)
        self.assertEqual((corrected['self_corrections'], corrected['interventions']), (1, 1))
        self.assertEqual(corrected['errors'], [1, 2])
        restarted = self.command(quran, 'reset_open_play')
        self.assertEqual(restarted['phase'], 'ready')
        new_id = restarted['entries'][0]['id']
        self.assertNotEqual(old_id, new_id)
        self.command(quran, 'rehearsal_register', parts=[1, 30])
        self.command(quran, 'call', entry=new_id)
        fresh = self.command(quran, 'pick', entry=new_id, slot=0)
        self.assertEqual(fresh['interventions'], 0)
        quran.refresh_from_db()
        self.assertFalse(quran.state['marks'])
        self.assertEqual(len(quran.state['entries']), 1)
        closed = self.command(quran, 'end_early')
        self.assertEqual(closed['phase'], 'finished')
        self.assertTrue(closed['ended_early'])
        quran.refresh_from_db()
        self.assertTrue(quran.state['rounds'][new_id])
        replacement = self.host.post(self.base+self.query, payload, format='json')
        self.assertNotEqual(replacement.json()['id'], str(quran.pk))

        protected = self.create('quest')
        rejected = self.host.post(self.base+str(protected.pk)+'/'+self.query,
            dict(action='reset_open_play', version=protected.version), format='json')
        self.assertEqual(rejected.status_code, 400)

    def test_quest_expanded_bank_refresh_and_reuse_only_when_needed(self):
        from .views import quest_readiness, quest_usage
        camp_class = AcademicClass.objects.create(edition=self.edition, name='Ta’lim')
        House.objects.bulk_create([House(edition=self.edition, gender=gender, name=f'{gender} house {i}')
                                  for gender in ('female', 'male') for i in range(4)])
        official = get_user_model().objects.get(username='host-arena')
        def create_q(bank, i, reference):
            return Question(edition=self.edition, bank=bank, prompt=f'{bank} rotation {i}',
                            options=['Right', 'Wrong', 'Wrong again', 'No answer'], correct=0,
                            reference=reference, created_by=official, approved_by=official)
        Question.objects.bulk_create([create_q(camp_class.name, i, 'General') for i in range(98)] +
                                    [create_q(camp_class.name, 1000+i, f'[camp] Day {i//6+1} lesson') for i in range(42)] +
                                    [create_q('tie:'+camp_class.name, i, 'Tie') for i in range(7)])
        payload = dict(kind='quest', name='DIC Quest', class_id=camp_class.pk, automatic=True)
        response = self.host.post(self.base+self.query, payload, format='json')
        self.assertEqual(response.status_code, 201, response.data)
        game = Event.objects.get(pk=response.data['id'])
        # Model the legacy event schema from the pre-expansion deployment.
        game.state.pop('quest_general_pool', None)
        game.save(update_fields=['state'])
        old_bank = list(game.state['bank'])
        self.command(game, 'select', tile=0)
        game.refresh_from_db()
        first_id = game.state['question']['id']
        new = Question.objects.bulk_create([create_q(camp_class.name, 3000+i, 'Expanded') for i in range(150)])
        draft = create_q(camp_class.name, 9999, 'Unapproved')
        draft.approved_by = None
        draft.save()
        self.command(game, 'submit', option=0)
        self.command(game, 'resolve')
        self.command(game, 'next')
        # Opening another tile cannot mutate the active fixture.
        self.command(game, 'select', tile=1)
        game.refresh_from_db()
        self.assertEqual(game.state['bank'], old_bank)
        readiness = self.host.get(self.base.replace('events/', 'bank/')+self.query).json()['readiness'][camp_class.name]
        self.assertEqual((readiness['primary'], readiness['eligible'], readiness['eligible_general'],
                          readiness['eligible_camp'], readiness['eligible_ties']), (140, 290, 248, 42, 7))
        self.assertEqual(sum(v[0] for v in quest_usage(self.edition, camp_class.name).values()), 2)
        # A historical finished event does not permanently reserve its unshown
        # questions or prevent reuse of the finite 42-question camp pool.
        game.state['phase'] = 'finished'
        game.save(update_fields=['state'])
        primary, ties = quest_readiness(self.edition, {'class_label': camp_class.name})
        self.assertEqual((len(primary), len(ties)), (290,7))
        self.assertNotIn(draft.pk, {q['id'] for q in primary})
        # The documented existing-event return prevents starting a second
        # official bracket accidentally. Create a separate isolated legacy
        # unstarted snapshot to exercise its first selection.
        from .engine import quest_state
        from .views import snapshot
        old_pool = [snapshot(q) for q in Question.objects.filter(edition=self.edition, bank=camp_class.name).exclude(pk__in=[q.pk for q in new]+[draft.pk])]
        old_state = quest_state(game.state['teams'], old_pool, ties, 10,5,20,30,15, fixed_pairings=True)
        old_state.update(class_id=camp_class.pk, class_label=camp_class.name, instant=True)
        legacy = Event.objects.create(edition=self.edition, kind='quest', name='Legacy unopened', created_by=official, state=old_state)
        seat = self.player(self.command(legacy, 'issue', role='seat', seat=0)['token'])
        legacy.refresh_from_db()
        selected = seat.post(f'/api/v1/dic/competitions/play/{legacy.pk}/', dict(action='select',tile=0,version=legacy.version), format='json')
        self.assertEqual(selected.status_code, 200, selected.data)
        legacy.refresh_from_db()
        self.assertTrue({q.pk for q in new} & {q['id'] for q in legacy.state['bank']})
        self.assertNotIn(draft.pk, {q['id'] for q in legacy.state['bank']})
        self.assertEqual(len({q['id'] for q in legacy.state['bank']}), 140)
        self.assertEqual([q for q in legacy.state['bank'] if q['camp']], [q for q in old_state['bank'] if q['camp']])
        self.assertNotIn('correct', selected.json()['question'])

    def test_custom_class_quest_setup_and_fixture_change(self):
        cls = AcademicClass.objects.create(edition=self.edition, name='Tahdheeb Lower')
        official = get_user_model().objects.get(username='host-arena')
        House.objects.bulk_create([House(edition=self.edition, gender=gender, name=f'{gender} {n}')
                                   for gender in ('female','male') for n in range(4)])
        Question.objects.bulk_create([
            Question(edition=self.edition, bank=bank, prompt=f'{bank} example {i}',
                     options=['A','B','C','D'], correct=1,
                     reference='[camp] Day 1 lesson' if bank==cls.name and i>=98 else 'General',
                     created_by=official, approved_by=official)
            for bank, size in ((cls.name,140),('tie:'+cls.name,7)) for i in range(size)])
        result = self.host.post(self.base+self.query, dict(kind='quest',name='Short tournament',
                                class_id=cls.pk,automatic=True,questions=10,direct_seconds=45,steal_seconds=12),format='json')
        self.assertEqual(result.status_code,201,result.data)
        game=Event.objects.get(pk=result.data['id'])
        self.assertEqual(result.data['question_count'],10)
        self.assertEqual((result.data['direct_seconds'],result.data['steal_seconds']),(45,12))
        self.assertEqual(len(game.state['bank']),70)
        external=game.state['bank'][10:]
        change=self.command(game,'configure_game',questions=20,direct_seconds=50,steal_seconds=25)
        self.assertEqual((change['question_count'],change['tiles']),(20,20))
        game.refresh_from_db()
        self.assertEqual(game.state['bank'][20:],external)
        self.assertEqual(sum(q['camp'] for q in game.state['board']),6)
        self.assertEqual(len({q['id'] for q in game.state['bank']}),80)
        self.command(game,'select',tile=0)
        game.refresh_from_db()
        invalid=self.host.post(self.base+str(game.pk)+'/'+self.query,
            dict(action='configure_game',version=game.version,questions=10,direct_seconds=30,steal_seconds=15),format='json')
        self.assertEqual(invalid.status_code,400)

    def test_automatic_class_quest_uses_real_houses_and_question_banks(self):
        camp_class = AcademicClass.objects.create(edition=self.edition, name='Tahdheeb Upper')
        houses = House.objects.bulk_create([
            House(edition=self.edition, gender=gender, name=f'{gender} house {index}')
            for gender in ('female', 'male') for index in range(4)
        ])
        official = get_user_model().objects.get(username='host-arena')
        Question.objects.bulk_create([
            Question(edition=self.edition, bank=bank, prompt=f'{bank} question {index+1}',
                     options=['Right', 'Wrong', 'Wrong again', 'No answer'], correct=0,
                     reference='[camp] Day 1 lesson' if bank==camp_class.name and index>=98 else 'General reference',
                     created_by=official)
            for bank, size in ((camp_class.name, 140), ('tie:'+camp_class.name, 7))
            for index in range(size)
        ])
        payload = dict(kind='quest', name='DIC Quest', class_id=camp_class.pk)
        open_game = self.host.post(self.base+self.query, {**payload, 'open_play': True}, format='json')
        self.assertEqual(open_game.status_code, 201, open_game.data)
        practice = Event.objects.get(pk=open_game.json()['id'])
        self.assertTrue(practice.state['rehearsal'])
        self.assertTrue(practice.state['single_match'])
        self.assertEqual(len(practice.state['board']), 20)
        self.assertTrue(all('Tahdheeb Upper' in q['prompt'] for q in practice.state['bank']))
        replay = self.host.post(self.base+self.query, {**payload, 'open_play': True}, format='json')
        self.assertEqual(replay.json()['id'], str(practice.pk))
        projector = self.player(self.command(practice, 'issue', role='display')['token'])
        old_seat = self.player(self.command(practice, 'issue', role='seat', seat=0)['token'])
        session_url = f'/api/v1/dic/competitions/play/{practice.pk}/'
        self.command(practice, 'select', tile=0)
        self.command(practice, 'submit', option=0)
        self.assertEqual(self.command(practice, 'reset_open_play')['scores'], [0,0])
        self.assertEqual(old_seat.get(session_url).status_code, 404)
        self.assertEqual(projector.get(session_url).json()['scores'], [0,0])
        self.command(practice, 'pause')
        closure = self.command(practice, 'end_early')
        self.assertTrue(closure['ended_early'])
        self.assertEqual(projector.get(session_url).status_code, 404)

        blocked = self.host.post(self.base+self.query, {**payload, 'automatic': True}, format='json')
        self.assertEqual(blocked.status_code, 400)
        Question.objects.filter(edition=self.edition).update(approved_by=official)
        start = self.host.post(self.base+self.query, {**payload, 'automatic': True}, format='json')
        self.assertEqual(start.status_code, 201, start.data)
        game = Event.objects.get(pk=start.json()['id'])
        self.assertEqual([[team['id'] for team in pair] for pair in start.json()['pairings']],
                         [[house.pk for house in houses[i:i+2]] for i in range(0,8,2)])
        self.assertTrue(all(team['representative'] is None for team in game.state['teams']))
        seat = self.player(self.command(game, 'issue', role='seat', seat=0)['token'])
        display = self.player(self.command(game, 'issue', role='display')['token'])
        play_url = f'/api/v1/dic/competitions/play/{game.pk}/'
        selected = seat.post(play_url, dict(action='select', tile=0, version=0), format='json').json()
        self.assertEqual(selected['phase'], 'selection')
        self.assertNotIn('question', display.get(play_url).json())
        shown = self.command(game, 'reveal_question')
        self.assertEqual(shown['phase'], 'question')
        self.assertIsNotNone(shown['deadline'])
        self.assertNotIn('correct', display.get(play_url).json()['question'])
        self.assertEqual(self.command(game, 'submit', option=0)['scores'], [0, 0])
        self.assertEqual(self.command(game, 'resolve')['scores'], [10, 0])
        existing = self.host.post(self.base+self.query, {**payload, 'automatic': True}, format='json')
        self.assertEqual(existing.json()['id'], str(game.pk))
        # Closing an official run releases the entire draw, including a question
        # already shown to the audience. A previously issued link stays closed.
        game.refresh_from_db()
        legacy_state = game.state.copy()
        self.assertTrue(self.command(game, 'end_early')['ended_early'])
        game.refresh_from_db()
        self.assertNotIn('board', game.state)
        self.assertTrue(Audit.objects.filter(event=game, action='end_early').exists())
        self.assertEqual(self.host.get(self.base + str(game.pk) + '/' + self.query).status_code, 404)
        self.assertNotIn(str(game.pk), {row['id'] for row in self.host.get(self.base+self.query).json()['events']})
        self.assertEqual(display.get(play_url).status_code, 404)
        self.assertEqual(seat.post(play_url, dict(action='answer', tile=0, match=0, option=0), format='json').status_code, 404)
        # Already closed tournaments from before this change still have board snapshots.
        legacy = Event.objects.create(
            edition=self.edition, kind='quest', name='Previously ended', created_by=official,
            state={**legacy_state, 'phase': 'finished', 'ended_early': True},
        )
        self.assertEqual(self.host.get(self.base + str(legacy.pk) + '/' + self.query).status_code, 404)
        roster = self.host.get(self.base.replace('events/', 'roster/')+self.query).json()
        self.assertEqual(roster['readiness'][camp_class.name], dict(primary=140, general=98, camp=42, ties=7))
        self.assertNotIn(str(camp_class.pk), roster['quests'])

        restarted = self.host.post(self.base+self.query, {**payload, 'automatic': True}, format='json')
        self.assertEqual(restarted.status_code, 201, restarted.data)
        self.assertNotEqual(restarted.json()['id'], str(game.pk))
        self.assertEqual(restarted.json()['scores'], [0, 0])
        game = Event.objects.get(pk=restarted.json()['id'])
        self.command(game, 'select', tile=0)
        self.command(game, 'submit', option=0)
        self.command(game, 'resolve')
        # Completing the remaining board advances the winner and leaves the next
        # match waiting for the host rather than starting its timer immediately.
        for slot in range(1, 20):
            self.command(game, 'next')
            self.command(game, 'select', tile=slot)
            self.command(game, 'submit', option=0)
            result = self.command(game, 'resolve')
        self.assertEqual(result['scores'], [100, 100])
        self.command(game, 'next')
        self.command(game, 'select', tile=20)
        self.command(game, 'submit', option=0)
        self.command(game, 'resolve')
        result = self.command(game, 'next')
        self.assertEqual(result['phase'], 'between')
        self.assertEqual(result['matches'][0]['winner']['id'], houses[0].pk)
        self.assertEqual(result['matches'][0]['scores'], [110, 100])

    def test_projector_links_can_only_be_closed_by_the_host(self):
        for kind in ('quest', 'live', 'quran'):
            with self.subTest(kind=kind):
                game = self.create(kind)
                official_url = self.base + str(game.pk) + '/' + self.query
                play_url = f'/api/v1/dic/competitions/play/{game.pk}/'
                first = self.command(game, 'issue', role='display')
                first_id = first['projector_access_id']
                projector = self.player(first['token'])
                self.assertEqual(projector.get(play_url).json()['role'], 'display')
                self.assertNotIn('projector_access_id', projector.get(play_url).json())
                self.assertEqual(self.host.get(official_url).json()['projector_access_id'], first_id)
                duplicate = self.host.post(official_url, dict(action='issue', role='display'), format='json')
                self.assertEqual(duplicate.status_code, 400)
                self.assertEqual(projector.get(play_url).status_code, 200)
                self.assertEqual(projector.post(play_url, dict(action='close_projector'), format='json').status_code, 403)
                self.assertIsNone(self.command(game, 'close_projector', access_id=first_id)['projector_access_id'])
                self.assertEqual(projector.get(play_url).status_code, 404)

                second = self.command(game, 'issue', role='display')
                second_id = second['projector_access_id']
                self.assertEqual(self.command(game, 'close_projector', access_id=first_id)['projector_access_id'], second_id)
                self.assertEqual(self.player(second['token']).get(play_url).status_code, 200)
                self.assertEqual(Audit.objects.filter(event=game, action='close_projector').count(), 1)

    def test_projector_link_ends_on_cancel_but_preserves_published_results(self):
        rehearsal = self.create('quran')
        view = self.player(self.command(rehearsal, 'issue', role='display')['token'])
        path = f'/api/v1/dic/competitions/play/{rehearsal.pk}/'
        self.assertEqual(view.get(path).status_code, 200)
        self.command(rehearsal, 'end_early')
        self.assertEqual(view.get(path).status_code, 404)

        live = self.create('live')
        display = self.player(self.command(live, 'issue', role='display')['token'])
        path = f'/api/v1/dic/competitions/play/{live.pk}/'
        self.command(live, 'end')
        self.assertEqual(display.get(path).json()['phase'], 'finished')
        self.assertEqual(display.get(path).json()['role'], 'display')

    def test_quest_steal_and_quran_projector_privacy(self):
        game = self.create('quest')
        display = self.player(self.command(game,'issue',role='display')['token'])
        seat = self.player(self.command(game,'issue',role='seat',seat=0)['token'])
        url = f'/api/v1/dic/competitions/play/{game.pk}/'
        self.assertEqual(seat.post(url,dict(action='select',tile=0,version=0),format='json').json()['phase'],'question')
        pending = seat.post(url,dict(action='answer',tile=0,match=0,option=0),format='json').json()
        self.assertEqual(pending['phase'],'answer')
        self.assertEqual(pending['scores'],[0,0])
        self.assertIsNone(pending['deadline'])
        self.assertEqual(display.get(url).json()['selected_answer'],0)
        self.assertNotIn('correct',display.get(url).json()['question'])
        self.assertEqual(seat.post(url,dict(action='resolve'),format='json').status_code,400)
        self.assertEqual(self.command(game,'reopen_answer')['phase'],'question')
        self.assertEqual(seat.post(url,dict(action='answer',tile=0,match=0,option=0),format='json').status_code,400)
        self.assertEqual(seat.post(url,dict(action='answer',tile=0,match=0,option=0,answer_generation=1),format='json').json()['phase'],'answer')
        self.assertEqual(self.command(game,'resolve')['phase'],'steal')
        self.assertNotIn('correct',display.get(url).json()['question'])
        self.assertEqual(display.get(url).json()['attempts'],[dict(seat=0,option=0,correct=False)])
        self.assertEqual(self.command(game,'submit',option=1)['scores'],[0,0])
        result = self.command(game,'resolve')
        self.assertEqual(result['scores'],[0,5])
        self.assertEqual(display.get(url).json()['question']['correct'],1)
        rec = self.create('quran')
        projector = self.player(self.command(rec,'issue',role='display')['token'])
        self.command(rec,'call',entry='practice')
        self.command(rec,'pick',entry='practice',slot=0)
        visible = projector.get(f'/api/v1/dic/competitions/play/{rec.pk}/').json()
        self.assertEqual(visible['question_number'],1)
        self.assertEqual(len(visible['passage']['lines']), 10)
        self.assertFalse({'errors','cursor','results','marks','entries'} & visible.keys())

    def test_quest_display_heartbeat_skips_bank_but_rechecks_access_version_and_deadline(self):
        from datetime import timedelta
        from django.test.utils import CaptureQueriesContext
        from django.db import connection
        game = self.create('quest')
        display_token = self.command(game, 'issue', role='display')['token']
        display = self.player(display_token)
        seat = self.player(self.command(game, 'issue', role='seat', seat=0)['token'])
        url = f'/api/v1/dic/competitions/play/{game.pk}/'
        start = timezone.now().replace(microsecond=0)
        with patch('dic_competitions.views.timezone.now', return_value=start):
            self.command(game, 'select', tile=0)
            first = display.get(url+'?sync=full').json()
            self.assertNotIn('correct', first['question'])
            self.assertTrue(first['sync_revision'].startswith('qd1.'))
            with CaptureQueriesContext(connection) as full_queries:
                full = display.get(url)
            with CaptureQueriesContext(connection) as narrow_queries:
                unchanged = display.get(url+'?sync='+first['sync_revision'])
            self.assertEqual(unchanged.data, {'sync_revision': first['sync_revision'], 'unchanged': True,
                                             'server_time': start.timestamp(), 'version': first['version']})
            self.assertEqual(unchanged['Cache-Control'], 'no-store')
            self.assertTrue(any('"dic_competitions_event"."state"' in q['sql'] for q in full_queries))
            self.assertFalse(any('"dic_competitions_event"."state"' in q['sql'] for q in narrow_queries))
            self.assertEqual(len(narrow_queries), 1)
            self.assertEqual(full.status_code, 200)

            # The revision is not an authorization token, cannot be replayed
            # by another role, and must be freshly checked against live state.
            self.assertEqual(APIClient().get(url+'?sync='+first['sync_revision']).status_code, 404)
            crossed = seat.get(url+'?sync='+first['sync_revision']).json()
            self.assertEqual(crossed['role'], 'seat')
            self.assertNotIn('unchanged', crossed)
            tampered = first['sync_revision'][:-1] + ('a' if first['sync_revision'][-1] != 'a' else 'b')
            self.assertNotIn('unchanged', display.get(url+'?sync='+tampered).json())
            self.command(game, 'pause')
            changed = display.get(url+'?sync='+first['sync_revision']).json()
            self.assertTrue(changed['paused'])
            self.assertNotIn('unchanged', changed)
            self.command(game, 'resume')
            resumed = display.get(url+'?sync='+changed['sync_revision']).json()
            self.assertFalse(resumed['paused'])
            self.assertIsNotNone(resumed['deadline'])
        # Obtain a new proof just before the exact automatic deadline, then
        # poll at expiration. The actual engine, not the cache, opens the steal.
        deadline = resumed['deadline']
        with patch('dic_competitions.views.timezone.now', return_value=start+timedelta(seconds=deadline-start.timestamp()-1)):
            last = display.get(url+'?sync=full').json()
            self.assertEqual(last['phase'], 'question')
        with patch('dic_competitions.views.timezone.now', return_value=start+timedelta(seconds=deadline-start.timestamp())):
            expired = display.get(url+'?sync='+last['sync_revision']).json()
            self.assertEqual(expired['phase'], 'steal')
            self.assertNotIn('unchanged', expired)
            self.assertNotIn('correct', expired['question'])
        # Revocation without a version change still invalidates the proof.
        from .models import Access
        Access.objects.filter(event=game, role='display').delete()
        self.assertEqual(display.get(url+'?sync='+expired['sync_revision']).status_code, 404)
        replacement = self.player(self.command(game, 'issue', role='display')['token'])
        self.assertNotIn('unchanged', replacement.get(url+'?sync='+expired['sync_revision']).json())

    def test_conditional_polling_bytes_and_authoritative_transitions(self):
        from datetime import timedelta
        clock = timezone.now()
        def measure(label, roles):
            old_bytes = new_bytes = requests = 0
            for client, url in roles:
                separator = '&' if '?' in url else '?'
                token = 'full'
                for _ in range(6):
                    old = client.get(url)
                    new = client.get(url + separator + 'sync=' + token)
                    self.assertEqual((old.status_code,new.status_code),(200,200))
                    self.assertEqual(new['Cache-Control'], 'no-store')
                    old_bytes += len(old.content)
                    new_bytes += len(new.content)
                    requests += 1
                    state = new.json()
                    if token == 'full':
                        self.assertEqual({k:v for k,v in state.items() if k != 'sync_revision'}, old.json())
                    else:
                        self.assertEqual(set(state), {'unchanged','sync_revision','server_time','version'})
                        self.assertTrue(state['unchanged'])
                    token = state['sync_revision']
            self.assertLess(new_bytes,old_bytes)
            print(f'Conditional {label}: {requests} GETs each, {old_bytes} -> {new_bytes} bytes ({100*(old_bytes-new_bytes)/old_bytes:.1f}% lower JSON payload)')
        for format in ('classic','sprint'):
            with patch('dic_competitions.views.timezone.now', return_value=clock):
                event = self.create(format=format)
                player = self.player(self.join(event,'Alpha'))
                display = self.player(self.command(event,'issue',role='display')['token'])
                self.command(event,'start')
                url = f'/api/v1/dic/competitions/play/{event.pk}/'
                official = self.base+str(event.pk)+'/'+self.query
                measure(format, [(self.host,official),(player,url),(display,url)])
                prior = display.get(url+'?sync=full').json()
            with patch('dic_competitions.views.timezone.now', return_value=clock+timedelta(seconds=11 if format=='sprint' else 120)):
                update = display.get(url+'?sync='+prior['sync_revision']).json()
                if format == 'classic':
                    self.assertTrue(update['unchanged'])
                    self.command(event, 'resolve')
                    update = display.get(url+'?sync='+prior['sync_revision']).json()
                    self.assertEqual(update['phase'], 'reveal')
                else:
                    self.assertNotIn('unchanged',update)
                    self.assertNotEqual(update['index'],prior['index'])
        with patch('dic_competitions.views.timezone.now', return_value=clock):
            event = self.create('quest')
            seat = self.player(self.command(event,'issue',role='seat',seat=0)['token'])
            display = self.player(self.command(event,'issue',role='display')['token'])
            url = f'/api/v1/dic/competitions/play/{event.pk}/'
            seat.post(url,dict(action='select',tile=0,version=0),format='json')
            measure('Quest',[(self.host,self.base+str(event.pk)+'/'+self.query),(display,url),(seat,url)])
            token = display.get(url+'?sync=full').json()['sync_revision']
            self.assertEqual( APIClient().get(url+'?sync='+token).status_code,404)
