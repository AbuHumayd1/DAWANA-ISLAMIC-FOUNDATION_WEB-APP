"""Ephemeral, permissioned signalling for the contestant's optional remote mic.

Only WebRTC session descriptions are exchanged here. Audio is encrypted and
peer-to-peer, never sent to Django, stored, transcribed, or scored here.
The existing one-worker Render service needs no new infrastructure. A worker
restart expires all signalling; clients reconnect or use the host microphone.
"""
from threading import RLock
from time import monotonic, time
from uuid import uuid4

from django.core.cache.backends.locmem import LocMemCache
from django.http import Http404
from django.shortcuts import get_object_or_404
from rest_framework.exceptions import PermissionDenied, ValidationError
from rest_framework.response import Response

from .models import Access, Event
from .views import CompetitionOfficial, PublicCompetition, digest, edition, require_perm

SIGNAL_TTL = 15
MAX_SDP_BYTES = 12_000
# Do NOT use the production database-backed default cache for SDP/ICE details.
_signals = LocMemCache('dic-hifz-remote-mic', {'TIMEOUT': SIGNAL_TTL, 'OPTIONS': {'MAX_ENTRIES': 32}})
_lock = RLock()


def passage_scope(event):
    state = event.state
    current = state.get('current')
    rounds = state.get('rounds', {}).get(current, [])
    if (event.kind != 'quran' or not state.get('question_scoring') or
            state.get('automatic_tracking_enabled') is not True or state.get('phase') != 'reciting' or state.get('paused') or not current or
            not rounds or (state.get('deadline') is not None and state['deadline'] <= time()) or rounds[-1].get('closed') or rounds[-1].get('tracking', {}).get('paused')):
        raise Http404('An open recitation passage is required.')
    return str(current), rounds[-1]['slot']


def description(data, expected):
    sdp = data.get('sdp')
    try:
        size = len(sdp.encode('utf-8')) if isinstance(sdp, str) else MAX_SDP_BYTES + 1
    except UnicodeEncodeError:
        size = MAX_SDP_BYTES + 1
    if size > MAX_SDP_BYTES:
        raise ValidationError('Invalid microphone connection description.')
    lines = sdp.splitlines()
    media = [line for line in lines if line.startswith('m=')]
    required = 'a=sendonly' if expected == 'offer' else 'a=recvonly'
    # No video, data channels, bidirectional audio, or plaintext RTP. This is
    # strictly a microphone-to-host link, not a general communications API.
    if (not lines or lines[0] != 'v=0' or len(media) != 1 or
            not media[0].startswith('m=audio ') or 'UDP/TLS/RTP/SAVPF' not in media[0] or
            required not in lines or any(line in ('a=sendrecv', 'a=inactive',
                'a=recvonly' if expected == 'offer' else 'a=sendonly') for line in lines) or
            not any(line.startswith('a=fingerprint:sha-256 ') for line in lines)):
        raise ValidationError('Only an encrypted, one-way audio microphone connection is supported.')
    return {'type': expected, 'sdp': sdp}


def context(event, access):
    entry, slot = passage_scope(event)
    revision = event.state['rounds'][entry][-1].get('revision')
    return (str(event.pk), entry, slot, revision, access.pk)


def get_record(key, scope):
    record = _signals.get(key)
    if not record or record['scope'] != scope or monotonic() - record['host_seen'] >= SIGNAL_TTL:
        return None
    return record


def projected(record, host):
    if not record:
        return {'session_id': None, 'status': 'idle'}
    status = 'answered' if record.get('answer') else 'connecting' if record.get('offer') else 'waiting'
    # No passage, reference, scoring state, names or bearer tokens in this API.
    return {'session_id': record['session_id'], 'status': status,
            ('offer' if host else 'answer'): record.get('offer' if host else 'answer')}


def signal(event, access, *, host_id=None, data=None):
    host = host_id is not None
    scope = context(event, access)
    key = str(event.pk)
    with _lock:
        record = get_record(key, scope)
        if data is None:
            if host and record:
                if record['host_id'] != host_id:
                    raise PermissionDenied('Another host controls this microphone.')
                record['host_seen'] = monotonic()
                _signals.set(key, record, SIGNAL_TTL)
            return projected(record, host)
        if not isinstance(data, dict) or set(data) - {'action', 'session_id', 'sdp'}:
            raise ValidationError('Invalid microphone command.')
        action = data.get('action')
        if host and action == 'open':
            # A new explicit host action invalidates any prior negotiation.
            record = {'scope': scope, 'session_id': uuid4().hex,
                      'host_id': host_id, 'host_seen': monotonic(), 'offer': None, 'answer': None}
            _signals.set(key, record, SIGNAL_TTL)
            return projected(record, True)
        # A late stop/offer/answer cannot change a replacement session or slot.
        if not record or data.get('session_id') != record['session_id']:
            raise Http404('The microphone session ended. Ask the host to reconnect it.')
        if host and record['host_id'] != host_id:
            raise PermissionDenied('Only the receiving host can change this microphone session.')
        if action == 'stop':
            _signals.delete(key)
            return projected(None, host)
        if action == 'offer' and not host:
            value = description(data, 'offer')
            if record['offer'] is not None and record['offer'] != value:
                raise ValidationError('Restart the microphone from the host device.')
            record['offer'] = value
        elif action == 'answer' and host:
            if not record['offer']:
                raise ValidationError('Wait for the participant microphone.')
            value = description(data, 'answer')
            if record['answer'] is not None and record['answer'] != value:
                raise ValidationError('Restart the microphone from the host device.')
            record['answer'] = value
            record['host_seen'] = monotonic()
        else:
            raise PermissionDenied('This role cannot perform that microphone action.')
        # A participant cannot prolong a dead host's session.
        _signals.set(key, record, SIGNAL_TTL)
        return projected(record, host)


class HostVoiceMicView(CompetitionOfficial):
    def finalize_response(self, request, response, *args, **kwargs):
        response = super().finalize_response(request, response, *args, **kwargs)
        response['Cache-Control'] = 'no-store'
        response['Referrer-Policy'] = 'no-referrer'
        return response

    def authorized(self, request, pk):
        require_perm(request.user, 'host_event')
        event = get_object_or_404(Event, pk=pk, edition=edition(request), kind='quran')
        if event.state.get('live_practice') and event.created_by_id != request.user.pk:
            raise Http404
        current, _ = passage_scope(event)
        access = get_object_or_404(Access, event=event, role='participant', label__in=[current, 'session'])
        return event, access

    def get(self, request, pk):
        event, access = self.authorized(request, pk)
        return Response(signal(event, access, host_id=request.user.pk))

    def post(self, request, pk):
        event, access = self.authorized(request, pk)
        return Response(signal(event, access, host_id=request.user.pk, data=request.data))


class ParticipantVoiceMicView(PublicCompetition):
    def authorized(self, request, pk):
        auth = request.headers.get('Authorization', '')
        if not auth.startswith('Bearer ') or len(auth) > 100:
            raise Http404
        access = get_object_or_404(Access.objects.select_related('event'), event_id=pk,
                                   role='participant', digest=digest(auth[7:]))
        event = access.event
        current, _ = passage_scope(event)
        if access.label not in (current, 'session'):
            raise Http404
        return event, access

    def get(self, request, pk):
        return Response(signal(*self.authorized(request, pk)))

    def post(self, request, pk):
        return Response(signal(*self.authorized(request, pk), data=request.data))
