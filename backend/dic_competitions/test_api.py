"""Integration checks run against the existing disposable CI database."""
from datetime import date
from django.contrib.auth import get_user_model
from django.test import TestCase, override_settings
from rest_framework.test import APIClient
from .models import Event, Audit
from .views import issue
from .test_engine import tournament
from dic.models import CampEdition


@override_settings(DIC_COMPETITIONS_ENABLED=True)
class CompetitionAccessTests(TestCase):
    def setUp(self):
        self.edition = CampEdition.objects.create(name='Synthetic competition camp', year=2099,
            camp_start_date=date(2099, 12, 23), camp_end_date=date(2099, 12, 31))
        self.host = get_user_model().objects.create_superuser(username='competition-host', password='test-only-password')
        self.event = Event.objects.create(edition=self.edition, kind='quest', name='Synthetic Quest',
            created_by=self.host, state=tournament())
        self.url = f'/api/v1/dic/competitions/play/{self.event.pk}/'
        self.official = f'/api/v1/dic/operations/competitions/events/{self.event.pk}/?edition={self.edition.pk}'
        self.client = APIClient()

    def test_display_requires_token_and_cannot_mutate(self):
        self.assertEqual(self.client.get(self.url).status_code, 404)
        token, _ = issue(self.event, 'display')
        self.client.credentials(HTTP_AUTHORIZATION='Bearer '+token)
        response = self.client.get(self.url)
        self.assertEqual(response.status_code, 200)
        self.assertNotIn('representative', response.json()['teams'][0])
        self.assertEqual(self.client.post(self.url, {'action':'select','tile':0}, format='json').status_code, 403)
        self.assertEqual(self.client.get(self.official).status_code, 403)

    def test_manual_fixture_switch_is_host_only_and_revokes_old_house_links(self):
        from django.contrib.auth.models import Permission
        from copy import deepcopy
        old_board = deepcopy(self.event.state['board'])
        host = get_user_model().objects.create_user('ordinary-quest-host', password='test-only-password', is_staff=True)
        host.user_permissions.set(Permission.objects.filter(codename__in=['can_view_dic_operations', 'host_event']))
        viewer = get_user_model().objects.create_user('ordinary-quest-viewer', password='test-only-password', is_staff=True)
        viewer.user_permissions.set(Permission.objects.filter(codename='can_view_dic_operations'))
        seat_token, _ = issue(self.event, 'seat', seat=0, match=0)
        display_token, _ = issue(self.event, 'display')
        self.client.force_login(viewer)
        change = dict(action='switch_fixture', version=0, fixture=2)
        self.assertEqual(self.client.post(self.official, change, format='json').status_code, 403)
        self.client.force_login(host)
        switched = self.client.post(self.official, change, format='json')
        self.assertEqual(switched.status_code, 200, switched.data)
        self.assertEqual(switched.json()['match'], 2)
        self.assertEqual(switched.json()['scores'], [0, 0])
        self.assertEqual(APIClient().get(self.url, HTTP_AUTHORIZATION='Bearer '+seat_token).status_code, 404)
        display = APIClient().get(self.url, HTTP_AUTHORIZATION='Bearer '+display_token)
        self.assertEqual(display.status_code, 200)
        self.assertEqual(display.json()['match'], 2)
        self.assertNotIn('available_fixtures', display.json())
        self.assertEqual(self.client.post(self.official, change, format='json').status_code, 400)
        invalid_link = self.client.post(self.official, dict(action='issue', role='seat', seat=0, match=0), format='json')
        self.assertEqual(invalid_link.status_code, 400)
        back = self.client.post(self.official, dict(action='switch_fixture', version=1, fixture=0), format='json')
        self.assertEqual(back.status_code, 200, back.data)
        self.event.refresh_from_db()
        self.assertEqual(self.event.state['board'], old_board)
        self.assertEqual(self.event.state['matches'], [])
        self.assertEqual(APIClient().get(self.url, HTTP_AUTHORIZATION='Bearer '+seat_token).status_code, 404)
        self.assertEqual(list(Audit.objects.filter(event=self.event, action='switch_fixture').order_by('pk').values_list('details', flat=True)),
                         [{'from_fixture': 0, 'to_fixture': 2}, {'from_fixture': 2, 'to_fixture': 0}])
        self.assertEqual(self.client.post(self.official, dict(action='select', tile=0, version=2), format='json').status_code, 200)
        self.assertEqual(self.client.post(self.official, dict(action='switch_fixture', fixture=1, version=3), format='json').status_code, 400)

    def test_participant_answer_is_persisted_and_correct_hidden(self):
        token, _ = issue(self.event, 'seat', seat=0, match=0)
        self.client.credentials(HTTP_AUTHORIZATION='Bearer '+token)
        self.assertEqual(self.client.post(self.url, {'action':'select','tile':0,'version':0}, format='json').status_code, 200)
        self.event.refresh_from_db()
        self.assertEqual(self.event.state['selected'], 0)
        self.client.credentials()
        self.client.force_login(self.host)
        r = self.client.post(self.official, {'action':'reveal_question','version':self.event.version}, format='json')
        self.assertEqual(r.status_code, 200)
        self.client.logout()
        self.client.credentials(HTTP_AUTHORIZATION='Bearer '+token)
        r = self.client.get(self.url)
        self.assertNotIn('correct', r.json()['question'])
        answer = {'action':'answer','option':0,'tile':0,'match':0}
        self.assertEqual(self.client.post(self.url, answer, format='json').status_code, 200)
        self.event.refresh_from_db()
        self.assertEqual(self.event.state['answer'], 0)
        self.assertEqual(self.client.post(self.url, answer, format='json').status_code, 200)
        self.assertEqual(Audit.objects.filter(event=self.event, action='answer').count(), 1)
        self.assertNotIn('correct', self.client.get(self.url).json()['question'])

    def test_kahoot_readiness_uses_approved_unreserved_questions(self):
        from .models import Question
        from dic.models import AcademicClass
        self.client.force_login(self.host)
        class_ = AcademicClass.objects.create(edition=self.edition, name='Upper')
        for bank, label, approved in [('live', 'open', True), ('live', 'draft', False),
                                       ('live:Upper', 'class', True)]:
            Question.objects.create(edition=self.edition, bank=bank, prompt=label,
                options=['a', 'b', 'c', 'd'], correct=0, reference='test only',
                created_by=self.host, approved_by=self.host if approved else None)
        base = '/api/v1/dic/operations/competitions/'
        query = f'?edition={self.edition.pk}'
        def counts():
            return self.client.get(base+'roster/'+query).json()['kahoot_availability']
        self.assertEqual(counts(), {'live': 1, 'live:Upper': 1})
        rehearsal = self.client.post(base+'events/'+query,
            dict(kind='live', format='classic', rehearsal=True, name='Rehearsal'), format='json')
        self.assertEqual(rehearsal.status_code, 201)
        self.assertEqual(counts(), {'live': 1, 'live:Upper': 1})
        classroom = self.client.post(base+'events/'+query,
            dict(kind='live', format='classic', mode='classroom', class_id=class_.pk,
                 name='Class quiz', questions=1, counts_toward_leaderboard=True), format='json')
        self.assertEqual(classroom.status_code, 201, classroom.data)
        self.assertEqual(counts(), {'live': 1})
        self.assertEqual(self.client.get(base+'roster/'+query).json()['ranked_kahoot_availability'], {'live': 1})
        blocked = self.client.post(base+'events/'+query,
            dict(kind='live', format='classic', name='Open quiz', questions=5), format='json')
        self.assertEqual(blocked.status_code, 400)
        self.assertIn('has 1 approved questions available', str(blocked.data))

    def test_named_kahoot_upload_and_games_share_questions_without_duplication(self):
        from .models import Question
        self.client.force_login(self.host)
        base = '/api/v1/dic/operations/competitions/'
        query = f'?edition={self.edition.pk}'
        rows = [dict(bank='live', prompt=f'Synthetic question {i}', options=['A','B','C','D'],
                     correct=0, reference='Fixture', subject=topic)
                for i, topic in enumerate(('fiqh','quran','fiqh','quran'))]
        body = dict(action='import_reviewed', confirmed=True, rows=rows)
        response = self.client.post(base+'bank/'+query, body, format='json')
        self.assertEqual(response.status_code, 201, response.data)
        self.assertEqual(self.client.post(base+'bank/'+query, body, format='json').status_code, 400)
        self.assertEqual(Question.objects.filter(edition=self.edition).count(), 4)
        stats = self.client.get(base+'roster/'+query).data['kahoot_pool_stats']
        self.assertEqual(stats['live|fiqh']['']['approved'], 2)
        self.assertEqual(stats['live|mixed']['']['approved'], 4)
        def game(topic, format, count):
            return self.client.post(base+'events/'+query, dict(kind='live', name=topic, format=format,
                questions=count, question_topic=topic, presentation='grand_finale'), format='json')
        fiqh = game('fiqh', 'classic', 1)
        self.assertEqual(fiqh.status_code, 201, fiqh.data)
        first = Event.objects.get(pk=fiqh.data['id'])
        self.assertEqual(first.state['bank'][0]['subject'], 'fiqh')
        self.assertEqual(first.state['presentation'], 'grand_finale')
        self.assertEqual(first.state['question_topic'], 'fiqh')
        mixed = game('mixed', 'sprint', 2)
        self.assertEqual(mixed.status_code, 201, mixed.data)
        deck = Event.objects.get(pk=mixed.data['id']).state['bank']
        self.assertEqual({q['subject'] for q in deck}, {'fiqh','quran'})
        self.assertNotIn(first.state['bank'][0]['id'], [q['id'] for q in deck])

    def test_live_difficulty_and_intentional_reuse(self):
        from .models import Question
        self.client.force_login(self.host)
        easy = Question.objects.create(edition=self.edition, bank='live', prompt='Easy fixture',
            options=['a','b','c','d'], correct=0, reference='fixture', difficulty='Easy',
            approved_by=self.host, created_by=self.host)
        hard = Question.objects.create(edition=self.edition, bank='live', prompt='Hard fixture',
            options=['a','b','c','d'], correct=0, reference='fixture', difficulty='Hard',
            approved_by=self.host, created_by=self.host)
        url = f'/api/v1/dic/operations/competitions/events/?edition={self.edition.pk}'
        def create(fmt, difficulty, reuse=False):
            return self.client.post(url, dict(kind='live', format=fmt, name='Fixture',
                questions=1, difficulty=difficulty, allow_question_reuse=reuse, counts_toward_leaderboard=True), format='json')
        first = create('classic', ' EASY ')
        self.assertEqual(first.status_code, 201, first.data)
        saved = Event.objects.get(pk=first.data['id'])
        self.assertEqual([q['id'] for q in saved.state['bank']], [easy.pk])
        self.assertEqual(create('sprint', 'easy', True).status_code, 400)
        other = create('sprint', 'hard')
        self.assertEqual(other.status_code, 201, other.data)
        self.assertEqual([q['id'] for q in Event.objects.get(pk=other.data['id']).state['bank']], [hard.pk])
        saved.state.update(phase='finished', index=0)
        saved.save(update_fields=['state'])
        self.assertEqual(create('sprint', 'easy').status_code, 400)
        replay = create('sprint', 'easy', True)
        self.assertEqual(replay.status_code, 201, replay.data)
        saved.refresh_from_db()
        self.assertEqual([q['id'] for q in saved.state['bank']], [easy.pk])

    def test_reset_unranked_kahoot_rotates_pin_and_keeps_projector(self):
        from .engine import live_state
        from .models import Question
        from .views import questions
        self.client.force_login(self.host)
        for i in range(30):
            Question.objects.create(edition=self.edition, bank='live', prompt=f'Question {i}',
                options=['a', 'b', 'c', 'd'], correct=0, reference='test only',
                created_by=self.host, approved_by=self.host)
        pool = questions(self.edition, 'live')
        previous_ids = {question['id'] for question in pool[:15]}
        state = live_state(pool[:15], 10)
        state.update(format='sprint', mode='standalone', phase='finished',
                     players={'sample': dict(label='Old player', score=1200)}, history=[{}])
        game = Event.objects.create(edition=self.edition, kind='live', name='Opening ceremony',
                                    created_by=self.host, pin='321321', state=state)
        player_token, _ = issue(game, 'player', label='Old player')
        projector_token, _ = issue(game, 'display')
        official = f'/api/v1/dic/operations/competitions/events/{game.pk}/?edition={self.edition.pk}'
        old_pin = game.pin
        result = self.client.post(official, {'action':'reset','version':game.version}, format='json')
        self.assertEqual(result.status_code, 200, result.data)
        game.refresh_from_db()
        self.assertNotEqual(game.pin, old_pin)
        self.assertEqual(result.json()['players'], 0)
        self.assertEqual(result.json()['phase'], 'lobby')
        self.assertEqual(result.json()['count'], 15)
        self.assertEqual(game.state['history'], [])
        self.assertEqual({int(i) for i in game.state['question_usage_archive']}, previous_ids)
        self.assertFalse(previous_ids & {question['id'] for question in game.state['bank']})
        url = f'/api/v1/dic/competitions/play/{game.pk}/'
        self.assertEqual(APIClient().get(url, HTTP_AUTHORIZATION='Bearer '+player_token).status_code, 404)
        self.assertEqual(APIClient().get(url, HTTP_AUTHORIZATION='Bearer '+projector_token).json()['pin'], game.pin)
        old_action = self.client.post(official, dict(action='start',version=0,phase='lobby',index=-1), format='json')
        self.assertEqual(old_action.status_code, 400)
        game.state['counts_toward_leaderboard'] = True
        game.save(update_fields=['state'])
        blocked = self.client.post(official, {'action':'reset','version':game.version}, format='json')
        self.assertEqual(blocked.status_code, 400)
        self.assertEqual(Audit.objects.filter(event=game, action='reset').count(), 1)

    def test_non_official_cannot_access_question_bank(self):
        staff = get_user_model().objects.create_user('ordinary-staff', password='test-only-password', is_staff=True)
        self.client.force_login(staff)
        self.assertEqual(self.client.get('/api/v1/dic/operations/competitions/bank/').status_code, 403)

    @override_settings(DIC_COMPETITIONS_ENABLED=False)
    def test_default_disabled_gate(self):
        token, _ = issue(self.event, 'display')
        self.client.credentials(HTTP_AUTHORIZATION='Bearer '+token)
        self.assertEqual(self.client.get(self.url).status_code, 404)

    def test_live_join_reconnect_and_independent_scoring(self):
        from .engine import live_state
        from .test_engine import q
        from django.utils import timezone
        event = Event.objects.create(edition=self.edition, kind='live', name='Synthetic Live',
            created_by=self.host, pin='831042', state=live_state([q(1)], 20))
        joined = self.client.post('/api/v1/dic/competitions/join/', {'pin':event.pin,'name':'Guest'}, format='json')
        self.assertEqual(joined.status_code, 201)
        token = joined.json()['token']
        official = f'/api/v1/dic/operations/competitions/events/{event.pk}/?edition={self.edition.pk}'
        play = f'/api/v1/dic/competitions/play/{event.pk}/'
        event.refresh_from_db()
        self.client.force_login(self.host)
        self.assertEqual(self.client.post(official, {'action':'start','version':0,'phase':'lobby','index':-1}, format='json').status_code, 200)
        self.client.logout()
        self.client.credentials(HTTP_AUTHORIZATION='Bearer '+token)
        self.assertEqual(self.client.post(play, {'action':'answer','index':0,'option':1}, format='json').status_code, 200)
        response = self.client.get(play).json()
        self.assertTrue(response['submitted'])
        self.assertNotIn('correct', response['question'])
        self.assertNotIn('leaderboard', response)
        event.refresh_from_db()
        event.state['deadline'] = timezone.now().timestamp()-1
        event.save(update_fields=['state'])
        self.client.credentials()
        self.client.force_login(self.host)
        r = self.client.post(official, {'action':'resolve','version':event.version}, format='json')
        self.assertEqual(r.status_code, 200)
        self.assertGreaterEqual(r.json()['leaderboard'][0]['score'], 500)
        self.event.refresh_from_db()
        self.assertEqual(self.event.state['scores'], [0,0])

    def test_quran_private_marks_and_publication(self):
        from django.contrib.auth.models import Permission
        event = Event.objects.create(edition=self.edition, kind='quran', name='Synthetic Quran',
            created_by=self.host, state={'phase':'reciting','categories':['A'],'criteria':{'memory':100},
            'entries':[{'id':'synthetic','name':'Contestant','category':'A','prompt':'private prompt'}],
            'marks':{}, 'current':'synthetic','judges':2,'deadline':None})
        token,_ = issue(event,'display')
        display = f'/api/v1/dic/competitions/play/{event.pk}/'
        official = f'/api/v1/dic/operations/competitions/events/{event.pk}/?edition={self.edition.pk}'
        self.client.credentials(HTTP_AUTHORIZATION='Bearer '+token)
        self.assertNotIn('entries', self.client.get(display).json())
        self.assertNotIn('marks', self.client.get(display).json())
        self.client.credentials()
        for n, score in enumerate([85,95]):
            judge = get_user_model().objects.create_user(username=f'synthetic-judge-{n}', is_staff=True)
            judge.user_permissions.add(Permission.objects.get(content_type__app_label='dic_competitions', codename='judge_event'),
                Permission.objects.get(content_type__app_label='dic', codename='can_view_dic_operations'))
            self.client.force_login(judge)
            r = self.client.get(official)
            self.assertEqual(r.status_code, 200)
            self.assertNotIn('marks', r.json())
            self.assertEqual(self.client.post(official, {'action':'judge','entry':'synthetic','marks':{'memory':score}}, format='json').status_code, 200)
            self.client.logout()
        self.client.force_login(self.host)
        event.refresh_from_db()
        self.assertEqual(self.client.post(official, {'action':'publish','version':event.version}, format='json').status_code, 200)
        self.client.logout()
        self.client.credentials(HTTP_AUTHORIZATION='Bearer '+token)
        public = self.client.get(display).json()
        self.assertEqual(public['results'][0]['score'],90)
        self.assertNotIn('marks',public)

    def test_draft_tournament_blocks_start_and_public_links(self):
        from dic.models import AcademicClass, House
        cls = AcademicClass.objects.create(edition=self.edition, name='Synthetic class')
        for i in range(8):
            House.objects.create(edition=self.edition, name=f'House {i}', gender='male')
        self.client.force_login(self.host)
        path = f'/api/v1/dic/operations/competitions/events/?edition={self.edition.pk}'
        made = self.client.post(path, {'kind':'quest','name':'Draft Quest','class_id':cls.pk,'draft':True,'reps':{}}, format='json')
        self.assertEqual(made.status_code, 201, made.data)
        self.assertEqual(made.data['phase'], 'draft')
        self.assertEqual(made.data['readiness']['required'], 70)
        roster = self.client.get(path.replace('/events/', '/roster/')).json()
        summary = roster['quests'][str(cls.pk)]
        self.assertEqual(summary['id'], str(made.data['id']))
        self.assertEqual((summary['saved'], summary['questions']), (0, 10))
        self.assertNotIn('teams', summary)
        official = f'/api/v1/dic/operations/competitions/events/{made.data["id"]}/?edition={self.edition.pk}'
        self.assertEqual(self.client.post(official, {'action':'issue','role':'display'}, format='json').status_code, 400)
        self.assertEqual(self.client.post(official, {'action':'start_tournament','version':0}, format='json').status_code, 400)
        self.assertEqual(self.client.get(official).data['phase'], 'draft')

    def test_bulk_approval_is_atomic_and_requires_confirmation(self):
        from .models import Question
        self.client.force_login(self.host)
        path = f'/api/v1/dic/operations/competitions/bank/?edition={self.edition.pk}'
        rows = [dict(bank='live', prompt=f'Synthetic question {i}', options=['A','B','C','D'], correct=0, reference='test only') for i in range(2)]
        response = self.client.post(path, {'rows':rows}, format='json')
        self.assertEqual(response.status_code, 201, response.data)
        ids = response.data['ids']
        self.assertFalse(Question.objects.filter(pk__in=ids, approved_by__isnull=False).exists())
        self.assertEqual(self.client.post(path, {'action':'approve_bulk','ids':ids}, format='json').status_code, 400)
        self.assertEqual(self.client.post(path, {'action':'approve_bulk','ids':ids+[99999999],'confirmed':True}, format='json').status_code, 400)
        self.assertFalse(Question.objects.filter(pk__in=ids, approved_by__isnull=False).exists())
        self.assertEqual(self.client.post(path, {'action':'approve_bulk','ids':ids,'confirmed':True}, format='json').status_code, 200)
        self.assertEqual(Question.objects.filter(pk__in=ids, approved_by=self.host).count(),2)

    def test_unassigned_judge_cannot_read_or_mark(self):
        from django.contrib.auth.models import Permission
        judge = get_user_model().objects.create_user(username='unassigned-judge', is_staff=True)
        judge.user_permissions.add(Permission.objects.get(content_type__app_label='dic_competitions', codename='judge_event'),
            Permission.objects.get(content_type__app_label='dic', codename='can_view_dic_operations'))
        event = Event.objects.create(edition=self.edition, kind='quran', name='Private Quran',
            created_by=self.host, state={'phase':'reciting','categories':['A'],'criteria':{'memory':100},
            'entries':[{'id':'synthetic','name':'Contestant','category':'A','prompt':'secret'}],
            'marks':{},'current':'synthetic','judges':1,'judge_ids':[self.host.pk],'deadline':None})
        official = f'/api/v1/dic/operations/competitions/events/{event.pk}/?edition={self.edition.pk}'
        self.client.force_login(judge)
        self.assertEqual(self.client.get(official).status_code,403)
        self.assertEqual(self.client.post(official, {'action':'judge','entry':'synthetic','marks':{'memory':100}}, format='json').status_code,403)
        listing = self.client.get(f'/api/v1/dic/operations/competitions/events/?edition={self.edition.pk}')
        self.assertEqual(listing.data['events'],[])

    def test_quran_setup_edit_is_validated_and_locked_when_reciting(self):
        from dic.test_allocation import AllocationFixtures
        camper = AllocationFixtures().make_participant(self.edition, name='Synthetic eligible contestant')
        data = dict(kind='quran', name='Quran configuration', categories=['A'], portions={'A':'Synthetic portion'},
                    criteria={'Memory':100}, judges=1, judge_ids=[self.host.pk],
                    entries=[dict(id=str(camper.pk), category='A', prompt='Synthetic prompt')])
        self.client.force_login(self.host)
        path = f'/api/v1/dic/operations/competitions/events/?edition={self.edition.pk}'
        created = self.client.post(path, data, format='json')
        self.assertEqual(created.status_code,201,created.data)
        official = f'/api/v1/dic/operations/competitions/events/{created.data["id"]}/?edition={self.edition.pk}'
        self.assertEqual(self.client.post(official, {**data,'criteria':{'Memory':90},'action':'update_setup','version':0}, format='json').status_code,400)
        modified = {**data,'criteria':{'Memory':80,'Fluency':20},'action':'update_setup','version':0}
        result = self.client.post(official,modified,format='json')
        self.assertEqual(result.status_code,200,result.data)
        self.assertEqual(result.data['criteria'],modified['criteria'])
        self.assertEqual(self.client.post(official,{'action':'call','entry':str(camper.pk),'version':1},format='json').status_code,200)
        self.assertEqual(self.client.post(official,{**modified,'version':2},format='json').status_code,400)

    def test_source_counts_are_class_specific_and_require_approval(self):
        self.event.delete()  # Synthetic bracket reserves IDs 0 through 76.
        from dic.models import AcademicClass
        from .models import Question
        self.client.force_login(self.host)
        path = f'/api/v1/dic/operations/competitions/bank/?edition={self.edition.pk}'
        names = ['Taleem', 'Tahdheeb Lower', 'Tahdheeb Upper', 'Dawah']
        for i, name in enumerate(names):
            AcademicClass.objects.create(edition=self.edition, name=name)
            for j in range(i+3):
                Question.objects.create(edition=self.edition, bank=name, prompt=f'Q{j}',
                    options=['A','B','C','D'], correct=0, created_by=self.host,
                    approved_by=self.host if j else None,
                    reference='General' if j==1 else '[camp] Lesson 1')
        counts = self.client.get(path).data['readiness']
        for i, name in enumerate(names):
            self.assertEqual(counts[name]['general'], 1)
            self.assertEqual(counts[name]['camp'], i+1)

    def make_kahoot(self, bank='live', **fields):
        from .models import Question
        Question.objects.create(edition=self.edition, bank=bank, prompt='Review', options=['a','b','c','d'],
                                correct=1, reference='test', approved_by=self.host, created_by=self.host)
        self.client.force_login(self.host)
        path = f'/api/v1/dic/operations/competitions/events/?edition={self.edition.pk}'
        response = self.client.post(path, dict(kind='live', name='Quiz', questions=1, **fields), format='json')
        self.assertEqual(response.status_code,201,response.data)
        return response.json()

    def test_class_session_is_scoped_to_its_bank(self):
        from dic.models import AcademicClass
        cls = AcademicClass.objects.create(edition=self.edition,name='Upper')
        game = self.make_kahoot(bank='live:Upper', mode='classroom',class_id=cls.pk)
        self.assertEqual(game['class_label'],'Upper')
        self.assertEqual(game['mode'],'classroom')

    def test_standalone_does_not_interrupt_quest(self):
        game = self.make_kahoot(mode='standalone')
        self.assertIsNone(game['parent'])
        self.event.refresh_from_db()
        self.assertFalse(self.event.state['paused'])
        self.assertEqual(self.event.version,0)

    def test_quest_intermission_preserves_question_and_scores(self):
        from django.utils import timezone
        self.client.force_login(self.host)
        def post(event, action, status=200, **data):
            event.refresh_from_db()
            path=f'/api/v1/dic/operations/competitions/events/{event.pk}/?edition={self.edition.pk}'
            response=self.client.post(path,dict(action=action,version=event.version,**data),format='json')
            self.assertEqual(response.status_code,status,response.data)
            return response.json()
        post(self.event,'select',tile=0)
        post(self.event,'reveal_question')
        post(self.event,'pause')
        session=self.make_kahoot(mode='intermission',parent=str(self.event.pk))
        post(self.event,'resume',400)
        remaining=self.event.state['remaining']
        game=Event.objects.get(pk=session['id'])
        player=APIClient()
        joined=player.post('/api/v1/dic/competitions/join/',dict(pin=game.pin,name='Guest'),format='json')
        player.credentials(HTTP_AUTHORIZATION='Bearer '+joined.json()['token'])
        url=f'/api/v1/dic/competitions/play/{game.pk}/'
        post(game,'start')
        self.assertEqual(player.post(url,dict(action='answer',index=0,option=1),format='json').status_code,200)
        view=player.get(url).json()
        self.assertTrue(view['submitted'])
        self.assertNotIn('correct',view['question'])
        game.refresh_from_db()
        game.state['deadline']=timezone.now().timestamp()-1
        game.save(update_fields=['state'])
        self.assertGreater(post(game,'resolve')['leaderboard'][0]['score'],0)
        self.assertEqual(post(game,'start')['phase'],'finished')
        post(self.event,'resume')
        self.event.refresh_from_db()
        state=self.event.state
        self.assertEqual(state['selected'],0)
        self.assertEqual(state['scores'],[0,0])
        self.assertAlmostEqual(state['deadline']-timezone.now().timestamp(),remaining,delta=2)

    def test_quran_break_locks_until_kahoot_ends(self):
        event=Event.objects.create(edition=self.edition,kind='quran',name='Recitation',created_by=self.host,
            state=dict(phase='ready',entries=[],categories=[],criteria={},marks={},judges=2))
        self.client.force_login(self.host)
        def post(obj,action):
            obj.refresh_from_db()
            path=f'/api/v1/dic/operations/competitions/events/{obj.pk}/?edition={self.edition.pk}'
            return self.client.post(path,dict(action=action,version=obj.version),format='json')
        self.assertEqual(post(event,'pause').status_code,200)
        game=self.make_kahoot(mode='intermission',parent=str(event.pk))
        self.assertEqual(post(event,'resume').status_code,400)
        self.assertEqual(post(Event.objects.get(pk=game['id']),'end').status_code,200)
        self.assertFalse(post(event,'resume').json()['paused'])


