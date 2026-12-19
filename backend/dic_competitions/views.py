"""Permissioned internet-only competition API. No mutations of camper records."""
import hashlib
import secrets
from django.conf import settings
from django.db import transaction
from django.http import Http404
from django.shortcuts import get_object_or_404
from django.utils import timezone
from django.utils.dateparse import parse_datetime
from rest_framework.exceptions import NotFound, PermissionDenied, ValidationError
from rest_framework.permissions import AllowAny
from rest_framework.response import Response
from rest_framework.throttling import AnonRateThrottle
from rest_framework.views import APIView

from dic.allocation import paid_participants
from dic.models import AcademicAssignment, AcademicClass, CampEdition, House, HouseAllocation
from dic.operations_api import OperationsBaseView, _edition_from_request
from . import engine
from .models import Access, Audit, Event, Question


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


def issue(event, role, **kwargs):
    token = secrets.token_urlsafe(32)
    access = Access.objects.create(event=event, role=role, digest=digest(token), **kwargs)
    return token, access


def snapshot(question):
    return dict(id=question.pk, prompt=question.prompt, options=question.options, correct=question.correct, subject=question.subject, difficulty=question.difficulty)


def questions(e, bank):
    return [snapshot(q) for q in Question.objects.filter(edition=e, bank=bank, approved_by__isnull=False)]


def valid_event_state(event, role, access=None):
    result = engine.projection(event.state, event.kind, role, timezone.now().timestamp(), access)
    result.update(id=str(event.pk), kind=event.kind, name=event.name, version=event.version)
    if event.kind == 'quest':
        result['class_label'] = event.state.get('class_label')
    if event.kind == 'live' and role in ('host', 'display'):
        result['pin'] = event.pin
    return result


def persist(event, action, actor=None, details=None):
    event.version += 1
    event.save(update_fields=['state', 'version'])
    Audit.objects.create(event=event, actor=actor, action=action, details=details or {})


def transition(fn, *args):
    try:
        fn(*args)
    except engine.RuleError as exc:
        raise ValidationError({"detail":str(exc)}) from exc


class CompetitionOfficial(OperationsBaseView):
    def initial(self, request, *args, **kwargs):
        enabled()
        super().initial(request, *args, **kwargs)
        if not request.user.is_active or not request.user.is_staff:
            raise PermissionDenied('Active staff access required.')


class RosterView(CompetitionOfficial):
    def get(self, request):
        require_perm(request.user, 'host_event')
        e = edition(request)
        houses = list(House.objects.filter(edition=e, status='active', purpose='participants').values('id', 'name', 'badge_colour'))
        classes = list(AcademicClass.objects.filter(edition=e, active=True).values('id', 'name'))
        paid = list(paid_participants(e).values('pk', 'full_name'))
        allocations = dict(HouseAllocation.objects.filter(edition=e, status='allocated').values_list('participant_id', 'house_id'))
        assigned = dict(AcademicAssignment.objects.filter(edition=e, academic_class__active=True).values_list('participant_id', 'academic_class_id'))
        campers = [dict(id=str(p['pk']), name=p['full_name'], academic_class=assigned.get(p['pk']),
                        house=allocations.get(p['pk'])) for p in paid]
        return Response(dict(edition=e.pk, houses=houses, classes=classes, campers=campers))


