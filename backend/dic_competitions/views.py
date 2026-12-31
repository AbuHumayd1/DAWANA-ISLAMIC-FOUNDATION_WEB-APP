"""Permissioned internet-only competition API. No mutations of camper records."""
import hashlib
from . import earned
from copy import deepcopy
import secrets
from datetime import timedelta
from uuid import UUID
from django.conf import settings
from django.core.cache import cache
from django.contrib.auth import get_user_model, logout
from django.db import transaction
from django.db.models import Count, Q
from django.http import Http404, HttpResponse
from django.shortcuts import get_object_or_404
from django.utils import timezone
from django.utils.dateparse import parse_datetime
from django.utils.crypto import salted_hmac
from rest_framework.authentication import BaseAuthentication, SessionAuthentication, get_authorization_header
from rest_framework.exceptions import AuthenticationFailed, NotFound, PermissionDenied, ValidationError
from rest_framework.permissions import AllowAny, IsAuthenticated
from rest_framework.response import Response
from rest_framework.renderers import JSONRenderer
from rest_framework.throttling import AnonRateThrottle
from rest_framework.views import APIView

from dic.participant_api import PortalView
from dic.feedback_services import portal_item
from dic.allocation import paid_participants
from dic.models import AcademicAssignment, AcademicClass, CampEdition, CampEnrollment, House, HouseAllocation
from dic.operations_api import OperationsBaseView, OperationsLoginView, _edition_from_request
from .camper_points import freeze_kahoot_points
from . import engine, live_selection, recitation
from .kahoot_bank import APTITUDE_REFERENCE, aptitude_question_filter
from .models import Access, Audit, Event, Question
from .rehearsal import make_open_play_state, make_live_hifz_practice


def sync_hint(request, name, default=None):
    # A stable polling URL allows browsers to reuse the CORS preflight
    # permission despite changing revisions. These values are cache hints,
    # never credentials. Keep query compatibility with existing clients.
    header = {'sync': 'X-Competition-Sync', 'tracking_base': 'X-Competition-Tracking-Base'}[name]
    return request.headers.get(header, request.query_params.get(name, default))


def sync_response(request, state):
    """Opt-in role-specific conditional polling; never bypass authentication or deadline handling.

    A revision is a digest of the actual authorized projection (not merely the
    event version: access/connection metadata can change independently).
    Always send current server time and event version, even if the visible
    projection has not changed. Private-only writes do not resend public state.
    No intermediary or browser caching of sensitive representations.
    """
    known = sync_hint(request, 'sync')
    if request.method != 'GET' or known is None:
        response = Response(state)
        response['Cache-Control'] = 'no-store'
        return response
    # Draft Quest/number-only participant omit a clock in legacy projections.
    server_time = state.get('server_time', timezone.now().timestamp())
    material = {key: value for key, value in state.items() if key not in ('server_time', 'version')}
    revision = hashlib.sha256(JSONRenderer().render(material)).hexdigest()
    base_revision = None
    received_base = sync_hint(request, 'tracking_base', '')
    if state.get('kind') == 'quran' and state.get('guided') and 'tracking' in state:
        # Reading position changes frequently during recitation. Digest the
        # rest of this SAME authorized projection separately, so unchanged
        # passages and private mark history need not be sent for every word.
        base = {key: value for key, value in material.items() if key != 'tracking'}
        base_revision = hashlib.sha256(JSONRenderer().render(base)).hexdigest()
    clock = {'server_time': server_time, **({'version': state['version']} if 'version' in state else {})}
    if known.isascii() and secrets.compare_digest(known, revision):
        response = Response({'sync_revision': revision, 'unchanged': True, **clock})
    elif base_revision and received_base.isascii() and secrets.compare_digest(received_base, base_revision):
        response = Response({'sync_revision': revision, 'tracking_base': base_revision, 'tracking_only': True,
                             'tracking': state['tracking'], **clock})
    else:
        response = Response({**state, **clock, 'sync_revision': revision,
                             **({'tracking_base': base_revision} if base_revision else {})})
    response['Cache-Control'] = 'no-store'
    return response



# Quest has very few projector connections, but each full event holds an entire
# tournament bank. On unchanged displays, verify the CURRENT bearer and event
# version with one narrow SQL join. The signed revision is only a cache hint,
# never a credential; it contains no question or private data. Expiry at the
# next automatic deadline forces the normal authoritative transition path.
QUEST_DISPLAY_REVISION_PREFIX = 'qd1.'
QUEST_DISPLAY_REVISION_LIFETIME = 20


def quest_display_signature(event_id, access_id, version, name, until):
    material = repr((str(event_id), access_id, version, name, until))
    return salted_hmac('dic.quest.display.revision.v1', material, algorithm='sha256').hexdigest()


def quest_display_revision(event, access, state):
    now = state['server_time']
    until = int(now + QUEST_DISPLAY_REVISION_LIFETIME)
    if event.state.get('instant') and not state.get('paused') and state['phase'] in ('question', 'steal'):
        if state.get('deadline') is not None:
            until = min(until, int(state['deadline']))
    signature = quest_display_signature(event.pk, access.pk, event.version, event.name, until)
    return f'{QUEST_DISPLAY_REVISION_PREFIX}{event.version}.{until}.{signature}'


def quest_display_heartbeat(request, pk, auth):
    token = sync_hint(request, 'sync', '')
    if not token.startswith(QUEST_DISPLAY_REVISION_PREFIX) or len(token) > 120:
        return None
    parts = token.split('.')
    if (len(parts) != 4 or not parts[1].isascii() or not parts[1].isdigit()
            or not parts[2].isascii() or not parts[2].isdigit()
            or len(parts[3]) != 64 or not parts[3].isascii()):
        return None
    version, until = int(parts[1]), int(parts[2])
    now = timezone.now().timestamp()
    if not now < until <= now + QUEST_DISPLAY_REVISION_LIFETIME:
        return None
    # This query deliberately never selects Event.state, even when the bank
    # has thousands of questions. Access revocation is observed on every read.
    row = Access.objects.filter(event_id=pk, digest=digest(auth[7:]), role='display',
                                event__kind='quest', event__version=version).values_list(
                                    'pk', 'event__name').first()
    if row is None or not secrets.compare_digest(parts[3], quest_display_signature(pk, row[0], version, row[1], until)):
        return None
    # Do not issue a heartbeat with a timestamp beyond an automatic deadline
    # even if the database round trip itself crossed the signed cutoff.
    now = timezone.now().timestamp()
    if now >= until:
        return None
    return Response({'sync_revision': token, 'unchanged': True, 'server_time': now, 'version': version})

# Guided Hifz projectors read one role-scoped projection per state revision.
# Fast unchanged polls avoid retrieving the event's full JSON (private judge
# histories and all future passages). The current bearer is checked in SQL
# every time. The lease bounds validity because automatic mode can expire
# without an event version increment.
HIFZ_DISPLAY_HEARTBEAT_LIFETIME = 20


def hifz_display_signature(event_id, access_id, version, name, revision, until):
    material = repr((str(event_id), access_id, version, name, revision, until))
    return salted_hmac('dic.hifz.display.heartbeat.v1', material, algorithm='sha256').hexdigest()


def hifz_display_revision(event, access, state, revision):
    now = timezone.now().timestamp()
    until = int(now + HIFZ_DISPLAY_HEARTBEAT_LIFETIME)
    if event.state.get('deadline'):
        until = min(until, int(event.state['deadline']))
    if state.get('tracking', {}).get('mode') == 'automatic':
        rounds = event.state['rounds'][event.state['current']]
        until = min(until, int(rounds[-1]['tracking']['lease_until']))
    if until <= now:
        return ''
    sig = hifz_display_signature(event.pk, access.pk, event.version, event.name, revision, until)
    return f'hd1.{event.version}.{until}.{sig}'


def hifz_display_heartbeat(request, pk, auth):
    token = request.headers.get('X-Competition-Heartbeat', '')
    revision = sync_hint(request, 'sync', '')
    if (not token.startswith('hd1.') or len(token) > 120 or len(revision) != 64
            or not revision.isascii()):
        return None
    parts = token.split('.')
    if (len(parts) != 4 or not parts[1].isascii() or not parts[1].isdigit()
            or not parts[2].isascii() or not parts[2].isdigit()
            or len(parts[3]) != 64 or not parts[3].isascii()):
        return None
    version, until = int(parts[1]), int(parts[2])
    now = timezone.now().timestamp()
    if not now < until <= now + HIFZ_DISPLAY_HEARTBEAT_LIFETIME:
        return None
    row = Access.objects.filter(event_id=pk, digest=digest(auth[7:]), role='display',
                                event__kind='quran', event__version=version).values_list(
                                    'pk', 'event__name').first()
    if row is None or not secrets.compare_digest(parts[3], hifz_display_signature(
            pk, row[0], version, row[1], revision, until)):
        return None
    now = timezone.now().timestamp()
    if now >= until:
        return None
    return Response({'sync_revision': revision, 'unchanged': True, 'server_time': now,
                     'version': version, 'display_heartbeat': token})


def enabled():
    if not getattr(settings, 'DIC_COMPETITIONS_ENABLED', False):
        raise NotFound('Competition Centre is not enabled.')


def perm(user, name):
    return user.has_perm('dic_competitions.' + name)


def require_perm(user, name):
    if not perm(user, name):
        raise PermissionDenied('Specific competition permission is required.')


def valid(condition, message):
    if not condition:
        raise ValidationError({"detail": message})


def string(value, limit, required=True):
    valid(isinstance(value, str) and len(value.strip()) <= limit and (not required or bool(value.strip())), 'Invalid text field.')
    return value.strip()


def number(value, low, high):
    valid(type(value) is int and low <= value <= high, f'Enter a whole number between {low} and {high}.')
    return value


def edition(request):
    e = _edition_from_request(request)
    if e is None:
        raise NotFound('No camp edition.')
    return e


def digest(token):
    return hashlib.sha256(token.encode()).hexdigest()


def judge_invite_digest(token):
    # Separate judge links from the digest namespace used by display, player
    # and participant routes, including when rolling back to an older release.
    return digest('judge-invitation:' + token)


def issue(event, role, **kwargs):
    token = secrets.token_urlsafe(32)
    access = Access.objects.create(event=event, role=role,
                                   digest=judge_invite_digest(token) if role == 'judge' else digest(token),
                                   **kwargs)
    return token, access


JUDGE_INVITE_LIFETIME = timedelta(hours=24)


def judge_join_digest(value):
    return digest('judge-join:' + value)


def judge_claim_digest(event, code):
    return digest('judge-claim:' + str(event.pk) + ':' + code.upper())


def active_judge_invites(event):
    return Access.objects.filter(event=event, role='judge',
                                 created_at__gt=timezone.now() - JUDGE_INVITE_LIFETIME)


def judge_invite_summary(access):
    return {'id': access.pk, 'expires_at': access.created_at + JUDGE_INVITE_LIFETIME,
            'recently_seen': bool(cache.get(f'dic-judge-seen:{access.pk}'))}


class NamedJudge:
    # A session-scoped principal, never a database user or a staff account.
    is_authenticated = True
    is_active = True
    is_staff = False

    def __init__(self, event, slot_id):
        self.event_id = event.pk
        self.pk = slot_id
        self.name = event.state['judge_slots'][str(slot_id)]

    def has_perm(self, permission):
        return permission == 'dic_competitions.judge_event'


def configured_judge_ids(state):
    ids = state.get('judge_ids', [])
    slots = state.get('judge_slots', {})
    eligible = {u.pk for u in get_user_model().objects.filter(pk__in=[v for v in ids if v > 0], is_active=True, is_staff=True)
                if perm(u, 'judge_event')}
    return [v for v in ids if v in eligible or (v < 0 and isinstance(slots.get(str(v)), str) and slots[str(v)].strip())]


def snapshot(question):
    return dict(explanation=question.reference.strip() if question.bank.startswith('live') else '', lesson_day=engine.lesson_day(question.reference), camp=question.reference.strip().lower().startswith("[camp] "), id=question.pk, prompt=question.prompt, options=question.options, correct=question.correct, subject=question.subject, difficulty=question.difficulty)


def questions(e, bank):
    approved = Question.objects.filter(edition=e, bank=bank, approved_by__isnull=False)
    return [snapshot(question) for question in approved.exclude(aptitude_question_filter())]


def kahoot_usage(edition, exclude_event=None):
    states = Event.objects.filter(edition=edition, kind='live').values_list('pk', 'state', 'created_at')
    return live_selection.usage(((pk, state, when.timestamp()) for pk, state, when in states.iterator()), exclude_event)


def kahoot_pool_stats(edition):
    rows = Question.objects.filter(edition=edition, approved_by__isnull=False).filter(
        Q(bank='live') | Q(bank__startswith='live:')
    ).exclude(aptitude_question_filter()).values_list('pk', 'bank', 'difficulty', 'subject')
    used, active, _ = kahoot_usage(edition)
    stats = {}
    for pk, key, difficulty, subject in rows:
        topic = live_selection.topic_key(subject)
        keys = [key] + ([key + '|'+ topic, key + '|mixed'] if topic else [])
        for group in keys:
            by_difficulty = stats.setdefault(group, {})
            for scope in {'', difficulty.strip().casefold()}:
                count = by_difficulty.setdefault(scope, {'approved': 0, 'available': 0, 'unused': 0})
                count['approved'] += 1
                if pk not in active:
                    count['available'] += 1
                    if pk not in used:
                        count['unused'] += 1
    return stats