from dic.test_participant_portal import PortalFixtures, TEST_DELIVERY


@override_settings(DIC_COMPETITIONS_ENABLED=True, **TEST_DELIVERY)
class KahootPortalTests(PortalFixtures, TestCase):
    def test_classroom_membership_and_rejoin(self):
        from dic.models import AcademicClass, AcademicAssignment
        from .engine import live_state
        from .test_engine import q
        cls = AcademicClass.objects.create(edition=self.edition,name='Synthetic Upper')
        state = live_state([q(1)],20)
        state.update(mode='classroom',class_id=cls.pk,class_label=cls.name)
        event=Event.objects.create(edition=self.edition,kind='live',name='Kahoot',
            created_by=self.id_manager,pin='892342',state=state)
        guest=APIClient()
        pin=event.pin
        self.assertEqual(guest.post('/api/v1/dic/competitions/join/',dict(pin=pin,name='Guest'),format='json').status_code,400)
        path='/api/v1/dic/participant/kahoot/'
        body=dict(pin=pin,item_id=self.item.pk)
        self.assertIn(guest.post(path,body,format='json').status_code,(401,403))
        client,_=self.login()
        def join():
            return client.post(path,body,content_type='application/json',HTTP_X_CSRFTOKEN=self.csrf(client))
        self.assertEqual(join().status_code,403)
        person=self.item.participant
        AcademicAssignment.objects.update_or_create(participant=person,edition=self.edition,defaults={'academic_class':cls})
        first=join().json()
        second=join().json()
        self.assertNotEqual(first['token'],second['token'])
        event.refresh_from_db()
        self.assertEqual(len(event.state['players']),1)
        url=f'/api/v1/dic/competitions/play/{event.pk}/'
        guest.credentials(HTTP_AUTHORIZATION='Bearer '+second['token'])
        response=guest.get(url)
        self.assertEqual(response.json()['me']['label'],'Camper 001')
        self.assertNotIn(str(person.pk),str(response.json()))
        self.assertNotIn(person.full_name,str(response.json()))

