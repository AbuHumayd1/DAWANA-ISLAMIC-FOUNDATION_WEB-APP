from unittest.mock import patch
from django.contrib.auth import get_user_model
from django.test import TestCase, override_settings
from rest_framework.test import APIClient
from dic.test_participant_portal import PortalFixtures, TEST_DELIVERY
from .models import Access, Audit, Event
from . import recitation
from .voice_mic import _signals
from .views import issue


def sdp(direction):
    return ('v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\n'
            'm=audio 9 UDP/TLS/RTP/SAVPF 111\r\nc=IN IP4 0.0.0.0\r\n'
            'a=fingerprint:sha-256 AA:BB\r\na='+direction+'\r\n')


@override_settings(DIC_COMPETITIONS_ENABLED=True, **TEST_DELIVERY)
class ParticipantVoiceMicTests(PortalFixtures, TestCase):
    def setUp(self):
        super().setUp()
        _signals.clear()
        self.addCleanup(_signals.clear)
        self.host_user = get_user_model().objects.create_superuser(username='mic-host', password='synthetic')
        self.host = APIClient()
        self.host.force_login(self.host_user)
        state = recitation.setup([-1, -2, -3])
        state['question_scoring'] = True
        state['automatic_tracking_enabled'] = True
        recitation.register(state, 'synthetic-mic', 'Synthetic microphone contestant', [30])
        recitation.apply(state, 'call', {'entry': 'synthetic-mic'})
        recitation.choose_question(state, 'synthetic-mic', 0)
        recitation.open_selection(state, {'entry': 'synthetic-mic'})
        self.event = Event.objects.create(edition=self.edition, kind='quran', name='Mic test', created_by=self.host_user, state=state)
        self.host_path = f'/api/v1/dic/operations/competitions/events/{self.event.pk}/voice-mic/?edition={self.edition.pk}'
        self.public_path = f'/api/v1/dic/competitions/voice-mic/{self.event.pk}/'
        self.participant, self.access = self.client_role('participant', label='synthetic-mic')
        self.projector, _ = self.client_role('display')

    def client_role(self, role, **fields):
        token, access = issue(self.event, role, **fields)
        client = APIClient()
        client.credentials(HTTP_AUTHORIZATION='Bearer '+token)
        return client, access

    def open(self):
        response = self.host.post(self.host_path, {'action':'open'}, format='json')
        self.assertEqual(response.status_code, 200, response.data)
        return response.json()['session_id']

    def offer(self, session, message=None):
        return self.participant.post(self.public_path, {'action':'offer','session_id':session,'sdp':message or sdp('sendonly')}, format='json')

    def answer(self, session):
        return self.host.post(self.host_path, {'action':'answer','session_id':session,'sdp':sdp('recvonly')}, format='json')

    def test_negotiation_is_private_audio_only_and_never_changes_scoring(self):
        previous = self.event.state
        before = Audit.objects.filter(event=self.event).count()
        self.assertEqual(self.participant.get(self.public_path).json(), {'session_id':None,'status':'idle'})
        session = self.open()
        initial = self.participant.get(self.public_path)
        self.assertEqual(initial.json(), {'session_id':session,'status':'waiting','answer':None})
        self.assertEqual(initial['Cache-Control'], 'no-store')
        self.assertEqual(self.offer(session).status_code, 200)
        host = self.host.get(self.host_path).json()
        self.assertEqual(host['offer']['type'], 'offer')
        self.assertNotIn('answer',host)
        self.assertEqual(self.answer(session).status_code, 200)
        result = self.participant.get(self.public_path)
        self.assertEqual(set(result.json()), {'session_id','status','answer'})
        self.assertEqual(result.json()['answer']['type'],'answer')
        self.assertEqual(self.offer(session).status_code, 200)  # same offer retry
        self.assertEqual(self.answer(session).status_code, 200)  # same answer retry
        regular = self.participant.get(f'/api/v1/dic/competitions/play/{self.event.pk}/').json()
        self.assertFalse({'passage','tracking','scores','judge_assessments','marks','answer'} & regular.keys())
        self.event.refresh_from_db()
        self.assertEqual(self.event.state, previous)
        self.assertEqual(self.event.version, 0)
        self.assertEqual(Audit.objects.filter(event=self.event).count(), before)

    def test_unauthorized_roles_and_bad_sdp_never_exchange(self):
        session = self.open()
        stale, _ = self.client_role('participant', label='another-contestant')
        for client in (APIClient(), self.projector, stale):
            self.assertEqual(client.get(self.public_path).status_code, 404)
            self.assertEqual(client.post(self.public_path, {'action':'offer','session_id':session,'sdp':sdp('sendonly')},format='json').status_code,404)
        self.assertIn(APIClient().get(self.host_path).status_code, (401,403))
        self.assertIn(self.participant.get(self.host_path).status_code, (401,403))
        self.assertEqual(self.participant.post(self.public_path, {'action':'answer','session_id':session,'sdp':sdp('recvonly')},format='json').status_code,403)
        self.assertEqual(self.offer(session,sdp('sendrecv')).status_code,400)
        self.assertEqual(self.offer(session,sdp('sendonly')+'m=video 9 UDP/TLS/RTP/SAVPF 100\r\n').status_code,400)
        self.assertEqual(self.offer(session,sdp('sendonly')+'a=x:'+('z'*12000)).status_code,400)
        self.assertIsNone(self.host.get(self.host_path).json()['offer'])
        other = APIClient()
        other.force_login(get_user_model().objects.create_superuser(username='other-mic-host',password='synthetic'))
        self.assertEqual(other.get(self.host_path).status_code,403)
        self.assertEqual(other.post(self.host_path,{'action':'stop','session_id':session},format='json').status_code,403)

    def test_closed_question_revoked_link_expiry_and_stale_replacement_stop(self):
        with patch('dic_competitions.voice_mic.monotonic', return_value=100):
            first = self.open()
            self.assertEqual(self.offer(first).status_code, 200)
        with patch('dic_competitions.voice_mic.monotonic', return_value=116):
            self.assertEqual(self.participant.get(self.public_path).json()['session_id'], None)
            second = self.open()
            self.assertNotEqual(first, second)
            self.assertEqual(self.participant.post(self.public_path,{'action':'stop','session_id':first},format='json').status_code,404)
            self.assertEqual(self.participant.get(self.public_path).json()['session_id'],second)
            self.access.delete()
            self.assertEqual(self.participant.get(self.public_path).status_code,404)
            replacement, _ = self.client_role('participant',label='synthetic-mic')
            self.assertEqual(replacement.get(self.public_path).json()['session_id'],None)
            third = self.open()
            self.assertNotEqual(second,third)
            self.event.refresh_from_db()
            self.event.state['rounds']['synthetic-mic'][-1]['closed']=True
            self.event.save(update_fields=['state'])
            self.assertEqual(replacement.get(self.public_path).status_code,404)
            self.assertEqual(self.host.get(self.host_path).status_code,404)

    def test_participant_stop_releases_host_session(self):
        session = self.open()
        self.assertEqual(self.participant.post(self.public_path, {'action':'stop','session_id':session},format='json').status_code,200)
        self.assertEqual(self.host.get(self.host_path).json()['session_id'],None)

    def test_disabled_automatic_tracking_cannot_open_or_continue_remote_mic(self):
        session = self.open()
        self.event.refresh_from_db()
        self.event.state['automatic_tracking_enabled'] = False
        self.event.save(update_fields=['state'])
        self.assertEqual(self.host.post(self.host_path, {'action':'open'}, format='json').status_code,404)
        self.assertEqual(self.participant.get(self.public_path).status_code,404)
        self.assertEqual(self.offer(session).status_code,404)