def kahoot_availability(edition, ranked=False):
    key = 'unused' if ranked else 'available'
    return {bank: data[''][key] for bank, data in kahoot_pool_stats(edition).items() if data[''][key] and '|' not in bank}


def select_kahoot_bank(edition, key, count, difficulty, reuse, exclude_event=None, topic=""):
    pool = questions(edition, key)
    if difficulty:
        pool = [q for q in pool if q['difficulty'].strip().casefold() == difficulty]
    used, active, last = kahoot_usage(edition, exclude_event)
    if topic and topic != 'mixed':
        pool = [q for q in pool if live_selection.topic_key(q['subject']) == topic]
    selector = live_selection.balanced if topic == 'mixed' else live_selection.select
    deck = selector(pool, count, used, active, reuse, secrets.SystemRandom(), last)
    valid(len(deck) == count,
          f'The selected Kahoot pool has {len(deck)} approved questions available. This game needs {count}. '
          'Choose fewer questions or explicitly allow previously used questions.')
    return deck


def new_game_pin():
    for _ in range(20):
        candidate = str(secrets.randbelow(900000) + 100000)
        if not Event.objects.filter(pin=candidate).exists():
            return candidate
    raise ValidationError('Try again to generate a PIN.')


def reset_kahoot(event, actor, explicitly_reuse=False):
    state = event.state
    valid(not state.get('counts_toward_leaderboard') and 'camper_points' not in state,
          'Ranked games cannot be reset.')
    valid(not state.get('rehearsal'), 'Use a normal Kahoot session to play again.')
    if state.get('parent'):
        parent = get_object_or_404(Event.objects.select_for_update(), pk=state['parent'], edition=event.edition)
        valid(parent.state.get('paused') and parent.state['phase'] != 'finished',
              'The main competition has resumed. Start a new Kahoot.')
    bank_size = len(state['bank'])
    bank_key = 'live:' + state['class_label'] if state.get('mode') == 'classroom' else 'live'
    difficulty = state.get('difficulty_filter', '')
    reuse = explicitly_reuse or state.get('allow_question_reuse', not state.get('usage_aware', False))
    bank = select_kahoot_bank(event.edition, bank_key, bank_size, difficulty, reuse, event.pk, state.get("question_topic", ""))
    archive = live_selection.journal(state, event.created_at.timestamp())
    fresh = engine.live_state(bank, state['seconds'], state.get('accuracy_points', 500),
                              state.get('speed_points', 500))
    for key in ('mode', 'parent', 'class_id', 'class_label', 'format', 'question_topic', 'presentation'):
        if key in state:
            fresh[key] = state[key]
    fresh.update(counts_toward_leaderboard=False, generation=state.get('generation', 0) + 1,
                 difficulty_filter=difficulty, allow_question_reuse=reuse,
                 usage_aware=True, question_usage_archive=archive)
    if state['phase'] == 'finished' and state.get('camper_players'):
        Audit.objects.create(event=event, actor=actor, action='review_archive', details={
            k:state[k] for k in ('phase','players','bank','history','answers','camper_players')})
    event.pin = new_game_pin()
    event.save(update_fields=['pin'])
    # Projector access survives the reset. Players must join the new lobby.
    Access.objects.filter(event=event, role='player').delete()
    event.state = fresh
    persist(event, 'reset', actor, {'previous_phase': state['phase'], 'players': len(state['players'])})


def quest_counts(primary, ties):
    camp = sum(bool(q.get('camp')) for q in primary)
    return dict(primary=len(primary), general=len(primary)-camp, camp=camp, ties=len(ties))