@override_settings(DIC_COMPETITIONS_ENABLED=True)
class ConfigurableKahootTests(TestCase):
    setUp = CompetitionAccessTests.setUp

    def test_lobby_settings_and_answer_revisions(self):
        from .models import Question
        from django.utils import timezone
        from datetime import timedelta
        from unittest.mock import patch
        for i in range(12):
            Question.objects.create(edition=self.edition, bank='live', prompt=f'Game question {i}',
                options=['A','B','C','D'], correct=1, reference='Synthetic',
                created_by=self.host, approved_by=self.host)
        self.client.force_login(self.host)
        base = '/api/v1/dic/operations/competitions/events/'
        query = f'?edition={self.edition.pk}'
        game_response = self.client.post(base+query, dict(kind='live',name='Custom',format='classic',questions=2,seconds=20),format='json')
        self.assertEqual(game_response.status_code,201,game_response.data)
        game=Event.objects.get(pk=game_response.data['id'])
        player=APIClient()
        joined=player.post('/api/v1/dic/competitions/join/',dict(pin=game.pin,name='Player'),format='json')
        self.assertEqual(joined.status_code,201,joined.data)
        player.credentials(HTTP_AUTHORIZATION='Bearer '+joined.data['token'])
        url=f'/api/v1/dic/competitions/play/{game.pk}/'
        official=base+str(game.pk)+'/'+query
        def config(**fields):
            game.refresh_from_db()
            return self.client.post(official,dict(action='configure_game',version=game.version,**fields),format='json')
        response=config(questions=5,seconds=35)
        self.assertEqual(response.status_code,200,response.data)
        self.assertEqual((response.data['count'],response.data['seconds'],response.data['players']),(5,35,1))
        self.assertEqual(response.data['pin'],game.pin)
        self.assertEqual(config(questions=50,seconds=35).status_code,400)
        game.refresh_from_db()
        self.assertEqual(len(game.state['bank']),5)
        self.assertEqual(player.get(url).data['count'],5)
        start=timezone.now()
        with patch('dic_competitions.views.timezone.now',return_value=start):
            response=self.client.post(official,dict(action='start',version=game.version),format='json')
            self.assertEqual(response.status_code,200,response.data)
            self.assertEqual(response.data['deadline'],start.timestamp()+35)
            self.assertEqual(config(questions=1,seconds=10).status_code,400)
            self.assertEqual(player.post(url,dict(action='answer',index=0,option=0,answer_revision=0),format='json').status_code,200)
        with patch('dic_competitions.views.timezone.now',return_value=start+timedelta(seconds=5)):
            result=player.post(url,dict(action='answer',index=0,option=1,answer_revision=1),format='json')
            self.assertEqual(result.status_code,200,result.data)
            self.assertEqual(result.data['selected_answer'],1)
            self.assertEqual(result.data['answer_revision'],2)
            self.assertEqual(result.data['phase'],'question')
            self.assertTrue(result.data['can_change_answer'])
            self.assertNotIn('correct',result.data['question'])
            self.assertEqual(player.post(url,dict(action='answer',index=0,option=0,answer_revision=1),format='json').status_code,400)
        game.refresh_from_db()
        with patch('dic_competitions.views.timezone.now',return_value=start+timedelta(seconds=35)):
            result=self.client.post(official,dict(action='resolve',version=game.version),format='json')
            self.assertEqual(result.status_code,200,result.data)
            self.assertEqual(result.data['distribution'],[0,1,0,0])
            self.assertEqual(player.get(url).data['feedback']['points'],929)
            self.assertEqual(player.post(url,dict(action='answer',index=0,option=0,answer_revision=2),format='json').status_code,400)
