from django.contrib.auth import get_user_model
from django.contrib.auth.models import Permission
from django.test import TestCase, override_settings
from django.test.utils import CaptureQueriesContext
from django.db import connection
from rest_framework.test import APIClient

from dic.test_participant_portal import PortalFixtures, TEST_DELIVERY
from .models import Access, Event
from .test_voice_mic import sdp


@override_settings(DIC_COMPETITIONS_ENABLED=True, CORS_ALLOWED_ORIGINS=['https://portal.example.test'], **TEST_DELIVERY)
class LivePracticeTests(PortalFixtures, TestCase):
    def test_private_standalone_room_uses_real_hifz_and_both_microphones(self):
        users = get_user_model()
        owner = users.objects.create_superuser('practice-owner', password='synthetic')
        host = APIClient()
        host.force_login(owner)
        root = '/api/v1/dic/operations/competitions/events/'
        query = f'?edition={self.edition.pk}'
        # Existing official competition and legacy practice are separate.
        official = host.post(root+query, dict(kind='quran', name='Official', guided=True,
                                              live_hifz=True, judge_ids=[]), format='json')
        legacy = host.post(root+query, dict(kind='quran', name='Legacy', open_play=True), format='json')
        self.assertEqual(official.status_code, 201, official.data)
        self.assertEqual(legacy.status_code, 201, legacy.data)
        snapshots = list(Event.objects.values_list('pk', 'state', 'version'))
        before_users = users.objects.count()

        payload = dict(kind='quran', name='Qur’an practice', open_play=True, live_practice=True)
        response = host.post(root+query, payload, format='json')
        self.assertEqual(response.status_code, 201, response.data)
        session = response.data
        pk, entry = session['id'], session['entries'][0]['id']
        self.assertTrue(session['question_scoring'])
        self.assertTrue(session['live_practice'])
        self.assertTrue(session['rehearsal'])
        self.assertFalse(session['automatic_tracking_enabled'])
        self.assertEqual(session['judge_ids'], [-1,-2,-3])
        self.assertEqual(session['entries'][0]['name'], 'Practice contestant')
        self.assertEqual(users.objects.count(), before_users)
        self.assertEqual(host.post(root+query, payload, format='json').data['id'], pk)
        self.assertEqual(host.post(root+query, dict(kind='quran',name='Legacy',open_play=True),
                                   format='json').data['id'], legacy.data['id'])
        path = root+pk+'/'+query
        play = f'/api/v1/dic/competitions/play/{pk}/'
        desk = f'/api/v1/dic/competitions/judges/{pk}/'
        def command(action, **extra):
            current = Event.objects.get(pk=pk)
            result = host.post(path, dict(action=action, version=current.version, **extra), format='json')
            self.assertEqual(result.status_code, 200, result.data)
            return result.data
        def bearer(token):
            client = APIClient()
            client.credentials(HTTP_AUTHORIZATION='Bearer '+token)
            return client
        # An unrelated staff host cannot open, signal, list or reset our test room.
        other = APIClient()
        other.force_login(users.objects.create_superuser('other-practice-host', password='synthetic'))
        self.assertEqual(other.get(path).status_code, 404)
        self.assertNotIn(pk, [e['id'] for e in other.get(root+query).data['events']])
        self.assertIn(official.data['id'], [e['id'] for e in other.get(root+query).data['events']])
        self.assertEqual(other.post(path, dict(action='reset_open_play', version=0), format='json').status_code, 404)
        # Assign individual named, passwordless judges from synthetic seats.
        invitation = command('issue_shared_judges')
        judges = []
        for seat in [-1,-2,-3]:
            join = bearer(invitation['token']).post(desk+'join/', {'code':invitation['codes'][str(seat)]}, format='json')
            self.assertEqual(join.status_code, 201, join.data)
            judges.append(bearer(join.data['token']))
        projector = bearer(command('issue', role='display')['token'])
        command('call', entry=entry)
        participant = bearer(command('issue', role='participant')['token'])
        self.assertEqual(participant.get(play).data['count'], 4)
        self.assertEqual(participant.post(play,dict(action='select',slot=0),format='json').status_code,200)
        self.assertNotIn('passage',projector.get(play).data)
        self.assertEqual(host.get(path).data['selected_slot'],0)
        command('open_selected',entry=entry,slot=0)
        passage = projector.get(play).data['passage']
        # The stable-URL transport is only a cache hint, not authorization.
        sync = projector.get(play, HTTP_X_COMPETITION_SYNC='full',
                             HTTP_X_COMPETITION_TRACKING_BASE='',HTTP_X_COMPETITION_HEARTBEAT='')
        self.assertEqual(sync.status_code,200)
        hints = dict(HTTP_X_COMPETITION_SYNC=sync.data['sync_revision'],
                     HTTP_X_COMPETITION_TRACKING_BASE=sync.data['tracking_base'],
                     HTTP_X_COMPETITION_HEARTBEAT=sync.data['display_heartbeat'])
        self.assertTrue(hints['HTTP_X_COMPETITION_HEARTBEAT'].startswith('hd1.'))
        with CaptureQueriesContext(connection) as reads:
            self.assertTrue(projector.get(play, **hints).data['unchanged'])
        self.assertFalse(any('"dic_competitions_event"."state"' in query['sql'] for query in reads))
        tampered = {**hints,'HTTP_X_COMPETITION_HEARTBEAT':hints['HTTP_X_COMPETITION_HEARTBEAT'][:-1]+'x'}
        with CaptureQueriesContext(connection) as reads:
            self.assertEqual(projector.get(play, **tampered).status_code,200)
        self.assertTrue(any('"dic_competitions_event"."state"' in query['sql'] for query in reads))
        self.assertEqual(APIClient().get(play, **hints).status_code,404)
        self.assertNotIn('passage',participant.get(play, **hints).data)
        preflight = APIClient().options(play, HTTP_ORIGIN='https://portal.example.test',
                        HTTP_ACCESS_CONTROL_REQUEST_METHOD='GET',
                        HTTP_ACCESS_CONTROL_REQUEST_HEADERS='authorization,x-competition-sync,x-competition-tracking-base,x-competition-heartbeat')
        self.assertIn('x-competition-sync',preflight.get('Access-Control-Allow-Headers',''))
        self.assertIn('x-competition-tracking-base',preflight.get('Access-Control-Allow-Headers',''))
        self.assertIn('x-competition-heartbeat',preflight.get('Access-Control-Allow-Headers',''))

        self.assertEqual(len(passage['lines']),10)
        for client in judges:
            self.assertEqual(client.get(desk).data['passage'],passage)
            self.assertNotIn('judge_assessments',client.get(desk).data)
        participant_state = participant.get(play).data
        self.assertFalse({'passage','tracking','marks','judge_assessments','errors','results'} & participant_state.keys())
        self.assertTrue(participant_state['rehearsal'])
        command('configure_auto_tracking', enabled=True)
        remote_host = root+pk+'/voice-mic/'+query
        remote_participant = f'/api/v1/dic/competitions/voice-mic/{pk}/'
        self.assertEqual(other.get(remote_host).status_code,404)
        opened = host.post(remote_host,dict(action='open'),format='json')
        self.assertEqual(opened.status_code,200,opened.data)
        session_id = opened.data['session_id']
        self.assertEqual(participant.post(remote_participant,dict(action='offer',session_id=session_id,sdp=sdp('sendonly')),format='json').status_code,200)
        self.assertEqual(host.post(remote_host,dict(action='answer',session_id=session_id,sdp=sdp('recvonly')),format='json').status_code,200)
        self.assertEqual(projector.get(remote_participant).status_code,404)
        self.assertEqual(set(participant.get(remote_participant).data),{'session_id','status','answer'})
        before = judges[1].get(desk).data['my_question']['scores']
        # The normal production automatic writer, followed by a manual override.
        sid = '12345678-1234-1234-1234-123456789abc'
        command('track_position',entry=entry,slot=0,mode='start_auto',session=sid,tracking_revision=0)
        auto=projector.get(play, HTTP_X_COMPETITION_SYNC='full',HTTP_X_COMPETITION_HEARTBEAT='').data
        auto_hints=dict(HTTP_X_COMPETITION_SYNC=auto['sync_revision'],HTTP_X_COMPETITION_TRACKING_BASE=auto['tracking_base'],
                        HTTP_X_COMPETITION_HEARTBEAT=auto['display_heartbeat'])
        # A lease expiry changes the displayed mode without a version write.
        until=int(auto['display_heartbeat'].split('.')[2])
        self.assertLessEqual(until,Event.objects.get(pk=pk).state['rounds'][entry][-1]['tracking']['lease_until'])
        command('track_position',entry=entry,slot=0,mode='auto_move',session=sid,tracking_revision=1,position=2)
        moved=projector.get(play,**auto_hints).data
        self.assertTrue(moved['tracking_only'])
        self.assertEqual(moved['tracking']['position'],2)
        self.assertEqual(projector.get(play).data['tracking']['position'],2)
        self.assertEqual(judges[1].get(desk).data['my_question']['scores'],before)
        command('track_position',entry=entry,slot=0,mode='move',tracking_revision=2,position=1)
        self.assertEqual(projector.get(play).data['tracking']['position'],1)
        self.assertNotIn('mode',projector.get(play).data['tracking'])
        command('finish_passage',entry=entry,slot=0)
        self.assertNotIn('passage',projector.get(play).data)
        closed=projector.get(play,**auto_hints).data
        self.assertFalse(closed.get('unchanged',False))
        self.assertNotIn('passage',closed)
        self.assertEqual(participant.get(remote_participant).status_code,404)
        # Reset revokes all previous participant and judge capabilities, even
        # unclaimed shared invitations, while the practice projector stays open.
        reset = command('reset_open_play')
        self.assertEqual(reset['phase'],'ready')
        self.assertNotEqual(reset['entries'][0]['id'], entry)
        self.assertFalse(reset['automatic_tracking_enabled'])
        self.assertFalse(Access.objects.filter(event_id=pk,role__in=['participant','judge','judge_join','judge_claim']).exists())
        self.assertEqual(participant.get(play).status_code,404)
        self.assertIn(judges[0].get(desk).status_code,(401,403,404))
        self.assertEqual(projector.get(play).status_code,200)
        self.assertNotIn('passage',projector.get(play).data)
        fresh=projector.get(play,HTTP_X_COMPETITION_SYNC='full',HTTP_X_COMPETITION_HEARTBEAT='').data
        command('close_projector',access_id=Access.objects.get(event_id=pk,role='display').pk)
        self.assertEqual(projector.get(play,HTTP_X_COMPETITION_SYNC=fresh['sync_revision'],
                                       HTTP_X_COMPETITION_HEARTBEAT=fresh['display_heartbeat']).status_code,404)
        for eid, state, version in snapshots:
            event = Event.objects.get(pk=eid)
            self.assertEqual(event.state,state)
            self.assertEqual(event.version,version)

    def test_host_only_can_open_practice_without_judge_permission(self):
        host_user = get_user_model().objects.create_user('host-only-practice', is_staff=True)
        host_user.user_permissions.add(Permission.objects.get(content_type__app_label='dic_competitions',codename='host_event'))
        # The operations API also requires entry to the staff workspace.
        host_user.user_permissions.add(Permission.objects.get(content_type__app_label='dic',codename='can_view_dic_operations'))
        host = APIClient()
        host.force_login(host_user)
        root = f'/api/v1/dic/operations/competitions/events/?edition={self.edition.pk}'
        result = host.post(root, dict(kind='quran',name='Practice',open_play=True,live_practice=True),format='json')
        self.assertEqual(result.status_code,201,result.data)
        self.assertTrue(result.data['question_scoring'])
        self.assertEqual(APIClient().post(root,dict(kind='quran',name='Practice',open_play=True,live_practice=True),format='json').status_code,403)