def draft_config(state):
    # Present the effective board size before a host starts a legacy draft.
    config = state['config'].copy()
    config['questions'] = ((config['questions'] + 9) // 10) * 10
    return config


def valid_event_state(event, role, access=None):
    if event.kind == 'quest' and event.state['phase'] == 'draft':
        valid(role == 'host', 'Tournament is not available yet.')
        state = event.state
        primary, ties = quest_readiness(event.edition, state)
        result = dict(phase='draft', teams=state['teams'], config=draft_config(state),
                      readiness=dict(**quest_counts(primary, ties), matches=engine.match_count(state['config']), required=engine.match_count(state['config'])*draft_config(state)['questions']))
    else:
        result = engine.projection(event.state, event.kind, role, timezone.now().timestamp(), access)
    result.update(id=str(event.pk), kind=event.kind, name=event.name, version=event.version, role=role)
    if event.state.get('guided'):
        if role == 'participant':
            s = event.state
            pid = s['current']
            if not pid:
                return {key:result[key] for key in ('current','phase','paused','id','kind','version','role')}
            rounds = s['rounds'][pid]
            last = rounds[-1] if rounds else None
            result = {key: result[key] for key in ('current', 'phase', 'paused', 'id', 'kind', 'version', 'role')}
            if access and access.label == 'session':
                result.update(turn=s.get('turn'), deadline=s.get('deadline'), server_time=timezone.now().timestamp(),
                              remaining=s.get('remaining'))
            result.update(count=len(s['decks'][pid]), used=[r['slot'] for r in rounds],
                          slot=last['slot'] if last else None, closed=bool(last and last['closed']),
                          can_select=not last)
        else:
            result.update(recitation.project(event.state, role))
        if event.state.get('question_scoring'):
            result.update(recitation.live_projection(event.state, role))
        if role == 'display':
            # Audience reads the open passage, never marking details or future questions.
            if 'slot' in result and not result.get('closed'):
                result['question_number'] = result['slot'] + 1
                result['question_total'] = result.get('count')
            else:
                result.pop('passage', None)
                result.pop('tracking', None)
            for key in ('errors', 'cursor', 'count', 'used', 'ready_to_mark', 'question_scoring', 'slot'):
                result.pop(key, None)
        if role == 'display' and 'results' in result:
            result['results'] = [{k:v for k,v in row.items() if k!='id'} for row in result['results']]
    if event.state.get('earned') and role in ('host','judge'):
        result.update(earned=True, timing=earned.settings(event.state))
        if role == 'host':
            result['timers'] = event.state.get('timers', {})
            result['grading_mode'] = earned.grading_mode(event.state)
            result['can_configure_grading'] = earned.can_configure_grading(event.state)
            result['completed_turns'] = [p for p in event.state['rounds'] if recitation.ready_to_mark(event.state,p)]
    result['rehearsal'] = event.state.get('rehearsal', False)
    if role == 'host':
        result['projector_access_id'] = Access.objects.filter(
            event=event, role='display',
        ).values_list('pk', flat=True).first()
        result['open_play'] = event.state.get('open_play', False)
        result['live_practice'] = event.state.get('live_practice', False)
    if event.kind == 'quest':
        result['instant'] = event.state.get('instant', False)
        result['class_label'] = event.state.get('class_label')
    if event.kind == 'live':
        result.update(mode=event.state.get('mode', 'intermission'), class_label=event.state.get('class_label'))
        if role == 'host':
            result['seconds'] = event.state['seconds']
            result['parent'] = event.state.get('parent')
            result['counts_toward_leaderboard'] = event.state.get('counts_toward_leaderboard', False)
            result['generation'] = event.state.get('generation', 0)
    if event.kind == 'live' and role in ('host', 'display'):
        result['pin'] = event.pin
    return result


def persist(event, action, actor=None, details=None):
    if event.kind == 'live':
        freeze_kahoot_points(event.state, timezone.localdate())
    event.version += 1
    event.save(update_fields=['state', 'version'])
    if isinstance(actor, NamedJudge):
        details = {**(details or {}), 'judge_slot': actor.pk, 'judge_name': actor.name}
        actor = None
    Audit.objects.create(event=event, actor=actor, action=action, details=details or {})


def refresh_deadline(event):
    state = event.state
    timed = (state.get('earned') or (event.kind == 'live' and state.get('format') == 'sprint' and state['phase'] == 'question')
             or (event.kind == 'quest' and state.get('instant') and state['phase'] in ('question', 'steal')))
    deadline = state.get('deadline') if timed else None
    if deadline is None or state.get('paused') or timezone.now().timestamp() < deadline:
        return event
    with transaction.atomic():
        locked = Event.objects.select_for_update().get(pk=event.pk)
        if not locked.state.get('ended_early') and (
                earned.expire(locked.state, timezone.now().timestamp()) or
                engine.advance_arena(locked.state, locked.kind, timezone.now().timestamp())):
            persist(locked, 'deadline')
        return locked


def transition(fn, *args):
    try:
        return fn(*args)
    except engine.RuleError as exc:
        raise ValidationError({"detail":str(exc)}) from exc


def assigned_judge(event, user):
    if isinstance(user, NamedJudge):
        return (user.event_id == event.pk and user.pk in event.state.get('judge_ids', [])
                and str(user.pk) in event.state.get('judge_slots', {}))
    return perm(user, 'judge_event') and ('judge_ids' not in event.state or user.pk in event.state['judge_ids'])


def judge_ids(values, required):
    valid(isinstance(values, list) and all(type(v) is int for v in values)
          and required <= len(values) <= 30 and len(set(values)) == len(values), 'Select enough distinct authorised judges.')
    eligible = {u.pk for u in get_user_model().objects.filter(pk__in=values, is_active=True, is_staff=True) if perm(u, 'judge_event')}
    valid(eligible == set(values), 'Select active competition judges.')
    return values


def quest_houses(e):
    return list(House.objects.filter(edition=e, status=House.Status.ACTIVE,
                                     purpose=House.Purpose.PARTICIPANTS).order_by('gender', 'pk'))


def automatic_quest_teams(houses):
    valid(len(houses) == 8 and sum(h.gender == House.Gender.MALE for h in houses) == 4 and
          sum(h.gender == House.Gender.FEMALE for h in houses) == 4,
          'Quest needs four active boys’ houses and four active girls’ houses in this edition.')
    return [dict(id=h.pk, name=h.name, colour=h.badge_colour, representative=None) for h in houses]


def quest_teams(e, cls, reps):
    houses = quest_houses(e)
    valid(len(houses) == 8 and isinstance(reps, dict) and set(reps) <= {str(h.pk) for h in houses}, 'Select representatives from the eight official houses.')
    paid = set(str(pk) for pk in paid_participants(e).values_list('pk', flat=True))
    teams = []
    for h in houses:
        pid = reps.get(str(h.pk))
        if pid:
            pid = string(pid, 36)
            valid(pid in paid, 'Select eligible registered campers.')
            valid(AcademicAssignment.objects.filter(edition=e, academic_class=cls, participant_id=pid).exists()
                  and HouseAllocation.objects.filter(edition=e, house=h, participant_id=pid, status='allocated').exists(),
                  'Representative must belong to that house and class.')
        teams.append(dict(id=h.pk, name=h.name, colour=h.badge_colour, representative=pid or None))
    return teams


CANCELLED_QUEST = Q(kind='quest', state__ended_early=True) & Q(state__ended_early__isnull=False)


def require_open_quest(event):
    if event.kind == 'quest' and event.state.get('ended_early'):
        raise NotFound('This match or tournament has ended.')


def quest_usage(e, label, practice=False):
    usage = {}
    for state, created in Event.objects.filter(edition=e, kind='quest', state__class_label=label).values_list('state', 'created_at'):
        if bool(state.get('rehearsal') or state.get('open_play')) != practice:
            continue
        for key, (count, last) in engine.quest_exposures(state, created.timestamp()).items():
            total, latest = usage.get(key, (0, 0))
            usage[key] = [total + count, max(last, latest)]
    return usage


def refresh_unplayed_quest(event):
    """Called only before an explicit first selection, under the event lock."""
    state = event.state
    label = state.get('class_label')
    if (not label or state.get('rehearsal') and not state.get('open_play')
            or state['phase'] != 'board' or state.get('used') or state.get('history')
            or state.get('selected') is not None or any(state['scores']) or state.get('paused')):
        return
    primary, _ = (questions(event.edition, label), []) if state.get('open_play') else quest_readiness(event.edition, state, excluding=event.pk)
    engine.refresh_quest_general(state, primary, quest_usage(event.edition, label, practice=bool(state.get('open_play'))), secrets.SystemRandom())


def quest_readiness(e, state, excluding=None):
    used = set()
    for old in Event.objects.filter(edition=e, kind='quest', state__class_label=state['class_label']).filter(
            Q(state__rehearsal__isnull=True) | Q(state__rehearsal=False)).exclude(CANCELLED_QUEST).exclude(state__phase='finished').exclude(pk=excluding):
        used.update(q['id'] for q in old.state.get('bank', []) + old.state.get('ties', []) + old.state.get('board', []))
        for histories in old.state.get('match_history', []) + [old.state.get('history', [])]:
            used.update(r['question'] for r in histories)
    primary = [q for q in questions(e, state['class_label']) if q['id'] not in used]
    ties = [q for q in questions(e, 'tie:' + state['class_label']) if q['id'] not in used]
    return primary, ties


def start_quest(e, state):
    cls = get_object_or_404(AcademicClass, edition=e, active=True, pk=state['class_id'])
    teams = quest_teams(e, cls, {str(t['id']): t['representative'] for t in state['teams']})
    valid(all(t['representative'] for t in teams), 'Select all eight house representatives before starting.')
    primary, ties = quest_readiness(e, state)
    try:
        active = engine.quest_state(teams, primary, ties, **draft_config(state), usage=quest_usage(e, cls.name))
    except engine.RuleError as exc:
        raise ValidationError({'detail': str(exc)}) from exc
    active.update(class_id=cls.pk, class_label=cls.name, instant=state.get('instant', False))
    return active


AUTOMATIC_QUEST_QUESTIONS = 20


def class_quest_state(e, cls, open_play=False, previous=None, options=None):
    options = options or {}
    count = number(options.get('questions', AUTOMATIC_QUEST_QUESTIONS), 10, 30)
    valid(count in (10, 20, 30), 'Choose 10, 20 or 30 questions per match.')
    default_direct, default_steal = engine.quest_durations(cls.name, 30, 30)
    direct_seconds = number(options.get('direct_seconds', default_direct), 5, 3600)
    steal_seconds = number(options.get('steal_seconds', default_steal), 5, 3600)
    teams = automatic_quest_teams(quest_houses(e))
    if open_play:
        # Loaded drafts are usable for a private run while the official bank is being reviewed.
        primary, ties = questions(e, cls.name), questions(e, 'tie:' + cls.name)
        if sum(not q['camp'] for q in primary) < count*7//10 or sum(q['camp'] for q in primary) < count*3//10 or not ties:
            primary = [snapshot(q) for q in Question.objects.filter(edition=e, bank=cls.name).exclude(aptitude_question_filter())]
            ties = [snapshot(q) for q in Question.objects.filter(edition=e, bank='tie:' + cls.name).exclude(aptitude_question_filter())]
    else:
        primary, ties = quest_readiness(e, {'class_label': cls.name})
    try:
        state = engine.quest_state(teams, primary, ties, 10, 5, count,
                                   direct_seconds, steal_seconds, fixed_pairings=True, single_match=open_play,
                                   usage=quest_usage(e, cls.name, practice=open_play),
                                   previous=[q['id'] for q in previous.state.get('bank', [])] if previous else ())
    except engine.RuleError as exc:
        raise ValidationError({'detail': str(exc)}) from exc
    state.update(class_id=cls.pk, class_label=cls.name, instant=True, staged_selection=True)
    if 'direct_seconds' in options or 'steal_seconds' in options:
        state['custom_timing'] = True
    if open_play:
        state.update(open_play=True, rehearsal=True, single_match=True)
        if previous:
            state['quest_usage_archive'] = engine.quest_exposures(previous.state, previous.created_at.timestamp())
    return state


def quran_setup(e, d):
    cats = d.get('categories')
    criteria = d.get('criteria')
    entries = d.get('entries')
    valid(isinstance(cats, list) and 0 < len(cats) <= 20, 'Set recitation categories.')
    cats = [string(c, 120) for c in cats]
    valid(len(set(cats)) == len(cats), 'Categories must be distinct.')
    valid(isinstance(criteria, dict) and 0 < len(criteria) <= 12, 'Set judging criteria.')
    criteria = {string(k, 80): number(v, 1, 100) for k, v in criteria.items()}
    valid(sum(criteria.values()) == 100, 'Criteria must total 100.')
    valid(isinstance(entries, list) and 0 < len(entries) <= 300, 'Select individual campers.')
    paid = {str(p.pk): p.full_name for p in paid_participants(e)}
    roster = []
    for entry in entries:
        valid(isinstance(entry, dict), 'Invalid entry.')
        pid = entry.get('id')
        valid(isinstance(pid, str) and pid in paid and entry.get('category') in cats and not any(x['id'] == pid for x in roster), 'Choose distinct eligible campers and categories.')
        roster.append(dict(id=pid, name=paid[pid], category=entry['category'], prompt=string(entry.get('prompt'), 1000)))
    required_judges = number(d.get('judges', 2), 1, 10)
    portions = d.get('portions', {})
    valid(isinstance(portions, dict) and set(portions) <= set(cats), 'Invalid memorisation portions.')
    state = dict(phase='ready', categories=cats, criteria=criteria, entries=roster, marks={}, current=None,
                 judges=required_judges, deadline=None, portions={k: string(v, 300, False) for k,v in portions.items()})
    if 'judge_ids' in d:
        state['judge_ids'] = judge_ids(d['judge_ids'], required_judges)
    return state


class CompetitionOfficial(OperationsBaseView):
    def initial(self, request, *args, **kwargs):
        enabled()
        super().initial(request, *args, **kwargs)
        if not request.user.is_active or not request.user.is_staff:
            raise PermissionDenied('Active staff access required.')


class VoiceRehearsalView(CompetitionOfficial):
    def get(self, request):
        require_perm(request.user, 'host_event')
        # Deliberately independent of edition, Event, registration, Access,
        # score and Audit models. No POST route or event identifier is used.
        response = Response({'passage': transition(recitation.microphone_rehearsal_passage)})
        response['Cache-Control'] = 'no-store'
        return response


class RosterView(CompetitionOfficial):
    def get(self, request):
        require_perm(request.user, 'host_event')
        e = edition(request)
        houses = [dict(id=h.pk, name=h.name, badge_colour=h.badge_colour, gender=h.gender) for h in quest_houses(e)]
        classes = list(AcademicClass.objects.filter(edition=e, active=True).values('id', 'name'))
        paid = list(paid_participants(e).values('pk', 'full_name'))
        allocations = dict(HouseAllocation.objects.filter(edition=e, status='allocated').values_list('participant_id', 'house_id'))
        assigned = dict(AcademicAssignment.objects.filter(edition=e, academic_class__active=True).values_list('participant_id', 'academic_class_id'))
        numbers = dict(CampEnrollment.objects.filter(edition=e).values_list('participant_id', 'participant_number'))
        house_names = dict(House.objects.filter(edition=e).values_list('pk', 'name'))
        class_names = {c['id']: c['name'] for c in classes}
        campers = [dict(id=str(p['pk']), name=p['full_name'], academic_class=assigned.get(p['pk']),
                        house=allocations.get(p['pk']), participant_number=numbers.get(p['pk']),
                        house_name=house_names.get(allocations.get(p['pk'])),
                        class_name=class_names.get(assigned.get(p['pk']))) for p in paid]
        judges = [dict(id=u.pk, name=u.get_full_name() or u.get_username()) for u in get_user_model().objects.filter(is_active=True, is_staff=True) if perm(u, 'judge_event')]
        quests = {}
        for event in Event.objects.filter(edition=e, kind='quest').filter(Q(state__ended_early__isnull=True) | Q(state__ended_early=False)).filter(Q(state__rehearsal__isnull=True) | Q(state__rehearsal=False)):
            state = event.state
            if 'class_id' not in state:
                continue
            summary = dict(id=str(event.pk), phase=state['phase'], paused=state.get('paused',False), scheduled_at=event.scheduled_at)
            if state['phase'] == 'draft':
                summary.update(matches=engine.match_count(state['config']), questions=draft_config(state)['questions'],
                               saved=sum(bool(team['representative']) for team in state['teams']))
            quests[state['class_id']] = summary
        live_stats = kahoot_pool_stats(e)
        def totals(kind):
            return {key: data[''][kind] for key, data in live_stats.items() if data[''][kind] and '|' not in key}
        return Response(dict(edition=e.pk, kahoot_availability=totals('available'),
                             ranked_kahoot_availability=totals('unused'),
                             kahoot_approved_totals=totals('approved'),
                             kahoot_pool_stats=live_stats,
                             quest_questions=AUTOMATIC_QUEST_QUESTIONS, quests=quests, houses=houses, classes=classes, campers=campers, judges=judges, readiness={c['name']:quest_counts(*quest_readiness(e,{'class_label':c['name']})) for c in classes}))


class BankView(CompetitionOfficial):
    def get(self, request):
        if not (perm(request.user, 'manage_bank') or perm(request.user, 'approve_bank')):
            raise PermissionDenied('Question bank permission required.')
        e = edition(request)
        classes = list(AcademicClass.objects.filter(edition=e, active=True).values_list('name', flat=True))
        bank_questions = Question.objects.filter(edition=e).exclude(aptitude_question_filter())
        approved = list(bank_questions.filter(approved_by__isnull=False).values_list('bank', 'reference'))
        requirements = {}
        for name in classes:
            event = Event.objects.filter(edition=e, kind='quest', state__class_label=name).filter(Q(state__ended_early__isnull=True) | Q(state__ended_early=False)).filter(Q(state__rehearsal__isnull=True) | Q(state__rehearsal=False)).first()
            if event and event.state['phase'] != 'draft':
                requirements[name] = dict(allocated=True, primary=len(event.state['bank']), required=len(event.state['bank']), ties=len(event.state['ties']))
            else:
                primary, ties = quest_readiness(e, {'class_label': name})
                requirements[name] = dict(allocated=False, **quest_counts(primary, ties),
                    matches=engine.match_count(event.state['config']) if event else 7,
                    required=engine.match_count(event.state['config'])*draft_config(event.state)['questions'] if event else 7*AUTOMATIC_QUEST_QUESTIONS)
            refs = [ref for bank, ref in approved if bank == name]
            camp = sum(ref.strip().lower().startswith('[camp] ') for ref in refs)
            requirements[name].update(eligible=len(refs), eligible_general=len(refs)-camp,
                                      eligible_camp=camp, eligible_ties=sum(bank == 'tie:' + name for bank, _ in approved))
        return Response(dict(classes=classes, readiness=requirements, rows=list(bank_questions.order_by('-pk').values(
            'id', 'bank', 'prompt', 'options', 'correct', 'reference', 'subject', 'difficulty', 'approved_by_id')[:2000])))

    @transaction.atomic
    def post(self, request):
        e = edition(request)
        data = request.data
        valid(isinstance(data, dict), 'Send a JSON object.')
        if data.get('action') in ('approve', 'approve_bulk'):
            require_perm(request.user, 'approve_bank')
            ids = [data.get('id')] if data['action'] == 'approve' else data.get('ids')
            valid(isinstance(ids, list) and 0 < len(ids) <= 200 and all(type(i) is int for i in ids)
                  and len(set(ids)) == len(ids), 'Select 1–200 distinct questions.')
            if data['action'] == 'approve_bulk':
                valid(data.get('confirmed') is True, 'Confirm that all answers and references have been reviewed.')
            selected = list(Question.objects.select_for_update().filter(edition=e, pk__in=ids)
                            .exclude(aptitude_question_filter()))
            valid(len(selected) == len(ids), 'One or more questions cannot be approved.')
            for q in selected:
                if q.approved_by_id is None:
                    q.approved_by = request.user
                    q.save(update_fields=['approved_by'])
            return Response(dict(ids=ids, id=ids[0], approved=True))
        require_perm(request.user, 'manage_bank')
        if data.get('action') == 'preview_word':
            from .paper_import import parse_word
            return Response(dict(rows=parse_word(data.get('content'))),
                            headers={'Cache-Control': 'private, no-store'})
        CampEdition.objects.select_for_update().get(pk=e.pk)
        rows = data.get('rows', [])
        valid(isinstance(rows, list) and 0 < len(rows) <= 200, 'Import 1–200 questions per batch.')
        approve_now = data.get('action') == 'import_reviewed'
        if approve_now:
            require_perm(request.user, 'approve_bank')
            valid(data.get('confirmed') is True, 'Confirm each answer and reference.')
        ids = []
        for index, row in enumerate(rows, 1):
            try:
                valid(isinstance(row, dict), 'Invalid row.')
                bank = string(row.get('bank'), 120)
                if approve_now:
                    valid(not row.get('id') and (bank == 'live' or bank.startswith('live:')),
                          'Reviewed uploads must add new Kahoot questions.')
                if bank.startswith('live:'):
                    valid(AcademicClass.objects.filter(edition=e, active=True, name=bank[5:]).exists(), 'Choose an active class.')
                elif bank not in ('live', 'tie'):
                    valid(AcademicClass.objects.filter(edition=e, active=True, name=bank).exists() or
                          (bank.startswith('tie:') and AcademicClass.objects.filter(edition=e, active=True, name=bank[4:]).exists()), 'Choose an approved class bank.')
                options = row.get('options')
                valid(isinstance(options, list) and len(options) == 4, 'Exactly four choices are required.')
                options = [string(option, 600) for option in options]
                valid(len(set(o.casefold() for o in options)) == 4, 'Choices must be distinct.')
                values = dict(bank=bank, prompt=string(row.get('prompt'), 1000), options=options,
                              correct=number(row.get('correct'), 0, 3), reference=string(row.get('reference'), 300),
                              subject=string(row.get('subject', ''), 120, False),
                              difficulty=string(row.get('difficulty', ''), 20, False))
                ref = values['reference'].lower()
                if bank == 'live' or bank.startswith('live:'):
                    valid(ref != APTITUDE_REFERENCE.lower(), 'The general aptitude pack has been retired from DIC Kahoot.')
                valid(not ref.startswith('[camp]') or ref.startswith('[camp] '),
                      'Include a textbook reference after [camp].')
                duplicate = Question.objects.filter(edition=e, bank=bank, prompt__iexact=values['prompt'])
                if row.get('id'):
                    duplicate = duplicate.exclude(pk=row['id'])
                valid(not duplicate.exists(), 'This question already exists in the bank.')
                if row.get('id'):
                    editable = Question.objects.select_for_update().exclude(aptitude_question_filter())
                    q = get_object_or_404(editable, edition=e, pk=row['id'], approved_by__isnull=True)
                    for key, value in values.items():
                        setattr(q, key, value)
                    q.save()
                else:
                    q = Question.objects.create(edition=e, created_by=request.user,
                        approved_by=request.user if approve_now else None, **values)
                ids.append(q.pk)
            except ValidationError as exc:
                raise ValidationError({'detail': f'Row {index}: {exc.detail.get("detail", exc.detail) if isinstance(exc.detail, dict) else exc.detail}'}) from exc
        return Response(dict(ids=ids), status=201)


class EventsView(CompetitionOfficial):
    def get(self, request):
        if not (perm(request.user, 'host_event') or perm(request.user, 'judge_event')):
            raise PermissionDenied('Competition official permission required.')
        e = edition(request)
        records = Event.objects.filter(edition=e).exclude(CANCELLED_QUEST).filter(
            Q(state__live_practice__isnull=True) | Q(state__live_practice=False) | Q(created_by=request.user)).order_by('-created_at')
        if not perm(request.user, 'host_event'):
            records = [r for r in records.filter(kind='quran') if assigned_judge(r, request.user)]
        return Response(dict(events=[dict(id=str(r.pk), kind=r.kind, name=r.name, guided=r.state.get('guided',False), phase=r.state['phase'],
                              scheduled_at=r.scheduled_at, class_label=r.state.get('class_label'), paused=r.state.get('paused',False), ended_early=r.state.get('ended_early',False), rehearsal=r.state.get('rehearsal',False)) for r in records[:200]]))

    @transaction.atomic
    def post(self, request):
        require_perm(request.user, 'host_event')
        e = edition(request)
        # Serialize event creation against other competition creations for this edition.
        CampEdition.objects.select_for_update().get(pk=e.pk)
        d = request.data
        valid(isinstance(d, dict), 'Send a JSON object.')
        kind = d.get('kind')
        name = string(d.get('name'), 160)
        try:
            scheduled = parse_datetime(d['scheduled_at']) if isinstance(d.get('scheduled_at'), str) else None
        except ValueError as exc:
            raise ValidationError('Invalid scheduled date.') from exc
        if d.get('scheduled_at'):
            valid(scheduled is not None and timezone.is_aware(scheduled), 'Provide a timezone-aware scheduled date.')
            local_date = timezone.localtime(scheduled, timezone.get_fixed_timezone(60)).date()
            anytime = kind == 'live' and d.get('mode', 'intermission' if d.get('parent') else 'standalone') == 'standalone' and not d.get('counts_toward_leaderboard')
            valid(anytime or e.camp_start_date <= local_date <= e.camp_end_date, 'Schedule within the camp edition.')
        pin = None
        format_name = d.get('format')
        valid(format_name in (None, 'classic', 'sprint'), 'Choose Classic or Sprint.')
        if d.get('open_play') is True:
            valid(kind in ('quest', 'quran') and scheduled is None, 'Open play starts without a schedule.')
            live_practice = kind == 'quran' and d.get('live_practice') is True
            if kind == 'quran' and not live_practice:
                require_perm(request.user, 'judge_event')
            existing = Event.objects.filter(edition=e, kind=kind, created_by=request.user, state__open_play=True).exclude(state__phase='finished')
            if kind == 'quest':
                cls = get_object_or_404(AcademicClass, edition=e, active=True, pk=number(d['class_id'], 1, 2**63-1))
                existing = existing.filter(state__class_id=cls.pk).first()
                if existing is not None:
                    return Response(valid_event_state(existing, 'host'))
                state = class_quest_state(e, cls, open_play=True, options=d)
            else:
                existing = existing.filter(state__class_id__isnull=True)
                existing = (existing.filter(state__live_practice=True) if live_practice else
                            existing.filter(Q(state__live_practice__isnull=True) | Q(state__live_practice=False))).first()
                if existing is not None:
                    return Response(valid_event_state(existing, 'host'))
                state = make_live_hifz_practice() if live_practice else make_open_play_state(kind, request.user.pk)
                if live_practice and d.get('earned') is True:
                    state.update(earned=True, criteria=earned.LIMITS)
        elif d.get('rehearsal') is True:
            from .rehearsal import make_state
            valid(kind in ('live', 'quest', 'quran'), 'Choose a rehearsal.')
            if kind == 'quran':
                require_perm(request.user, 'judge_event')
            state = make_state(kind, request.user.pk, format_name or 'classic')
            if kind == 'quran':
                state['private_projection'] = True
        elif kind == 'quest':
            cls = get_object_or_404(AcademicClass, edition=e, active=True, pk=d.get('class_id'))
            existing = Event.objects.select_for_update().filter(edition=e, kind='quest',
                state__class_id=cls.pk).filter(Q(state__ended_early__isnull=True) | Q(state__ended_early=False)).filter(Q(state__rehearsal__isnull=True) | Q(state__rehearsal=False)).first()
            if d.get('automatic') is True:
                if existing is not None and existing.state['phase'] != 'draft':
                    return Response(valid_event_state(existing, 'host'))
                state = class_quest_state(e, cls, options=d)
                if existing is not None:
                    existing.state = state
                    persist(existing, 'start_tournament', request.user)
                    return Response(valid_event_state(existing, 'host'))
                event = Event.objects.create(edition=e, kind=kind, name=name, scheduled_at=scheduled,
                                             created_by=request.user, state=state)
                Audit.objects.create(event=event, actor=request.user, action='start_tournament')
                return Response(valid_event_state(event, 'host'), status=201)
            valid(existing is None, 'This class already has a tournament.')
            teams = quest_teams(e, cls, d.get('reps'))
            config = dict(direct=number(d.get('direct', 10), 1, 100), steal=number(d.get('steal', 5), 1, 100),
                questions=number(d.get('questions', 10), 10, 30), direct_seconds=number(d.get('direct_seconds', 30), 5, 120),
                steal_seconds=number(d.get('steal_seconds', 15), 5, 120))
            valid(type(d.get('preliminaries', False)) is bool, 'Choose whether to include preliminaries.')
            config['preliminaries'] = d.get('preliminaries', False)
            valid(config['questions'] % 10 == 0, 'Choose 10, 20 or 30 questions per match.')
            state = dict(phase='draft', teams=teams, config=config, class_id=cls.pk, class_label=cls.name, instant=d.get('instant') is True)
            if not d.get('draft', False):
                state = start_quest(e, state)
        elif kind == 'live':
            mode = d.get('mode', 'intermission' if d.get('parent') else 'standalone')
            valid(mode in ('standalone', 'classroom', 'intermission'), 'Choose a Kahoot session type.')
            valid(mode == 'intermission' or not d.get('parent'), 'Only intermissions link to a competition.')
            valid(mode == 'classroom' or not d.get('class_id'), 'Only classroom sessions target a class.')
            parent = cls = None
            if mode == 'intermission':
                valid(bool(d.get('parent')), 'Choose a paused competition.')
                parent = get_object_or_404(Event.objects.select_for_update(), edition=e, kind__in=['quest','quran'], pk=d['parent'])
                valid(not parent.state.get('rehearsal'), 'Use an official paused competition for an intermission.')
                valid(parent.state.get('paused') and parent.state['phase'] != 'finished', 'Pause the competition first.')
                valid(not Event.objects.filter(edition=e, kind='live', state__parent=str(parent.pk)).exclude(state__phase='finished').exists(), 'An intermission is already open.')
            if mode == 'classroom':
                cls = get_object_or_404(AcademicClass, edition=e, active=True, pk=number(d.get('class_id'),1,2**63-1))
            ranked = d.get('counts_toward_leaderboard', False)
            valid(type(ranked) is bool and (not ranked or format_name in ('classic','sprint')),
                  'Select Classic or Sprint for ranked play.')
            count = number(d.get('questions', 15), 1, 50)
            difficulty = string(d.get('difficulty', ''), 20, False).casefold()
            reuse = d.get('allow_question_reuse', False)
            valid(type(reuse) is bool, 'Choose whether previously used questions may be reused.')
            topic = d.get('question_topic', '')
            valid(topic in ('', 'mixed', *live_selection.TOPICS), 'Choose a recognised Kahoot game.')
            deck = select_kahoot_bank(e, 'live:' + cls.name if cls else 'live', count, difficulty, reuse or not ranked, topic=topic)
            state = engine.live_state(deck, number(d.get('seconds', 10 if format_name == 'sprint' else 20), 5, 3600),
                                      number(d.get('accuracy_points',500),1,1000), number(d.get('speed_points',500),0,1000))
            state.update(mode=mode, parent=str(parent.pk) if parent else None, difficulty_filter=difficulty,
                         allow_question_reuse=reuse or not ranked, usage_aware=True, question_topic=topic)
            if cls:
                state.update(class_id=cls.pk, class_label=cls.name)
            if format_name:
                state['format'] = format_name
            state['counts_toward_leaderboard'] = ranked
            presentation = d.get('presentation', 'standard')
            valid(presentation in ('standard', 'grand_finale'), 'Choose Standard or Grand Finale presentation.')
            state['presentation'] = presentation
        elif kind == 'quran' and d.get('guided') is True:
            valid(not Event.objects.filter(edition=e,kind='quran',state__guided=True)
                  .filter(Q(state__rehearsal__isnull=True) | Q(state__rehearsal=False)).exclude(state__phase='finished').exists(),
                  'Open the existing Qur’an competition.')
            live_hifz = d.get('live_hifz') is True
            panel = judge_ids(d.get('judge_ids', []), 0 if live_hifz else 1)
            valid(len(panel) <= 10,
                  'Choose up to ten judges for live Hifz.' if live_hifz else 'Choose up to ten judges.')
            state = recitation.setup(panel)
            if live_hifz:
                state['question_scoring'] = True
                if d.get('earned') is True:
                    state.update(earned=True, criteria=earned.LIMITS)
            state['private_projection'] = d.get('private_projection') is True
        elif kind == 'quran':
            state = quran_setup(e, d)
        else:
            raise ValidationError('Choose a competition.')
        if kind == 'live':
            pin = new_game_pin()
        event = Event.objects.create(edition=e, kind=kind, name=name, scheduled_at=scheduled, created_by=request.user,
                                     pin=pin, state=state)
        Audit.objects.create(event=event, actor=request.user, action='create')
        return Response(valid_event_state(event, 'host'), status=201)


class EventView(CompetitionOfficial):
    judge_only = False

    def finalize_response(self, request, response, *args, **kwargs):
        response = super().finalize_response(request, response, *args, **kwargs)
        response['Cache-Control'] = 'no-store'
        response['Referrer-Policy'] = 'no-referrer'
        return response

    def get_event(self, request, pk, lock=False):
        records = Event.objects.select_for_update() if lock else Event.objects.all()
        if self.judge_only:
            event = get_object_or_404(records, pk=pk, kind='quran')
            if request.user.pk not in event.state.get('judge_ids', []) or not assigned_judge(event, request.user):
                raise Http404
            # Score writes recheck under the event lock; revocation cannot race
            # with a write authenticated before the host revoked the invitation.
            if isinstance(request.auth, Access) and not active_judge_invites(event).filter(
                    pk=request.auth.pk, label=str(request.user.pk)).exists():
                raise Http404
            return event
        event = get_object_or_404(records, pk=pk, edition=edition(request))
        if event.state.get('live_practice') and event.created_by_id != request.user.pk:
            raise Http404
        require_open_quest(event)
        return event

    def get(self, request, pk):
        event = self.get_event(request, pk)
        role = 'host' if not self.judge_only and perm(request.user, 'host_event') else 'judge'
        if role == 'judge':
            require_perm(request.user, 'judge_event')
            if event.kind != 'quran' or not assigned_judge(event, request.user):
                raise PermissionDenied('You are not assigned to this Quran competition.')
        event = refresh_deadline(event)
        require_open_quest(event)
        result = valid_event_state(event, role)
        if role == 'host':
            result['corrections'] = list(event.audit_set.filter(action__in=['correct', 'correct_mark', 'repair_quest','return_sheet']).order_by('-created_at').values('action','actor_id','details','created_at')[:100])
        if event.kind == 'quran':
            result['current_id'] = event.state.get('current')
            result['can_judge'] = assigned_judge(event, request.user)
            result['is_lead'] = result['can_judge'] and request.user.pk == result.get('lead_id')
            if role == 'host':
                assigned_ids = [str(uid) for uid in event.state.get('judge_ids', [])]
                result['judge_slots'] = event.state.get('judge_slots', {})
                result['requires_finalization'] = bool(event.state.get('assessment_required'))
                result['results_finalized'] = bool(event.state.get('results_finalized'))
                result['shared_judge_access_id'] = Access.objects.filter(
                    event=event, role='judge_join', created_at__gt=timezone.now() - JUDGE_INVITE_LIFETIME,
                ).values_list('pk', flat=True).first()
                result['judge_access'] = {
                    access.label: judge_invite_summary(access)
                    for access in active_judge_invites(event).filter(label__in=assigned_ids)
                }
            if event.state.get('question_scoring') and result['can_judge']:
                result.update(recitation.live_projection(event.state, role, judge=request.user.pk))
                if event.state.get('earned') and event.state['phase'] == 'reciting':
                    result['work'] = earned.desk(event.state, str(request.user.pk))
            result['my_marks'] = {key: marks.get(str(request.user.pk)) for key, marks in event.state['marks'].items()}
        if role == 'judge':
            result['judge_name'] = request.user.name if isinstance(request.user, NamedJudge) else (request.user.get_full_name() or request.user.get_username())
            if isinstance(request.auth, Access):
                cache.set(f'dic-judge-seen:{request.auth.pk}', True, timeout=15)
            result['entries'] = [entry for entry in result['entries'] if entry['id'] == result['current_id']]
            result['my_marks'] = {key: value for key, value in result['my_marks'].items()
                                  if key == result['current_id']}
            for key in ('results', 'scored', 'registration', 'lead_id'):
                result.pop(key, None)
        return sync_response(request, result)

    @transaction.atomic
    def post(self, request, pk):
        d = request.data
        valid(isinstance(d, dict), 'Send a JSON object.')
        a = d.get('action')
        if a in ('reset', 'configure_game') and not self.judge_only:
            CampEdition.objects.select_for_update().get(pk=edition(request).pk)
        event = self.get_event(request, pk, lock=True)
        if self.judge_only and a not in (*recitation.LEAD_ACTIONS, *recitation.LIVE_JUDGE_ACTIONS, 'judge', 'track_position',
                                      'grade_sheet','confirm_sheet','prompt_given','undo_prompt','end_reading'):
            raise PermissionDenied('This desk accepts judging actions only.')
        s = event.state
        now = timezone.now().timestamp()
        if event.kind == 'quran' and s.get('paused'):
            valid(a in ('issue', 'close_projector', 'close_judge_invite', 'resume', 'reset_open_play', 'end_early',
                        'configure_auto_tracking'), 'Resume the competition first.')
        if a == 'configure_grading':
            require_perm(request.user, 'host_event')
            valid(not self.judge_only and event.kind == 'quran' and s.get('earned'),
                  'Grading mode is available for earned Hifz only.')
            if transition(earned.configure_grading, s, d.get('mode')):
                persist(event, a, request.user, {'mode': d['mode']})
            return self.get(request, pk)
        if s.get('earned'):
            if earned.expire(s, now):
                persist(event, 'deadline')
            if a in ('grade_sheet', 'confirm_sheet'):
                if not assigned_judge(event, request.user):
                    raise PermissionDenied('Assigned judges only.')
                transition(earned.grade, s, str(request.user.pk), d)
                persist(event, a, request.user, {k:d[k] for k in ('entry','revision','field','value') if k in d})
                return self.get(request, pk)
            if a in ('prompt_given','undo_prompt','end_reading','restart_passage','reopen_passage'):
                if self.judge_only or not perm(request.user, 'host_event'):
                    if (a in ('restart_passage','reopen_passage') or not assigned_judge(event, request.user)
                            or request.user.pk != next(iter(s['judge_ids']),None)):
                        raise PermissionDenied('Host or lead required.')
                # A concurrent private grade or position update does not change
                # the lead's intervention sequence or invalidate a pending tap.
                same_controls = (a in ('prompt_given','undo_prompt','end_reading') and s.get('current')
                                 and s['rounds'][s['current']] and
                                 d.get('control_version') == s['rounds'][s['current']][-1].get('control_version',0))
                valid(d.get('version') == event.version or same_controls, 'Refresh the current passage.')
                prior = deepcopy(s['rounds'][s['current']][-1]) if s.get('current') and s['rounds'][s['current']] else None
                transition(earned.control, s, d, now)
                persist(event, a, request.user, dict(entry=s['current'], before=prior if a=='restart_passage' else None))
                return self.get(request, pk)
            valid(a not in (*recitation.LIVE_JUDGE_ACTIONS, 'complete_question','configure_deductions','correct_mark'),
                  'Use the earned scoring desk.')
        if a == 'configure_auto_tracking':
            require_perm(request.user, 'host_event')
            valid(event.kind == 'quran', 'Automatic tracking is available for Hifz only.')
            if transition(recitation.configure_automatic_tracking, s, d.get('enabled')):
                persist(event, a, request.user, {'enabled': d['enabled']})
            return self.get(request, pk)
        if a == 'track_position':
            valid(event.kind == 'quran' and s.get('guided'), 'Tracking is available for guided recitation only.')
            host = not self.judge_only and perm(request.user, 'host_event')
            lead = assigned_judge(event, request.user) and bool(s.get('judge_ids')) and request.user.pk == s['judge_ids'][0]
            if not (host or lead):
                raise PermissionDenied('Only the host or lead judge can move the shared reading position.')
            if d.get('mode') in ('start_auto', 'auto_move', 'auto_relocalize', 'stop_auto') and not host:
                raise PermissionDenied('Only the host can operate voice tracking.')
            if transition(recitation.apply_tracking, s, d, request.user.pk):
                persist(event, a, request.user, {k: d[k] for k in ('entry', 'slot', 'mode', 'position', 'relocalized_from') if k in d})
            if d.get('mode') in ('auto_move', 'auto_relocalize'):
                current = s['rounds'][s['current']][-1]
                response = Response(dict(id=str(event.pk), entry=s['current'], slot=current['slot'],
                                         version=event.version, tracking_only=True,
                                         tracking=recitation.tracking_state(current)))
                response['Cache-Control'] = 'no-store'
                return response
            return self.get(request, pk)
        if event.kind == 'quran' and s.get('question_scoring'):
            if a == 'finish_passage':
                require_perm(request.user, 'host_event')
                current = s.get('rounds', {}).get(s.get('current'), [])
                valid(current and d.get('entry') == s.get('current') and d.get('slot') == current[-1]['slot'],
                      'The question changed.')
                if not current[-1]['closed']:
                    if s.get('earned'):
                        current[-1]['control_version'] = current[-1].get('control_version',0)+1
                        valid(d.get('revision') == current[-1]['revision'], 'Question changed.')
                        s['deadline'] = None
                    current[-1].update(closed=True, close_reason='manual')
                    recitation.revoke_automatic_tracking(s)
                    persist(event, a, request.user, {'entry': s['current'], 'slot': current[-1]['slot']})
                return self.get(request, pk)
            if a == 'finish_contestant_early':
                require_perm(request.user, 'host_event')
                if transition(recitation.finish_contestant_early, s, d.get('entry')):
                    recitation.revoke_automatic_tracking(s)
                    persist(event, a, request.user, {
                        'entry': s['current'],
                        'answered': s['early_finished'][s['current']],
                        'allocated': len(s['decks'][s['current']]),
                    })
                return self.get(request, pk)
            if a == 'select_question':
                valid(s.get('current'), 'Call a contestant first.')
                require_perm(request.user, 'host_event')
                if transition(recitation.choose_question, s, d.get('entry'), d.get('slot')):
                    persist(event, a, request.user, {'entry': d['entry'], 'slot': d['slot']})
                return self.get(request, pk)
            if a in (*recitation.LIVE_JUDGE_ACTIONS, 'complete_question'):
                require_perm(request.user, 'judge_event')
                current_rounds = s.get('rounds', {}).get(s.get('current'), [])
                lead_only = (a in ('official_intervention', 'official_undo') or
                             (a == 'complete_question' and current_rounds and current_rounds[-1].get('private_scoring')))
                if lead_only and request.user.pk != next(iter(s.get('judge_ids', [])), None):
                    raise PermissionDenied('Only the lead judge may control official interventions or finish the passage.')
                if not assigned_judge(event, request.user):
                    raise PermissionDenied('You are not assigned to this competition.')
                if transition(recitation.apply_live_judge, s, a, d, request.user.pk):
                    active = s.get('rounds', {}).get(s.get('current'), [])
                    if active and active[-1]['closed']:
                        recitation.revoke_automatic_tracking(s)
                    persist(event, a, request.user, {k: d[k] for k in (
                        'entry', 'slot', 'action_id', 'kind', 'cursor', 'occurrence', 'voice') if k in d})
                return self.get(request, pk)
            valid(a not in (*recitation.LEAD_ACTIONS, 'judge', 'pick'),
                  'Use the question-level judging and participant workspaces.')
        if s.get('guided') and a in recitation.LEAD_ACTIONS:
            if not assigned_judge(event, request.user):
                raise PermissionDenied('You are not assigned to this competition.')
            valid(d.get('version') == event.version, 'The question changed. Check the current passage.')
            transition(recitation.apply, s, a, d)
            current = s['rounds'][s['current']][-1]
            if current['closed']:
                recitation.revoke_automatic_tracking(s)
            persist(event, a, request.user, {'entry':s['current'], 'slot':current['slot'],
                                           'cursor':current['cursor'], 'actions':current['actions']})
            return self.get(request, pk)
        if a == 'judge':
            require_perm(request.user, 'judge_event')
            if not assigned_judge(event, request.user):
                raise PermissionDenied('You are not assigned to this Quran competition.')
            valid(event.kind == 'quran' and s['phase'] == 'reciting' and s.get('current') and d.get('entry') == s['current'], 'No active recitation for this contestant.')
            if s.get('guided'):
                valid(recitation.ready_to_mark(s, s['current']), 'Complete all questions first.')
            values = d.get('marks')
            valid(isinstance(values, dict) and set(values) == set(s['criteria']), 'Mark every criterion.')
            values = {k: number(v, 0, s['criteria'][k]) for k, v in values.items()}
            marks = s['marks'].setdefault(s['current'], {})
            uid = str(request.user.pk)
            if uid in marks:
                valid(marks[uid] == values, 'Mark already saved; corrections require authorization.')
            else:
                valid(len(marks) < s['judges'], 'Required judge submissions are complete.')
                marks[uid] = values
                persist(event, a, request.user, {'entry': s['current'], 'marks': values})
            return Response(dict(saved=True, version=event.version))
        require_perm(request.user, 'host_event')
        if a == 'issue_shared_judges':
            valid(event.kind == 'quran' and s.get('question_scoring') and s['phase'] != 'finished',
                  'This judging session is unavailable.')
            ids = configured_judge_ids(s)
            valid(1 <= len(ids) <= 10 and set(ids) == set(s['judge_ids']), 'Assign one to ten eligible judges first.')
            Access.objects.filter(event=event, role__in=['judge_join','judge_claim']).delete()
            token = secrets.token_urlsafe(32)
            shared = Access.objects.create(event=event, role='judge_join', digest=judge_join_digest(token))
            codes = {}
            for uid in ids:
                code = secrets.token_hex(6).upper()
                Access.objects.create(event=event, role='judge_claim', label=str(uid), digest=judge_claim_digest(event, code))
                codes[str(uid)] = code
            persist(event, a, request.user, {'judges': ids})
            return Response(dict(token=token, access_id=shared.pk, codes=codes, version=event.version))
        if a == 'save_judge_panel':
            valid(event.kind == 'quran' and s.get('question_scoring') and s['phase'] == 'ready' and
                  not s['marks'] and not any(s['rounds'].values()), 'Configure the panel before recitations begin.')
            rows = d.get('judges')
            valid(isinstance(rows, list) and 1 <= len(rows) <= 10 and all(isinstance(row, dict) for row in rows),
                  'Configure one to ten judges.')
            lead = number(d.get('lead_index', 0), 0, len(rows)-1)
            slots = s.setdefault('judge_slots', {})
            ids = []
            names = set()
            for row in rows:
                name = string(row.get('name'), 80)
                valid(name.casefold() not in names, 'Choose distinct judge names.')
                names.add(name.casefold())
                uid = row.get('id')
                if uid is None:
                    # A retry after a lost response must not create duplicate
                    # named identities or rotate a usable invitation.
                    existing = next((int(k) for k, old in slots.items()
                                     if old.casefold() == name.casefold() and int(k) in s['judge_ids']), None)
                    if existing is None:
                        uid = min([0, s.get('last_judge_slot', 0), *[int(k) for k in slots]]) - 1
                        s['last_judge_slot'] = uid
                        slots[str(uid)] = name
                    else:
                        uid = existing
                else:
                    valid(type(uid) is int and uid in configured_judge_ids(s), 'Choose an existing assigned judge.')
                    if uid < 0:
                        slots[str(uid)] = name
                valid(uid not in ids, 'Choose distinct judges.')
                ids.append(uid)
            valid(set(s['judge_ids']) <= set(ids), 'Keep assigned judges; remove any unneeded named slot explicitly first.')
            ids.insert(0, ids.pop(lead))
            s.update(judge_ids=ids, judges=len(ids))
            invites = {}
            for uid in ids:
                label = str(uid)
                if not active_judge_invites(event).filter(label=label).exists():
                    Access.objects.filter(event=event, role='judge', label=label).delete()
                    token, access = issue(event, 'judge', label=label)
                    invites[label] = dict(token=token, judge_access_id=access.pk,
                                          expires_at=judge_invite_summary(access)['expires_at'])
            persist(event, a, request.user, {'judges': ids, 'lead_id': ids[0],
                                            'new_invites': list(invites)})
            response = self.get(request, pk)
            response.data['judge_invites'] = invites
            return response
        if a == 'close_projector':
            displays = Access.objects.filter(event=event, role='display')
            count, _ = displays.filter(pk=number(d.get('access_id'), 1, 2**63-1)).delete()
            if count:
                Audit.objects.create(event=event, actor=request.user, action='close_projector')
            return Response(dict(projector_access_id=displays.values_list('pk', flat=True).first()))
        if a == 'close_judge_invite':
            valid(event.kind == 'quran', 'Judge invites are for Qur’an competitions only.')
            judge_id = number(d.get('judge_id'), -2**31, 2**63-1)
            access_id = number(d.get('access_id'), 1, 2**63-1)
            removed, _ = Access.objects.filter(event=event, role='judge', label=str(judge_id),
                                                pk=access_id).delete()
            if removed:
                persist(event, a, request.user, {'judge': judge_id})
            # A stale revocation request must not revoke a replacement.
            current = active_judge_invites(event).filter(label=str(judge_id)).first()
            return Response(dict(judge_access=judge_invite_summary(current) if current else None,
                                 version=event.version))
        if a == 'issue':
            role = d.get('role')
            if role == 'judge':
                valid(event.kind == 'quran' and not s.get('ended_early') and s['phase'] != 'finished',
                      'This Qur’an judging session is not open.')
                judge_id = number(d.get('judge_id'), -2**31, 2**63-1)
                valid(judge_id in configured_judge_ids(s),
                      'Select an assigned judge.')
                label = str(judge_id)
                valid(not active_judge_invites(event).filter(label=label).exists(),
                      'This judge already has an active invitation. Revoke it to create another.')
                Access.objects.filter(event=event, role='judge', label=label).delete()
                token, access = issue(event, role, label=label)
                persist(event, 'issue_judge_invite', request.user, {'judge': judge_id})
                response = Response(dict(token=token, judge_access_id=access.pk,
                                         expires_at=judge_invite_summary(access)['expires_at'], version=event.version))
                response['Cache-Control'] = 'no-store'
                return response
            valid(s['phase'] != 'draft', 'Start the tournament before issuing links.')
            if role == 'seat':
                valid(event.kind == 'quest' and s['phase'] != 'finished', 'No active match.')
                seat = number(d.get('seat'), 0, 1)
                valid(d.get('match', s['match']) == s['match'], 'The fixture changed. Refresh and issue a new link.')
                Access.objects.filter(event=event, role='seat', match=s['match'], seat=seat).delete()
                token, _ = issue(event, role, seat=seat, match=s['match'])
            elif role == 'participant':
                valid(event.kind == 'quran' and s.get('question_scoring') and s['phase']!='finished' and (s.get('current') or d.get('session') is True),
                      'Call a contestant before opening the participant screen.')
                contestant = 'session' if d.get('session') is True else s['current']
                if contestant == 'session' and s.get('current') and not s.get('turn'):
                    s['turn'] = secrets.token_hex(12)
                    persist(event, 'start_turn', request.user)
                Access.objects.filter(event=event, role=role).delete()
                token, _ = issue(event, role, label=contestant)
            elif role == 'display':
                valid(not s.get('ended_early'), 'This competition has ended.')
                valid(not Access.objects.filter(event=event, role=role).exists(),
                      'A projector link is already active. Close it before creating another.')
                token, display_access = issue(event, role)
            else:
                raise ValidationError('Invalid access role.')
            Audit.objects.create(event=event, actor=request.user, action='issue_access', details={'role': role})
            response = dict(token=token)
            if role == 'display':
                response['projector_access_id'] = display_access.pk
            return Response(response)
        # Joining and answering increment the durable version without changing
        # the active audience question. Phase/index is a safe host command
        # precondition for Live, avoiding contention with concurrent joins.
        live_precondition = (event.kind == 'live' and a in ('start', 'resolve', 'leaderboard', 'pause', 'resume')
                             and d.get('generation', 0) == s.get('generation', 0)
                             and d.get('phase') == s['phase'] and d.get('index') == s['index'])
        valid(d.get('version') == event.version or live_precondition, 'State changed. Refresh before repeating this action.')
        if a == 'configure_timing' and event.kind in ('quest','live'):
            urgent = number(d.get('urgent', s.get('urgent',5)),0,3600)
            s.update(urgent=urgent, warning=number(d.get('warning',s.get('warning',10)),urgent,3600))
        if a == 'return_sheet':
            require_perm(request.user, 'correct_event')
            pid = string(d.get('entry'), 80)
            judge = string(d.get('judge'), 30)
            valid(s.get('earned') and s['phase']=='reciting' and judge in s['marks'].get(pid, {}),
                  'Select a submitted assessment before publication.')
            reason = string(d.get('reason'),500)
            prior = s['marks'][pid].pop(judge)
            for row in s['rounds'][pid]:
                row['sheets'][judge]['version'] += 1
            s['results_finalized'] = False
            persist(event, a, request.user, dict(entry=pid,judge=judge,reason=reason,before=prior))
            return self.get(request, pk)
        if a == 'restart_hifz':
            require_perm(request.user, 'correct_event')
            valid(event.kind=='quran' and s.get('question_scoring') and s['phase']!='finished'
                  and not s.get('paused') and d.get('confirmed') is True and not s.get('camper_points')
                  and not s.get('house_points'), 'Only uncredited, unpublished sessions may restart.')
            archive = deepcopy(s)
            for key in ('early_finished','assessment_required','selected_slot','remaining','turn'):
                s.pop(key, None)
            s.update(phase='ready', current=None, deadline=None, rounds={k:[] for k in s['decks']},
                     marks={}, absent=[], earned=True, criteria=earned.LIMITS, results_finalized=False)
            persist(event, a, request.user, dict(archive=archive,reason=string(d.get('reason'),500)))
            return self.get(request, pk)
        if a == 'set_recitation_time':
            valid(s.get('earned'), 'Use earned scoring first.')
            transition(earned.configure, s, d)
            persist(event, a, request.user, s['timers'])
            return self.get(request, pk)
        if a == 'configure_game':
            if event.kind == 'quest':
                if s.get('open_play') and event.created_by_id != request.user.pk:
                    raise PermissionDenied('Only the host who opened this match can configure it.')
                valid('class_label' in s, 'Choose a class match first.')
                if s.get('open_play'):
                    primary = questions(event.edition, s['class_label'])
                    if not primary:
                        primary = s['bank']
                elif s.get('rehearsal'):
                    primary = s['bank']
                else:
                    primary, _ = quest_readiness(event.edition, s, excluding=event.pk)
                transition(engine.configure_quest_fixture, s, d.get('questions'), d.get('direct_seconds'),
                           d.get('steal_seconds'), primary,
                           quest_usage(event.edition, s['class_label'], practice=bool(s.get('rehearsal'))))
                details = {key: s[key] for key in ('match', 'round_size', 'direct_seconds', 'steal_seconds')}
            elif event.kind == 'live':
                valid(s['phase'] == 'lobby' and s['index'] == -1, 'Configure the game before its first question.')
                count = number(d.get('questions'), 1, 50)
                seconds = number(d.get('seconds'), 5, 3600)
                if count != len(s['bank']):
                    if s.get('rehearsal'):
                        from .rehearsal import sample_bank
                        bank = sample_bank(count)
                    else:
                        key = 'live:' + s['class_label'] if s.get('mode') == 'classroom' else 'live'
                        bank = select_kahoot_bank(event.edition, key, count, s.get('difficulty_filter', ''),
                                                  s.get('allow_question_reuse', not s.get('counts_toward_leaderboard')), event.pk)
                    s['bank'] = bank
                    s.pop('schedule', None)
                s['seconds'] = seconds
                details = dict(questions=count, seconds=seconds)
            else:
                raise ValidationError('Choose Quest or DIC Live.')
            persist(event, a, request.user, details)
            return Response(valid_event_state(event, 'host'))
        if a == 'adjust_time':
            details = transition(engine.adjust_time, s, d, now)
            persist(event, a, request.user, details)
            return self.get(request, pk)
        if a == 'repair_quest':
            valid(s.get('phase') in ('steal','steal_answer','board','reveal'), 'Correct within an active fixture.')
            require_perm(request.user, 'correct_event')
            valid(event.kind == 'quest', 'Choose a Quest match.')
            reason = string(d.get('reason'), 500)
            before = deepcopy(s['history'])
            transition(engine.repair_quest, s, d, now)
            persist(event, a, request.user, dict(reason=reason, before=before, after=s['history'],
                                                 mode=d['mode'], match=s['match']))
            return self.get(request, pk)
        if a == 'end_early':
            valid(event.kind in ('quest', 'quran') and s['phase'] not in ('finished', 'draft'), 'No active competition.')
            if s.get('open_play') and event.created_by_id != request.user.pk:
                raise PermissionDenied('Only the host who opened this game can end it.')
            valid(not Event.objects.filter(edition=event.edition, kind='live', state__parent=str(event.pk))
                  .exclude(state__phase='finished').exists(), 'End the Kahoot break first.')
            s.update(phase='finished', paused=False, deadline=None, ended_early=True)
            if event.kind == 'quest':
                exposure = engine.quest_exposures(s, event.created_at.timestamp())
                # Keep the event identity and closure audit, with no playable match state.
                event.state = {key: s[key] for key in (
                    'phase', 'ended_early', 'class_id', 'class_label', 'rehearsal', 'open_play',
                ) if key in s}
                event.state['quest_usage_archive'] = exposure
                Access.objects.filter(event=event).delete()
                persist(event, a, request.user)
                return Response(dict(ended_early=True))
            s.update(registration=False, current=None)
            Access.objects.filter(event=event, role='display').delete()
            Access.objects.filter(event=event, role='judge').delete()
            if s.get('live_practice'):
                Access.objects.filter(event=event).delete()
            persist(event, a, request.user)
            return self.get(request, pk)
        if a == 'reset_open_play':
            valid(event.kind in ('quest', 'quran') and s.get('open_play'), 'Only open play can be restarted.')
            if event.created_by_id != request.user.pk:
                raise PermissionDenied('Only the host who opened this game can restart it.')
            if event.kind == 'quran' and not s.get('live_practice'):
                require_perm(request.user, 'judge_event')
            if event.kind == 'quest':
                valid(s.get('class_id'), 'Open Quest from its class page to use the camp questions.')
                cls = get_object_or_404(AcademicClass, pk=s['class_id'], edition=event.edition, active=True)
                event.state = class_quest_state(event.edition, cls, open_play=True, previous=event,
                    options=dict(questions=s['round_size'], direct_seconds=s['direct_seconds'], steal_seconds=s['steal_seconds']))
            else:
                event.state = make_live_hifz_practice() if s.get('live_practice') else make_open_play_state(event.kind, request.user.pk)
            if s.get('live_practice'):
                if s.get('earned'):
                    event.state.update(earned=True,criteria=earned.LIMITS)
                Access.objects.filter(event=event, role__in=['participant', 'judge_join', 'judge_claim']).delete()
            Access.objects.filter(event=event, role='seat').delete()
            Access.objects.filter(event=event, role='judge').delete()
            persist(event, a, request.user)
            return self.get(request, pk)
        if event.kind == 'quest':
            if s['phase'] == 'draft':
                cls = get_object_or_404(AcademicClass, edition=event.edition, active=True, pk=s['class_id'])
                if a == 'save_reps':
                    s['teams'] = quest_teams(event.edition, cls, d.get('reps'))
                elif a == 'start_tournament':
                    event.state = start_quest(event.edition, s)
                else:
                    raise ValidationError('Complete tournament setup before starting.')
                persist(event, a, request.user)
                return Response(valid_event_state(event, 'host'))
            if a == 'resume':
                valid(not Event.objects.filter(edition=event.edition, kind='live', state__parent=str(event.pk)).exclude(state__phase='finished').exists(),
                      'Finish the audience game before resuming.')
            if a == 'add_ties':
                cls = event.state['class_id']
                name = AcademicClass.objects.get(pk=cls, edition=event.edition).name
                used = {q['id'] for q in s['ties'] + s['board']}
                used.update(r['question'] for h in s['match_history'] + [s['history']] for r in h)
                fresh = [q for q in questions(event.edition, 'tie:' + name) if q['id'] not in used]
                valid(bool(fresh), 'No new approved reserve questions.')
                fresh = engine.quest_rotation_deck(fresh, quest_usage(event.edition, name, practice=bool(s.get('open_play'))), secrets.SystemRandom())
                s['ties'].extend(fresh)
                persist(event, a, request.user)
                return Response(valid_event_state(event, 'host'))
            if a == 'correct':
                require_perm(request.user, 'correct_event')
                valid(s['phase'] in ('board', 'reveal', 'between') and not s.get('paused') and s['phase'] != 'between', 'Correct scores before match completion.')
                reason = string(d.get('reason'), 500)
                before = list(s['scores'])
                seat = number(d.get('seat'), 0, 1)
                s['scores'][seat] = number(d.get('score'), 0, 10000)
                persist(event, a, request.user, {'reason': reason, 'before': before, 'after': s['scores']})
                return Response(valid_event_state(event, 'host'))
            if a == 'switch_fixture':
                previous_match = s['match']
                transition(engine.quest_action, s, a, d, now)
                if previous_match != s['match']:
                    # Old house links must not become valid again when a postponed
                    # fixture returns. The independent projector is unaffected.
                    Access.objects.filter(event=event, role='seat').delete()
                    persist(event, a, request.user, {'from_fixture': previous_match, 'to_fixture': s['match']})
                return Response(valid_event_state(event, 'host'))
            if a == 'select':
                refresh_unplayed_quest(event)
            if a == 'start_pending_clock':
                if transition(engine.quest_start_pending_clock, s, d.get('clock_id'), now):
                    persist(event, a, request.user)
                return Response(valid_event_state(event, 'host'))
            transition(engine.quest_action, s, a, d, now)
        elif event.kind == 'live':
            if a == 'reset':
                valid(type(d.get('allow_question_reuse', False)) is bool, 'Choose whether previously used questions may be reused.')
                reset_kahoot(event, request.user, d.get('allow_question_reuse', False))
                return Response(valid_event_state(event, 'host'))
            if a == 'configure_timing':
                valid(s['phase'] in ('leaderboard', 'lobby', 'reveal'), 'Set timing between questions.')
                s['seconds'] = number(d.get('seconds'), 5, 3600)
                if 'schedule' in d:
                    schedule = d['schedule']
                    allowed = {str(i) for i in range(s['index']+1, len(s['bank']))}
                    valid(isinstance(schedule,dict) and set(schedule)<=allowed, 'Choose upcoming questions.')
                    s['schedule'] = {k:number(v,5,3600) for k,v in schedule.items()}
            else:
                transition(engine.live_command, s, a, now)
        else:
            valid(s['phase'] != 'finished', 'Results have been published.')
            if s.get('guided') and a == 'enable_live_hifz':
                valid(s['phase'] == 'ready' and not s['marks'] and not any(s['rounds'].values()),
                      'Do not change judging mode once recitation has started.')
                valid(1 <= len(s['judge_ids']) <= 10, 'Assign one to ten judges.')
                if not s.get('question_scoring'):
                    Access.objects.filter(event=event, role='display').delete()
                s['question_scoring'] = True
            elif s.get('guided') and a == 'save_contestant':
                valid(not s.get('rehearsal') and s['phase'] == 'ready' and not s['marks']
                      and not s.get('current') and not any(s['rounds'].values()),
                      'Contestant setup is locked once recitation starts.')
                pid = string(d.get('entry'), 36)
                try:
                    participant_id = UUID(pid)
                except ValueError as exc:
                    raise ValidationError({'detail': 'Choose an eligible camper.'}) from exc
                valid(str(participant_id) == pid, 'Choose an eligible camper.')
                # Recheck the selected camper against the same verified paid
                # registration rule as the Camper Portal, not the cached roster.
                camper = paid_participants(event.edition, [participant_id]).filter(pk=participant_id).first()
                valid(camper is not None, 'Choose an eligible camper.')
                registration = s['registration']
                s['registration'] = True
                try:
                    transition(recitation.register, s, pid, camper.full_name, d.get('parts'))
                finally:
                    s['registration'] = registration
            elif s.get('question_scoring') and a == 'open_selected':
                if s.get('earned'):
                    valid(d.get('slot') == s.get('selected_slot'), 'Question changed.')
                transition(recitation.open_selection, s, d)
                if s.get('earned'):
                    transition(earned.begin, s, now, d.get('seconds'))
            elif s.get('question_scoring') and a == 'configure_deductions':
                valid(s['phase'] == 'ready' and not any(s['rounds'].values()),
                      'Deductions are locked once the competition begins.')
                transition(recitation.configure_deductions, s, d.get('deductions'))
            elif s.get('guided') and a == 'configure_distribution':
                transition(recitation.set_distribution, s, d.get('category'), d.get('regions'))
            elif s.get('guided') and a in ('call','pick','absent','restore'):
                if s.get('question_scoring') and a == 'call' and s['phase'] == 'ready':
                    valid(1 <= len(s['judge_ids']) <= 10 and
                          set(configured_judge_ids(s)) == set(s['judge_ids']),
                          'Assign one to ten eligible judges before starting recitation. Camper registration can remain open meanwhile.')
                    transition(recitation.validate_decks, s)
                transition(recitation.apply, s, a, d)
                if s.get('question_scoring') and a in ('call','absent','restore'):
                    s['results_finalized'] = False
                if s.get('question_scoring') and a in ('call','absent'):
                    s['selected_slot'] = None
                    s['turn'] = secrets.token_hex(12)
                    Access.objects.filter(event=event, role='participant').exclude(label='session').delete()
                    if a == 'call':
                        s.setdefault('assessment_required', []).append(s['current'])
            elif s.get('guided') and a == 'registration':
                valid(s['phase']=='ready' and type(d.get('open')) is bool, 'Registration is locked.')
                s['registration'] = d['open']
            elif a in ('pause','resume'):
                valid((s.get('question_scoring') and s['phase'] == 'reciting') or s['phase'] == 'ready' or (s['phase'] == 'reciting' and
                      ((s.get('guided') and not s['current']) or len(s['marks'].get(s['current'], {})) >= s['judges'])), 'Wait until all judges finish scoring.')
                if a == 'resume':
                    valid(not Event.objects.filter(edition=event.edition, kind='live', state__parent=str(pk)).exclude(state__phase='finished').exists(),
                          'Finish the Kahoot intermission before resuming.')
                transition(engine.pause if a == 'pause' else engine.resume, s, now)
                if a == 'pause' and s.get('guided'):
                    recitation.revoke_automatic_tracking(s)
            elif a == 'update_setup':
                valid(not s.get('guided'), 'The portal manages this competition.')
                valid(s['phase'] == 'ready' and not s['marks'], 'Competition setup is locked once recitation begins.')
                replacement = quran_setup(event.edition, d)
                valid('judge_ids' in replacement, 'Assign authorised judges before saving.')
                event.state = replacement
                Access.objects.filter(event=event, role='judge').exclude(
                    label__in=list(map(str, replacement['judge_ids']))).delete()
            elif a in ('add_judge_slot', 'remove_judge_slot'):
                valid(s.get('question_scoring') and s['phase'] == 'ready' and not s['marks'] and not any(s['rounds'].values()),
                      'Configure named judges before starting recitations.')
                slots = s.setdefault('judge_slots', {})
                if a == 'add_judge_slot':
                    valid(len(s['judge_ids']) < 10, 'At most ten judges may be assigned.')
                    name = string(d.get('name'), 80)
                    valid(name.casefold() not in {n.casefold() for n in slots.values()}, 'Choose distinct judge names.')
                    slot_id = min([0, s.get('last_judge_slot', 0), *[int(k) for k in slots]]) - 1
                    s['last_judge_slot'] = slot_id
                    slots[str(slot_id)] = name
                    s['judge_ids'].append(slot_id)
                else:
                    slot_id = number(d.get('judge_id'), -2**31, -1)
                    valid(str(slot_id) in slots, 'Choose an existing named judge.')
                    del slots[str(slot_id)]
                    s['judge_ids'].remove(slot_id)
                    Access.objects.filter(event=event, role='judge', label=str(slot_id)).delete()
                s['judges'] = len(s['judge_ids'])
            elif a == 'assign_judges':
                valid(s['phase'] == 'ready' and not s['marks'], 'Assign judges before recitations begin.')
                if s.get('question_scoring') or (s.get('guided') and d.get('live_hifz') is True):
                    panel = judge_ids(d.get('judge_ids'), 0)
                    panel.extend(v for v in s.get('judge_ids', []) if v < 0 and str(v) in s.get('judge_slots', {}))
                    valid(len(panel) <= 10, 'Assign up to ten judges.')
                    if not s.get('question_scoring'):
                        Access.objects.filter(event=event, role='display').delete()
                    s.update(judge_ids=panel, judges=len(panel), question_scoring=True)
                else:
                    s['judge_ids'] = judge_ids(d.get('judge_ids'), s['judges'])
                if s.get('guided'):
                    valid(len(s['judge_ids'])==s['judges'], 'Keep the same number of judges.')
                Access.objects.filter(event=event, role='judge').exclude(
                    label__in=list(map(str, s['judge_ids']))).delete()
            elif a == 'call':
                entry = next((x for x in s['entries'] if x['id'] == d.get('entry')), None)
                valid(entry is not None, 'Choose a contestant.')
                s.update(current=entry['id'], phase='reciting')
            elif a == 'correct_mark':
                require_perm(request.user, 'correct_event')
                entry, judge = d.get('entry'), str(d.get('judge'))
                valid(judge in s['marks'].get(entry, {}), 'Existing mark required.')
                reason = string(d.get('reason'), 500)
                values = d.get('marks')
                before = s['marks'][entry][judge]
                valid(isinstance(values, dict) and set(values) == set(before), 'Mark every criterion.')
                limits = dict(s['criteria'], Memorisation=50) if s.get('question_scoring') and 'Memorisation' in before else s['criteria']
                if s.get('question_scoring'):
                    valid(all(type(v) in (int, float) and 0 <= v <= limits[k]
                              for k, v in values.items()), 'Marks must be within the criterion limits.')
                    s['marks'][entry][judge] = {k: round(v, 4) for k, v in values.items()}
                else:
                    s['marks'][entry][judge] = {k: number(v, 0, s['criteria'][k]) for k, v in values.items()}
                s['results_finalized'] = False
                persist(event, a, request.user, {'reason': reason, 'before': before, 'after': s['marks'][entry][judge], 'entry': entry, 'judge': judge})
                return Response(valid_event_state(event, 'host'))
            elif a == 'rehearsal_register' and s.get('rehearsal') and s.get('guided'):
                valid(s['phase'] == 'ready', 'Register before calling the practice contestant.')
                s['registration'] = True
                transition(recitation.register, s, s['entries'][0]['id'], s['entries'][0]['name'], d.get('parts'))
                s['registration'] = False
            elif a == 'schedule_contestant' and s.get('guided'):
                target = next((entry for entry in s['entries'] if entry['id'] == d.get('entry')), None)
                valid(target is not None, 'Choose a registered contestant.')
                raw = string(d.get('scheduled_at'), 40, False)
                try:
                    date = parse_datetime(raw) if raw else None
                except ValueError as exc:
                    raise ValidationError('Enter a valid date and time.') from exc
                if raw:
                    valid(date and timezone.is_aware(date), 'Include a timezone.')
                    day = timezone.localtime(date, timezone.get_fixed_timezone(60)).date()
                    valid(event.edition.camp_start_date <= day <= event.edition.camp_end_date,
                          'Schedule within the camp dates.')
                target['scheduled_at'] = date.isoformat() if date else None
            elif a in ('finalize_results', 'publish'):
                required = len(s['entries']) - len(s.get('absent', []))
                valid(required > 0 and len(engine.quran_results(s)) == required, 'All required marks must be saved before publication.')
                if a == 'finalize_results':
                    s['results_finalized'] = True
                else:
                    valid(not s.get('assessment_required') or s.get('results_finalized'),
                          'Review and finalise the results before publication.')
                    s.update(phase='finished', current=None)
            else:
                raise ValidationError('Unknown Quran competition action.')
        details = None
        if a == 'configure_timing':
            details = {k:s[k] for k in ('seconds','direct_seconds','steal_seconds','schedule','urgent','warning') if k in s}
        if a in ('absent', 'restore', 'schedule_contestant'):
            details = {'entry': d['entry']}
        if a == 'save_contestant':
            details = {'entry': d['entry'], 'parts': d['parts']}
        if a == 'configure_deductions':
            details = {'deductions': s['deductions']}
        if a == 'add_judge_slot':
            details = {'judge_slot': s['last_judge_slot'], 'judge_name': s['judge_slots'][str(s['last_judge_slot'])]}
        if a == 'remove_judge_slot':
            details = {'judge_slot': d['judge_id']}
        if a == 'configure_distribution':
            details = {'category': d['category'], 'regions': d['regions']}
        persist(event, a, request.user, details)
        if event.state.get('guided'):
            return self.get(request, pk)
        return Response(valid_event_state(event, 'host'))


class QuranResultsExport(CompetitionOfficial):
    def get(self, request, pk):
        require_perm(request.user, 'host_event')
        event = get_object_or_404(Event, pk=pk, edition=edition(request), kind='quran')
        if event.state.get('live_practice') and event.created_by_id != request.user.pk:
            raise Http404
        category = request.query_params.get('category', '')
        valid(not category or category in event.state['categories'], 'Choose a valid category.')
        format_name = request.query_params.get('export', 'xlsx')
        valid(format_name in ('xlsx','pdf','print'), 'Choose Excel, PDF or print.')
        from .results_export import export_results
        content, content_type = export_results(event, category, format_name)
        response = HttpResponse(content, content_type=content_type)
        extension = 'xlsx' if format_name == 'xlsx' else 'pdf'
        response['Content-Disposition'] = f'{"inline" if format_name == "print" else "attachment"}; filename="DIC26-Quran-{"practice-" if event.state.get("live_practice") else ""}results.{extension}"'
        response['Cache-Control'] = 'private, no-store, max-age=0'
        response['Referrer-Policy'] = 'no-referrer'
        return response


class JudgeInviteAuthentication(BaseAuthentication):
    # An invitation authenticates one judge only on this event's judge desk.
    def authenticate_header(self, request):
        return 'Bearer'

    def authenticate(self, request):
        raw = get_authorization_header(request)
        if not raw:
            return None
        scheme, _, token = raw.partition(b' ')
        if scheme.lower() != b'bearer' or len(token) != 43 or not token.isascii():
            raise AuthenticationFailed('This judge invitation is unavailable.')
        event = Event.objects.filter(pk=request.parser_context['kwargs']['pk'], kind='quran').first()
        if event is None:
            raise AuthenticationFailed('This judge invitation is unavailable.')
        access = active_judge_invites(event).filter(digest=judge_invite_digest(token.decode('ascii'))).first()
        if access is None or not access.label.lstrip('-').isdecimal():
            raise AuthenticationFailed('This judge invitation is unavailable.')
        uid = int(access.label)
        if uid < 0 and str(uid) in event.state.get('judge_slots', {}):
            judge = NamedJudge(event, uid)
        else:
            judge = get_user_model().objects.filter(pk=uid, is_active=True, is_staff=True).first()
        if not judge or uid not in event.state.get('judge_ids', []) or not assigned_judge(event, judge):
            raise AuthenticationFailed('This judge invitation is unavailable.')
        return judge, access


class JudgeDesk(EventView):
    # Session auth still works. An invite never establishes a Django session,
    # and is not accepted by any other endpoint.
    authentication_classes = (JudgeInviteAuthentication, SessionAuthentication)
    permission_classes = (IsAuthenticated,)
    judge_only = True

    def initial(self, request, *args, **kwargs):
        enabled()
        APIView.initial(self, request, *args, **kwargs)
        if not request.user.is_active or not (request.user.is_staff or isinstance(request.user, NamedJudge)):
            raise PermissionDenied('Active judging access required.')


class JudgeLogin(OperationsLoginView):
    def allows_account(self, user):
        enabled()
        event = Event.objects.filter(pk=self.kwargs['pk'], kind='quran').first()
        return bool(user.is_staff and event and user.pk in event.state.get('judge_ids', [])
                    and assigned_judge(event, user))

    def account_response(self, user):
        return {'signed_in': True}


class JudgeLogout(CompetitionOfficial):
    permission_classes = (IsAuthenticated,)

    def post(self, request):
        logout(request)
        return Response(status=204)


class JoinThrottle(AnonRateThrottle):
    rate = '180/minute'
    scope = 'competition_join'


class PublicCompetition(APIView):
    authentication_classes = []
    permission_classes = [AllowAny]

    def initial(self, request, *args, **kwargs):
        enabled()
        super().initial(request, *args, **kwargs)

    def finalize_response(self, request, response, *args, **kwargs):
        response = super().finalize_response(request, response, *args, **kwargs)
        response['Cache-Control'] = 'no-store'
        response['Referrer-Policy'] = 'no-referrer'
        return response


class SharedJudgeJoin(PublicCompetition):
    throttle_classes = [JoinThrottle]

    @transaction.atomic
    def post(self, request, pk):
        event = get_object_or_404(Event.objects.select_for_update(), pk=pk, kind='quran')
        data = request.data
        valid(isinstance(data, dict), 'Send a JSON object.')
        token = request.headers.get('Authorization', '')
        available = timezone.now() - JUDGE_INVITE_LIFETIME
        if (not token.startswith('Bearer ') or len(token) != 50 or
                not Access.objects.filter(event=event, role='judge_join',
                                          digest=judge_join_digest(token[7:]), created_at__gt=available).exists()
                or event.state['phase'] == 'finished' or event.state.get('ended_early')):
            raise NotFound('This judging link is unavailable.')
        code = data.get('code')
        if not isinstance(code, str) or len(code) != 12 or not code.isascii():
            raise NotFound('Invalid or already used judge code.')
        claim = Access.objects.filter(event=event, role='judge_claim', digest=judge_claim_digest(event, code),
                                      created_at__gt=available).first()
        if not claim or int(claim.label) not in configured_judge_ids(event.state):
            raise NotFound('Invalid or already used judge code.')
        # An individual one-time code binds the shared link to its designated
        # judge. A second claimant cannot replace that identity or access marks.
        label = claim.label
        claim.delete()
        Access.objects.filter(event=event, role='judge', label=label).delete()
        secret, access = issue(event, 'judge', label=label)
        persist(event, 'claim_shared_judge', details={'judge': int(label)})
        return Response(dict(token=secret), status=201)


class JoinView(PublicCompetition):
    throttle_classes = [JoinThrottle]

    @transaction.atomic
    def post(self, request):
        valid(isinstance(request.data, dict), 'Send a JSON object.')
        pin = string(request.data.get('pin'), 6)
        label = string(request.data.get('name'), 40)
        event = get_object_or_404(Event.objects.select_for_update(), kind='live', pin=pin)
        s = event.state
        valid(s.get('mode') != 'classroom', 'Join this class through My Day in the Camper Portal.')
        valid(s['phase'] == 'lobby' and len(s['players']) < 300, 'The lobby is closed or full.')
        valid(not any(p['label'].casefold() == label.casefold() for p in s['players'].values()), 'Choose a different nickname.')
        token, access = issue(event, 'player', label=label)
        s['players'][str(access.pk)] = dict(label=label, score=0)
        persist(event, 'join')
        return Response(dict(id=str(event.pk), token=token), status=201)


class CamperQuranView(PortalView):
    def get(self, request):
        enabled()
        raw = request.query_params.get('item_id', '')
        valid(raw.isascii() and raw.isdigit() and len(raw)<=18, 'Choose a camper.')
        item = portal_item(request, int(raw))
        event = Event.objects.filter(edition=item.order.edition, kind='quran', state__guided=True).filter(Q(state__rehearsal__isnull=True) | Q(state__rehearsal=False)).exclude(state__phase='finished').first()
        if not event:
            return Response(dict(open=False, parts=[]))
        entry = next((x for x in event.state['entries'] if x['id']==str(item.participant_id)), {})
        return Response(dict(open=event.state['registration'], parts=entry.get('parts',[]), event=str(event.pk)))

    @transaction.atomic
    def post(self, request):
        enabled()
        d = request.data
        valid(isinstance(d,dict), 'Send a JSON object.')
        item = portal_item(request, number(d.get('item_id'),1,2**63-1))
        pid = str(item.participant_id)
        event = get_object_or_404(Event.objects.select_for_update(),edition=item.order.edition,kind='quran',
                                  state__guided=True, pk=d.get('event'))
        valid(event.state.get('registration') and event.state['phase'] == 'ready',
              'Camper registration is closed.')
        valid(not event.state.get('rehearsal'), 'Use the practice roster for rehearsal.')
        valid(paid_participants(item.order.edition, [item.participant_id]).filter(pk=pid).exists(),
              'A confirmed camper registration is required.')
        s = event.state
        if d.get('withdraw') is True:
            valid(pid in s['decks'], 'No registration found.')
            s['entries'] = [x for x in s['entries'] if x['id']!=pid]
            del s['rounds'][pid], s['decks'][pid]
            parts = []
        else:
            parts = d.get('parts')
            transition(recitation.register, s, pid, item.participant.full_name, parts)
        persist(event, 'quran_register' if parts else 'quran_withdraw', details={'entry':pid,'parts':parts})
        return Response(dict(open=True, parts=sorted(parts), event=str(event.pk)))


class CamperKahootView(PortalView):
    @transaction.atomic
    def post(self, request):
        enabled()
        valid(isinstance(request.data, dict), 'Send a JSON object.')
        item = portal_item(request, number(request.data.get('item_id'), 1, 2**63-1))
        if request.data.get('action') == 'reviews':
            pid = str(item.participant_id)
            games = Event.objects.filter(kind='live', edition=item.order.edition)
            current = games.filter(state__phase='finished', state__camper_players__has_key=pid)
            past = Audit.objects.filter(event__in=games, action='review_archive',
                                        details__camper_players__has_key=pid)
            rows = [(e.name, e.state) for e in current.order_by('-created_at')[:20]]
            rows.extend((a.event.name, a.details) for a in past.select_related('event').order_by('-created_at')[:20])
            response = Response(dict(reviews=[dict(name=name, **engine.personal_review(
                state, state['camper_players'][pid])) for name, state in rows]))
            response['Cache-Control'] = 'private, no-store'
            return response
        pin = string(request.data.get('pin'), 6)
        valid(len(pin) == 6 and pin.isdigit(), 'Enter the six-digit PIN.')
        event = get_object_or_404(Event.objects.select_for_update(), kind='live', edition=item.order.edition, pin=pin)
        s = event.state
        if s.get('mode') == 'classroom' and not AcademicAssignment.objects.filter(
                edition=event.edition, participant=item.participant, academic_class_id=s['class_id'], academic_class__active=True).exists():
            raise PermissionDenied('This game is for another class.')
        # Keep the identity index outside player dictionaries, which can appear on the projector.
        members = s.setdefault('camper_players', {})
        key = str(item.participant_id)
        if key in members:
            access = get_object_or_404(Access.objects.select_for_update(), event=event, role='player', pk=members[key])
            token = secrets.token_urlsafe(32)
            access.digest = digest(token)
            access.save(update_fields=['digest'])
            Audit.objects.create(event=event, action='camper_rejoin')
        else:
            valid(s['phase'] == 'lobby' and len(s['players']) < 300, 'The lobby is closed or full.')
            labels = {p['label'].casefold() for p in s['players'].values()}
            label = next(f'Camper {i:03}' for i in range(1, 301) if f'camper {i:03}' not in labels)
            token, access = issue(event, 'player', label=label)
            members[key] = str(access.pk)
            s['players'][str(access.pk)] = dict(label=label, score=0)
            persist(event, 'camper_join')
        return Response(dict(id=str(event.pk), token=token), status=201)


class PlayView(PublicCompetition):
    def validate_access(self, event, access):
        require_open_quest(event)
        if access.role == 'display' and event.state.get('ended_early'):
            raise NotFound('This competition has ended.')
        if access.role == 'participant' and (
                event.kind != 'quran' or not event.state.get('question_scoring') or
                event.state['phase'] == 'finished' or (access.label != 'session' and (
                    event.state.get('current') != access.label or event.state['phase'] != 'reciting'))):
            raise Http404
        return access

    def bearer(self, request):
        auth = request.headers.get('Authorization', '')
        if not auth.startswith('Bearer ') or len(auth) > 100:
            raise Http404
        return auth

    def get_access(self, request, event):
        auth = self.bearer(request)
        access = get_object_or_404(Access.objects.exclude(role__in=['judge','judge_join','judge_claim']), event=event, digest=digest(auth[7:]))
        return self.validate_access(event, access)

    def get(self, request, pk):
        auth = self.bearer(request)
        fast = quest_display_heartbeat(request, pk, auth)
        if fast is None:
            fast = hifz_display_heartbeat(request, pk, auth)
        if fast is not None:
            return fast
        # A full read still authenticates the exact bearer; fetch the event
        # and access together rather than issuing two database round trips.
        access = get_object_or_404(Access.objects.select_related('event').exclude(role__in=['judge','judge_join','judge_claim']),
                                   event_id=pk, digest=digest(auth[7:]))
        event = access.event
        self.validate_access(event, access)
        if access.role == 'seat' and access.match != event.state['match']:
            raise NotFound('This contestant link has expired.')
        event = refresh_deadline(event)
        require_open_quest(event)
        state = valid_event_state(event, access.role, access)
        if event.kind == 'quest' and access.role == 'display' and sync_hint(request, 'sync') is not None:
            return Response({**state, 'sync_revision': quest_display_revision(event, access, state)})
        response = sync_response(request, state)
        if (event.kind == 'quran' and access.role == 'display' and state.get('guided')
                and 'X-Competition-Heartbeat' in request.headers and 'sync_revision' in response.data):
            response.data['display_heartbeat'] = hifz_display_revision(
                event, access, state, response.data['sync_revision'])
        return response

    @transaction.atomic
    def post(self, request, pk):
        event = get_object_or_404(Event.objects.select_for_update(), pk=pk)
        access = self.get_access(request, event)
        s = event.state
        d = request.data
        valid(isinstance(d, dict), 'Send a JSON object.')
        now = timezone.now().timestamp()
        a = d.get('action')
        if access.role == 'participant' and a == 'select':
            if access.label == 'session':
                valid(s.get('current') and d.get('turn') and d.get('turn') == s.get('turn'), 'Contestant changed.')
            if transition(recitation.choose_question, s, s['current'], d.get('slot')):
                persist(event, a, details={'access': access.pk, 'slot': d['slot']})
            return Response(valid_event_state(event, access.role, access))
        if access.role == 'display' and event.kind == 'quest' and a == 'projector_ready':
            if transition(engine.quest_start_pending_clock, s, d.get('clock_id'), now):
                persist(event, 'projector_ready', details={'access': access.pk})
            return Response(valid_event_state(event, 'display', access))
        if access.role == 'seat' and event.kind == 'quest':
            valid(access.match == s['match'], 'This contestant link has expired.')
            if a == 'select':
                valid(d.get('version') == event.version, 'The board changed; refresh and select again.')
                valid(access.seat == engine.active_seat(s), 'It is not your selection turn.')
                refresh_unplayed_quest(event)
                if s.get('staged_selection'):
                    transition(engine.quest_select, s, d.get('tile'), access.seat)
                else:
                    transition(engine.quest_action, s, 'select', {'tile': d.get('tile')}, now)
            elif a == 'answer':
                valid(d.get('tile') == s['selected'] and d.get('match') == s['match'], 'That question is no longer active.')
                valid(d.get('answer_generation', 0) == s.get('answer_generation', 0),
                      'The host reopened the answer. Select again.')
                if s.get('instant'):
                    saved = next((attempt for attempt in s.get('attempt', []) if attempt['seat'] == access.seat), None)
                    if saved and saved['option'] == d.get('option'):
                        return Response(valid_event_state(event, 'seat', access))
                # Response loss can safely be retried for the same locked answer.
                if s['phase'] in ('answer', 'steal_answer') and engine.active_seat(s) == access.seat and s['answer'] == d.get('option'):
                    return Response(valid_event_state(event, 'seat', access))
                valid(access.seat == engine.active_seat(s), 'It is not your answer turn.')
                transition(engine.quest_action, s, 'submit', d, now)
            else:
                raise ValidationError('Invalid contestant action.')
        elif access.role == 'player' and event.kind == 'live' and a == 'answer':
            valid(d.get('index') == s['index'], 'That question is no longer active.')
            player = str(access.pk)
            existing = s['answers'].get(player)
            if existing and existing['option'] == d.get('option'):
                return Response(valid_event_state(event, access.role, access))
            transition(engine.live_answer, s, player, d.get('option'), now, d.get('answer_revision'))
            engine.advance_arena(s, 'live', now)
        else:
            raise PermissionDenied('This link cannot change the game.')
        persist(event, a, details={'access': access.pk})
        return Response(valid_event_state(event, access.role, access))