class BankView(CompetitionOfficial):
    def get(self, request):
        if not (perm(request.user, 'manage_bank') or perm(request.user, 'approve_bank')):
            raise PermissionDenied('Question bank permission required.')
        e = edition(request)
        classes = list(AcademicClass.objects.filter(edition=e, active=True).values_list('name', flat=True))
        return Response(dict(classes=classes, rows=list(Question.objects.filter(edition=e).order_by('-pk').values(
            'id', 'bank', 'prompt', 'options', 'correct', 'reference', 'subject', 'difficulty', 'approved_by_id')[:2000])))

    @transaction.atomic
    def post(self, request):
        e = edition(request)
        data = request.data
        valid(isinstance(data, dict), 'Send a JSON object.')
        if data.get('action') == 'approve':
            require_perm(request.user, 'approve_bank')
            q = get_object_or_404(Question.objects.select_for_update(), edition=e, pk=data.get('id'))
            if q.approved_by_id is None:
                q.approved_by = request.user
                q.save(update_fields=['approved_by'])
            return Response(dict(id=q.pk, approved=True))
        require_perm(request.user, 'manage_bank')
        rows = data.get('rows', [])
        valid(isinstance(rows, list) and 0 < len(rows) <= 200, 'Import 1–200 questions per batch.')
        ids = []
        for row in rows:
            valid(isinstance(row, dict), 'Invalid row.')
            bank = string(row.get('bank'), 120)
            if bank not in ('live', 'tie'):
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
            duplicate = Question.objects.filter(edition=e, bank=bank, prompt__iexact=values['prompt'])
            if row.get('id'):
                duplicate = duplicate.exclude(pk=row['id'])
            valid(not duplicate.exists(), 'This question already exists in the bank.')
            if row.get('id'):
                q = get_object_or_404(Question.objects.select_for_update(), edition=e, pk=row['id'], approved_by__isnull=True)
                for key, value in values.items():
                    setattr(q, key, value)
                q.save()
            else:
                q = Question.objects.create(edition=e, created_by=request.user, **values)
            ids.append(q.pk)
        return Response(dict(ids=ids), status=201)


class EventsView(CompetitionOfficial):
    def get(self, request):
        if not (perm(request.user, 'host_event') or perm(request.user, 'judge_event')):
            raise PermissionDenied('Competition official permission required.')
        e = edition(request)
        records = Event.objects.filter(edition=e).order_by('-created_at')
        if not perm(request.user, 'host_event'):
            records = records.filter(kind='quran')
        return Response(dict(events=[dict(id=str(r.pk), kind=r.kind, name=r.name, phase=r.state['phase'],
                              scheduled_at=r.scheduled_at, class_label=r.state.get('class_label')) for r in records[:200]]))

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
            valid(e.camp_start_date <= local_date <= e.camp_end_date, 'Schedule within the camp edition.')
        pin = None
        if kind == 'quest':
            cls = get_object_or_404(AcademicClass, edition=e, active=True, pk=d.get('class_id'))
            valid(not Event.objects.filter(edition=e, kind='quest', state__class_id=cls.pk).exists(), 'This class already has a tournament.')
            reps = d.get('reps')
            houses = list(House.objects.filter(edition=e, status='active', purpose='participants').order_by('pk'))
            valid(len(houses) == 8 and isinstance(reps, dict) and set(reps) == {str(h.pk) for h in houses}, 'Select all eight house representatives.')
            teams = []
            paid = set(str(pk) for pk in paid_participants(e).values_list('pk', flat=True))
            for h in houses:
                pid = string(reps[str(h.pk)], 36)
                valid(pid in paid, 'Select eligible registered campers.')
                a = get_object_or_404(AcademicAssignment, edition=e, academic_class=cls, participant_id=pid)
                valid(HouseAllocation.objects.filter(edition=e, house=h, participant_id=pid, status='allocated').exists(),
                      'Representative must belong to that house and class.')
                # Projectors show only house names, not camper identities.
                teams.append(dict(id=h.pk, name=h.name, colour=h.badge_colour, representative=str(a.participant_id)))
            # Never reuse questions already assigned to another event in this edition.
            used = set()
            for old in Event.objects.filter(edition=e, kind='quest'):
                used.update(q['id'] for q in old.state.get('bank', []) + old.state.get('ties', []) + old.state.get('board', []))
                for histories in old.state.get('match_history', []):
                    used.update(r['question'] for r in histories)
            primary = [q for q in questions(e, cls.name) if q['id'] not in used]
            ties = [q for q in questions(e, 'tie:' + cls.name) if q['id'] not in used]
            try:
                state = engine.quest_state(teams, primary, ties, number(d.get('direct', 10), 1, 100),
                    number(d.get('steal', 5), 1, 100), number(d.get('questions', 4), 2, 30),
                    number(d.get('direct_seconds', 30), 5, 120), number(d.get('steal_seconds', 15), 5, 120))
            except engine.RuleError as exc:
                raise ValidationError({"detail":str(exc)}) from exc
            state['class_id'] = cls.pk
            state['class_label'] = cls.name
        elif kind == 'live':
            parent = get_object_or_404(Event.objects.select_for_update(), edition=e, kind='quest', pk=d.get('parent'))
            valid(parent.state.get('paused'), 'Pause the main match first.')
            valid(not Event.objects.filter(edition=e, kind='live', state__parent=str(parent.pk)).exclude(state__phase='finished').exists(), 'An audience game is already open.')
            count = number(d.get('questions', 5), 1, 20)
            used = {q['id'] for old in Event.objects.filter(edition=e, kind='live') for q in old.state.get('bank', [])}
            bank = [q for q in questions(e, 'live') if q['id'] not in used]
            valid(len(bank) >= count, 'Approve more unused audience questions.')
            state = engine.live_state(engine.balanced_deck(bank, secrets.SystemRandom())[:count], number(d.get('seconds', 20), 5, 60),
                                      number(d.get('accuracy_points',500),1,1000), number(d.get('speed_points',500),0,1000))
            state['parent'] = str(parent.pk)
            for _ in range(20):
                candidate = str(secrets.randbelow(900000) + 100000)
                if not Event.objects.filter(pin=candidate).exists():
                    pin = candidate
                    break
            valid(pin is not None, 'Try creating the game again.')
        elif kind == 'quran':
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
            state = dict(phase='ready', categories=cats, criteria=criteria, entries=roster, marks={}, current=None,
                         judges=number(d.get('judges', 2), 1, 10), deadline=None)
        else:
            raise ValidationError('Choose a competition.')
        event = Event.objects.create(edition=e, kind=kind, name=name, scheduled_at=scheduled, created_by=request.user,
                                     pin=pin, state=state)
        Audit.objects.create(event=event, actor=request.user, action='create')
        return Response(valid_event_state(event, 'host'), status=201)


