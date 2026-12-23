from django.contrib.auth import get_user_model
from django.contrib.auth.models import Permission
from django.test import TestCase, override_settings
from rest_framework.test import APIClient

from dic.activity_scoring_api import camper_scores
from dic.test_participant_portal import PortalFixtures
from . import engine
from .models import Event
from .views import persist


@override_settings(DIC_COMPETITIONS_ENABLED=True)
class JudgesAndRankedScoresTests(PortalFixtures, TestCase):
    def test_panel_signs_in_and_scores_without_operations_access(self):
        users = get_user_model().objects
        permission = Permission.objects.get(content_type__app_label='dic_competitions', codename='judge_event')
        judges = [users.create_user(f'judge-{n}', password='local-test-only', is_staff=True) for n in range(3)]
        for judge in judges:
            judge.user_permissions.add(permission)
        event = Event.objects.create(edition=self.edition, created_by=judges[0], kind='quran', name='Panel',
            state=dict(phase='reciting', current='sample', judges=2, judge_ids=[j.pk for j in judges[:2]],
                       marks={}, categories=['One juz'], criteria={'Accuracy': 100},
                       entries=[dict(id='sample', name='Sample', prompt='Current passage', category='One juz'),
                                dict(id='next', name='Next', prompt='Future passage', category='One juz')]))
        base = '/api/v1/dic/competitions/judges/'
        url = f'{base}{event.pk}/'
        for index, judge in enumerate(judges):
            client = APIClient(enforce_csrf_checks=True)
            client.get(base+'csrf/')
            credentials = dict(username=judge.username, password='local-test-only')
            if index == 0:
                self.assertEqual(client.post(url+'login/', credentials, format='json').status_code, 403)
            csrf = client.get(base+'csrf/').json()['csrfToken']
            logged_in = client.post(url+'login/', credentials, format='json', HTTP_X_CSRFTOKEN=csrf)
            if index == 2:
                self.assertEqual(logged_in.status_code, 401)
                client.force_login(judge)
                self.assertEqual(client.get(url).status_code, 404)
                continue
            self.assertEqual(logged_in.status_code, 200, logged_in.data)
            self.assertEqual(client.get('/api/v1/dic/operations/auth/me/').status_code, 403)
            desk = client.get(url).json()
            self.assertEqual([entry['id'] for entry in desk['entries']], ['sample'])
            self.assertNotIn('marks', desk)
            self.assertNotIn('results', desk)
            csrf = client.get(base+'csrf/').json()['csrfToken']
            result = client.post(url, dict(action='publish'), format='json', HTTP_X_CSRFTOKEN=csrf)
            self.assertEqual(result.status_code, 403)
            mark = client.post(url, dict(action='judge', entry='sample', marks={'Accuracy': 80+index}),
                               format='json', HTTP_X_CSRFTOKEN=csrf)
            self.assertEqual(mark.status_code, 200, mark.data)
            self.assertEqual(client.get(url).json()['my_marks'], {'sample': {'Accuracy': 80+index}})
        event.refresh_from_db()
        self.assertEqual(len(event.state['marks']['sample']), 2)

    def test_ranked_finalization_only_credits_linked_campers_once(self):
        state = engine.live_state([{'id': 'a'}, {'id': 'b'}], 20)
        state.update(format='classic', counts_toward_leaderboard=True, phase='finale',
                     players={'1': {'score': 1500, 'label': 'Camper'}, '2': {'score': 2000, 'label': 'Guest'}},
                     camper_players={str(self.item.participant_id): '1'}, history=[{}, {}], revealed=0)
        game = Event.objects.create(edition=self.edition, created_by=self.id_manager, kind='live',
                                    name='Ranked Kahoot', state=state)
        persist(game, 'finish_timing')
        self.assertEqual(camper_scores(self.item, 1)['total'], 0)
        engine.live_command(game.state, 'reveal_place', 0)
        persist(game, 'reveal_place')
        self.assertNotIn('camper_points', game.state)
        engine.live_command(game.state, 'reveal_place', 0)
        persist(game, 'reveal_place')
        persist(game, 'retry')
        self.assertEqual(list(game.state['camper_points']['awards']), [str(self.item.participant_id)])
        score = camper_scores(self.item, 1)
        self.assertEqual(str(score['total']), '7.50')
        self.assertEqual(score['count'], 1)
        self.assertEqual(score['history'][0]['activity'], 'Ranked Kahoot')
        for fields in (dict(rehearsal=True), dict(counts_toward_leaderboard=False), dict(history=[{}])):
            inactive = {key:value for key,value in game.state.items() if key!='camper_points'}
            other = Event.objects.create(edition=self.edition, created_by=self.id_manager, kind='live',
                                          name='Excluded', state={**inactive, **fields})
            persist(other, 'finish')
            self.assertNotIn('camper_points', other.state)
        self.assertEqual(camper_scores(self.item, 1)['count'], 1)