class EventView(CompetitionOfficial):
    def get(self, request, pk):
        event = get_object_or_404(Event, pk=pk, edition=edition(request))
        role = 'host' if perm(request.user, 'host_event') else 'judge'
        if role == 'judge':
            require_perm(request.user, 'judge_event')
            valid(event.kind == 'quran', 'Judging access is limited to Quran competition.')
        result = valid_event_state(event, role)
        if role == 'host':
            result['corrections'] = list(event.audit_set.filter(action__in=['correct', 'correct_mark']).order_by('-created_at').values('action','actor_id','details','created_at')[:100])
        if event.kind == 'quran':
            result['current_id'] = event.state.get('current')
            result['can_judge'] = perm(request.user, 'judge_event')
            result['my_marks'] = {key: marks.get(str(request.user.pk)) for key, marks in event.state['marks'].items()}
        return Response(result)

    @transaction.atomic
    def post(self, request, pk):
        event = get_object_or_404(Event.objects.select_for_update(), pk=pk, edition=edition(request))
        d = request.data
        valid(isinstance(d, dict), 'Send a JSON object.')
        a = d.get('action')
        s = event.state
        now = timezone.now().timestamp()
        if a == 'judge':
            require_perm(request.user, 'judge_event')
            valid(event.kind == 'quran' and s['phase'] == 'reciting' and d.get('entry') == s['current'], 'No active recitation for this contestant.')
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
            return Response(dict(saved=True))
        require_perm(request.user, 'host_event')
        if a == 'issue':
            role = d.get('role')
            if role == 'seat':
                valid(event.kind == 'quest' and s['phase'] != 'finished', 'No active match.')
                seat = number(d.get('seat'), 0, 1)
                Access.objects.filter(event=event, role='seat', match=s['match'], seat=seat).delete()
                token, _ = issue(event, role, seat=seat, match=s['match'])
            elif role == 'display':
                Access.objects.filter(event=event, role='display').delete()
                token, _ = issue(event, role)
            else:
                raise ValidationError('Invalid access role.')
            Audit.objects.create(event=event, actor=request.user, action='issue_access', details={'role': role})
            return Response(dict(token=token))
        # Joining and answering increment the durable version without changing
        # the active audience question. Phase/index is a safe host command
        # precondition for Live, avoiding contention with concurrent joins.
        live_precondition = (event.kind == 'live' and a in ('start', 'resolve')
                             and d.get('phase') == s['phase'] and d.get('index') == s['index'])
        valid(d.get('version') == event.version or live_precondition, 'State changed. Refresh before repeating this action.')
        if event.kind == 'quest':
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
                secrets.SystemRandom().shuffle(fresh)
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
            transition(engine.quest_action, s, a, d, now)
        elif event.kind == 'live':
            transition(engine.live_action, s, a, now)
        else:
            valid(s['phase'] != 'finished', 'Results have been published.')
            if a == 'call':
                entry = next((x for x in s['entries'] if x['id'] == d.get('entry')), None)
                valid(entry is not None, 'Choose a contestant.')
                s.update(current=entry['id'], phase='reciting')
            elif a == 'correct_mark':
                require_perm(request.user, 'correct_event')
                entry, judge = d.get('entry'), str(d.get('judge'))
                valid(judge in s['marks'].get(entry, {}), 'Existing mark required.')
                reason = string(d.get('reason'), 500)
                values = d.get('marks')
                valid(isinstance(values, dict) and set(values) == set(s['criteria']), 'Mark every criterion.')
                before = s['marks'][entry][judge]
                s['marks'][entry][judge] = {k: number(v, 0, s['criteria'][k]) for k, v in values.items()}
                persist(event, a, request.user, {'reason': reason, 'before': before, 'after': s['marks'][entry][judge], 'entry': entry, 'judge': judge})
                return Response(valid_event_state(event, 'host'))
            elif a == 'publish':
                valid(len(engine.quran_results(s)) == len(s['entries']), 'All required marks must be saved before publication.')
                s.update(phase='finished', current=None)
            else:
                raise ValidationError('Unknown Quran competition action.')
        persist(event, a, request.user)
        return Response(valid_event_state(event, 'host'))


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


class JoinView(PublicCompetition):
    throttle_classes = [JoinThrottle]

    @transaction.atomic
    def post(self, request):
        valid(isinstance(request.data, dict), 'Send a JSON object.')
        pin = string(request.data.get('pin'), 6)
        label = string(request.data.get('name'), 40)
        event = get_object_or_404(Event.objects.select_for_update(), kind='live', pin=pin)
        s = event.state
        valid(s['phase'] == 'lobby' and len(s['players']) < 300, 'The lobby is closed or full.')
        valid(not any(p['label'].casefold() == label.casefold() for p in s['players'].values()), 'Choose a different nickname.')
        token, access = issue(event, 'player', label=label)
        s['players'][str(access.pk)] = dict(label=label, score=0)
        persist(event, 'join')
        return Response(dict(id=str(event.pk), token=token), status=201)


class PlayView(PublicCompetition):
    def get_access(self, request, event):
        auth = request.headers.get('Authorization', '')
        if not auth.startswith('Bearer ') or len(auth) > 100:
            raise Http404
        return get_object_or_404(Access, event=event, digest=digest(auth[7:]))

    def get(self, request, pk):
        event = get_object_or_404(Event, pk=pk)
        access = self.get_access(request, event)
        if access.role == 'seat' and access.match != event.state['match']:
            raise NotFound('This contestant link has expired.')
        return Response(valid_event_state(event, access.role, access))

    @transaction.atomic
    def post(self, request, pk):
        event = get_object_or_404(Event.objects.select_for_update(), pk=pk)
        access = self.get_access(request, event)
        s = event.state
        d = request.data
        valid(isinstance(d, dict), 'Send a JSON object.')
        now = timezone.now().timestamp()
        a = d.get('action')
        if access.role == 'seat' and event.kind == 'quest':
            valid(access.match == s['match'], 'This contestant link has expired.')
            if a == 'select':
                valid(d.get('version') == event.version, 'The board changed; refresh and select again.')
                transition(engine.quest_select, s, d.get('tile'), access.seat)
            elif a == 'answer':
                valid(d.get('tile') == s['selected'] and d.get('match') == s['match'], 'That question is no longer active.')
                # Response loss can safely be retried for the same locked answer.
                if s['phase'] in ('answer', 'steal_answer') and engine.active_seat(s) == access.seat and s['answer'] == d.get('option'):
                    return Response(valid_event_state(event, 'seat', access))
                transition(engine.quest_submit, s, d.get('option'), access.seat, now)
            else:
                raise ValidationError('Invalid contestant action.')
        elif access.role == 'player' and event.kind == 'live' and a == 'answer':
            valid(d.get('index') == s['index'], 'That question is no longer active.')
            transition(engine.live_answer, s, str(access.pk), d.get('option'), now)
        else:
            raise PermissionDenied('This link cannot change the game.')
        persist(event, a, details={'access': access.pk})
        return Response(valid_event_state(event, access.role, access))
