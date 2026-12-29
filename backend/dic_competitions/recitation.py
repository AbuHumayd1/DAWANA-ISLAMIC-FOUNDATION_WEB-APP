"""DIC recitation rounds. Only compact indices and confirmed judging actions are persisted."""
from bisect import bisect_left
from functools import lru_cache
import json
from pathlib import Path
from secrets import SystemRandom
from time import time

from .engine import require, integer

CATEGORIES = ['1 Juz', '2 Ajzā’', '3 Ajzā’']
CRITERIA = {'Tajweed': 30, 'Fluency': 10, 'Voice': 10}
LEAD_ACTIONS = ('follow', 'self_correction', 'judge_correction', 'undo', 'complete_question')
rng = SystemRandom()
# quran-meta 7.1.0 and the bundled layout place these on opposite sides of a juz boundary.
EXCLUDED = {'3:92', '9:93'}
AUTO_TRACKING_LEASE_SECONDS = 120


@lru_cache(maxsize=1)
def verses():
    return json.loads((Path(__file__).parent / 'hafs' / 'verses.json').read_text(encoding='utf-8'))


@lru_cache(maxsize=60)
def candidates(juz, size):
    rows = verses()
    choices = []
    for first, (part, key, _, lines) in enumerate(rows):
        if part != juz:
            continue
        begin = lines[0][0]
        end = begin + size - 1
        for last in range(first, len(rows)):
            n, ref, _, groups = rows[last]
            if ref in EXCLUDED or n != juz or key.split(':')[0] != ref.split(':')[0] or groups[-1][0] > end:
                break
            if groups[-1][0] == end:
                choices.append((first, last, begin, end))
    return tuple(choices)


REGIONS = ('beginning', 'middle', 'end', 'anywhere')


@lru_cache(maxsize=30)
def juz_line_bounds(juz):
    groups = [groups for part, _, _, groups in verses() if part == juz]
    return groups[0][0][0], groups[-1][-1][0]


def window_region(juz, left, right):
    start, end = juz_line_bounds(juz)
    length = end - start + 1
    first = (left - start) * 3 // length
    last = (right - start) * 3 // length
    return REGIONS[first] if first == last else None


def sample_passages(pool, count, *, juz=None, regions=None):
    """Randomly reconstruct a feasible interval schedule without exponential retries."""
    regions = ['anywhere'] * count if regions is None else regions
    # Each branch of the reconstruction preserves the complete interval schedule.
    # Equal-end candidates are shuffled so overlapping starts stay selectable.
    choices = sorted(rng.sample(list(pool), len(pool)), key=lambda q: q[3])
    ends = [q[3] for q in choices]
    predecessors = [bisect_left(ends, q[2], hi=i) for i, q in enumerate(choices)]
    labels = [window_region(juz, q[2], q[3]) if juz else None for q in choices]
    target = tuple(regions.count(region) for region in REGIONS)
    zero = (0,) * len(REGIONS)
    feasible = [{zero}]
    for i, label in enumerate(labels):
        found = feasible[-1].copy()
        eligible = [3] if label is None else [3, REGIONS.index(label)]
        for state in feasible[predecessors[i]]:
            for k in eligible:
                if state[k] < target[k]:
                    found.add(tuple(x + (j == k) for j, x in enumerate(state)))
        feasible.append(found)
    if target not in feasible[-1]:
        return None
    deck = []
    i, state = len(choices), target
    while state != zero:
        moves = []
        if state in feasible[i-1]:
            moves.append((i-1, state, None))
        label = labels[i-1]
        for k in ([3] if label is None else [3, REGIONS.index(label)]):
            if state[k]:
                prior = tuple(x - (j == k) for j, x in enumerate(state))
                if prior in feasible[predecessors[i-1]]:
                    moves.append((predecessors[i-1], prior, list(choices[i-1][:2])))
        i, state, selected = rng.choice(moves)
        if selected is not None:
            deck.append(selected)
    return deck


def passage_bounds(pair):
    data = verses()
    return data[pair[0]][3][0][0], data[pair[1]][3][-1][0]


def set_distribution(s, category, regions):
    """Configure the per-Juz regional quota for a category before its first allocation."""
    require(category in CATEGORIES, 'Choose a valid recitation category.')
    count = (4, 3, 2)[CATEGORIES.index(category)]
    require(isinstance(regions, list) and len(regions) == count
            and all(region in REGIONS for region in regions),
            f'Specify {count} valid passage regions per Juz.')
    require(s.get('registration') and not any(e['category'] == category for e in s['entries']),
            'Distribution cannot change after questions have been allocated in this category.')
    s.setdefault('passage_distribution', {})[category] = list(regions)


def draw(parts, *, reserved=(), distribution=None):
    require(isinstance(parts, list) and 1 <= len(parts) <= 3, 'Select one, two or three ajzā’.')
    for part in parts:
        integer(part, 1, 30)
    require(len(set(parts)) == len(parts), 'Select different ajzā’.')
    count = {1:4, 2:3, 3:2}[len(parts)]
    questions = []
    used = [passage_bounds(pair) for pair in reserved]
    for part in sorted(parts):
        pool = [q for q in candidates(part, 10 if len(parts)==1 else 15)
                if all(right < q[2] or left > q[3] for left, right in used)]
        group = sample_passages(pool, count, juz=part, regions=distribution)
        require(group is not None,
                f'Juz {part} has insufficient distinct passages for this allocation; '
                'choose other memorised ajzā’ or review the category distribution.')
        questions.extend(group)
        used.extend(passage_bounds(pair) for pair in group)
    rng.shuffle(questions)
    return questions


def passage(pair):
    first,last = pair
    data = verses()
    rows = {}
    ayah_starts = []
    offset = 0
    for _,reference,_,lines in data[first:last+1]:
        ayah_starts.append([offset, reference])
        for index,words in lines:
            rows.setdefault(index, []).extend(words)
            offset += len(words)
    return dict(start=data[first][1], end=data[last][1], lines=list(rows.values()),
                ayah_starts=ayah_starts)


def microphone_rehearsal_passage():
    # A fixed, familiar public surah, generated from the same verified Hafs
    # source. Never inspect an Event, contestant, or allocated question deck.
    data = verses()
    references = [f'1:{n}' for n in range(1, 8)]
    require([row[1] for row in data[:7]] == references,
            'The verified rehearsal passage is unavailable.')
    return passage((0, 6))


def setup(judges):
    return dict(guided=True, registration=True, phase='ready', paused=False, deadline=None,
                categories=CATEGORIES, criteria=CRITERIA, judges=len(judges), judge_ids=judges,
                entries=[], marks={}, current=None, decks={}, rounds={})


def register(s, pid, name, parts):
    require(s['registration'], 'Registration has closed.')
    existing = next((e for e in s['entries'] if e['id']==pid), None)
    require(existing or len(s['entries'])<300, 'Registration is full.')
    same_parts = existing and isinstance(parts, list) and all(type(part) is int for part in parts) and sorted(parts) == existing['parts']
    if not same_parts:
        reserved = (pair for other, deck in s['decks'].items() if other != pid for pair in deck)
        category = CATEGORIES[len(parts)-1] if isinstance(parts, list) and 1 <= len(parts) <= 3 else None
        distribution = s.get('passage_distribution', {}).get(category)
        deck = draw(parts, reserved=reserved, distribution=distribution)
    entry = dict(id=pid, name=name, parts=sorted(parts), category=CATEGORIES[len(parts)-1])
    if existing:
        existing.update(entry)
    else:
        s['entries'].append(entry)
    if not same_parts:
        s['decks'][pid] = deck
        s['rounds'][pid] = []


def validate_decks(s):
    """Verify persisted assignments before a new live session uses them."""
    intervals = []
    for entry in s['entries']:
        parts = entry.get('parts', [])
        size = 10 if len(parts) == 1 else 15
        count = {1: 4, 2: 3, 3: 2}.get(len(parts))
        deck = s['decks'].get(entry['id'], [])
        require(count is not None and len(deck) == count * len(parts),
                'A contestant is missing the required passage allocation.')
        expected = {juz: {q[:2] for q in candidates(juz, size)} for juz in parts}
        actual = dict.fromkeys(parts, 0)
        for first, last in deck:
            juz = verses()[first][0]
            require((first, last) in expected.get(juz, ()),
                    'A stored passage does not match its category or selected Juz.')
            actual[juz] += 1
            intervals.append(passage_bounds((first, last)))
        require(all(x == count for x in actual.values()), 'A contestant has an incomplete Juz allocation.')
    intervals.sort()
    require(all(a[1] < b[0] for a, b in zip(intervals, intervals[1:])),
            'Stored passages overlap. Review affected allocations before starting the competition.')


def ready_to_mark(s, pid):
    rounds = s['rounds'][pid]
    return bool(rounds) and (len(rounds)==len(s['decks'][pid]) or
                             pid in s.get('early_finished', {})) and all(r['closed'] for r in rounds)


def all_questions_saved(s, pid):
    if s.get('earned'):
        return bool(s['rounds'][pid]) and all(r['closed'] for r in s['rounds'][pid])
    return bool(s['rounds'][pid]) and all(
        r['closed'] and set(r.get('submissions', {})) == set(map(str, s['judge_ids']))
        for r in s['rounds'][pid]
    )


def can_finish_early(s, pid):
    return bool(pid and s.get('question_scoring') and s['phase'] == 'reciting' and
                not s.get('paused') and not s['marks'].get(pid) and
                pid not in s.get('early_finished', {}) and
                0 < len(s['rounds'][pid]) < len(s['decks'][pid]) and
                all_questions_saved(s, pid))


def finish_contestant_early(s, pid):
    require(pid and pid == s.get('current'), 'The contestant changed.')
    if pid in s.get('early_finished', {}):
        return False
    require(can_finish_early(s, pid),
            'Finish the passage and wait for all assigned judges to save their marks first.')
    s.setdefault('early_finished', {})[pid] = len(s['rounds'][pid])
    s['selected_slot'] = None
    # Make the final independent submissions explicit, including older live
    # sessions whose normal full-deck aggregation was automatic.
    required = s.setdefault('assessment_required', [])
    if pid not in required:
        required.append(pid)
    s['results_finalized'] = False
    return True


def remaining_units(r, count):
    return max(0, 50 - count*sum(e['cost'] for e in r['actions']))


def memory_units(s, pid):
    count = len(s['decks'][pid])
    return sum(remaining_units(r,count) for r in s['rounds'][pid])


def apply(s, action, d):
    require(not s.get('paused') and s['phase']!='finished', 'Session is not active.')
    pid = s['current']
    if action in ('call','absent','restore'):
        target = d.get('entry')
        require(isinstance(target,str) and target in s['decks'], 'Choose a registered contestant.')
        absent = s.setdefault('absent', [])
        if action == 'restore':
            require(target in absent, 'This contestant is already on the list.')
            absent.remove(target)
            return
        require(target not in absent, 'Restore this contestant first.')
        if action == 'absent':
            require(pid == target and not s['rounds'][target] and not s['marks'].get(target),
                    'Only the called contestant can be marked absent before the first question.')
            absent.append(target)
            s['current'] = None
            return
        require(not pid or (s.get('earned') and ready_to_mark(s, pid)) or len(s['marks'].get(pid,{}))==s['judges'], 'Finish scoring this contestant first.')
        require(not s['rounds'][target], 'This contestant has already competed.')
        s.update(current=target, phase='reciting', registration=False)
        return
    require(pid and pid==d.get('entry') and not s['marks'].get(pid), 'This turn is locked.')
    rounds = s['rounds'][pid]
    if action == 'pick':
        index = integer(d.get('slot'), 0, len(s['decks'][pid])-1)
        require(not rounds or rounds[-1]['closed'], 'Finish the current question.')
        require(not any(r['slot']==index for r in rounds), 'Choose an unused number.')
        rounds.append(dict(slot=index,actions=[],cursor=0,closed=False))
        return
    require(bool(rounds), 'Choose a question first.')
    r = rounds[-1]
    if action == 'undo':
        require(bool(r['actions']), 'Nothing to undo.')
        r['actions'].pop()
        r['closed'] = False
        return
    require(not r['closed'], 'Question already closed.')
    if action == 'follow':
        lines = passage(s['decks'][pid][r['slot']])['lines']
        r['cursor'] = integer(d.get('cursor'),0,sum(map(len,lines))-1)
        return
    cost = {'complete_question':0,'self_correction':1,'judge_correction':2}[action]
    if cost and 'cursor' in d:
        lines = passage(s['decks'][pid][r['slot']])['lines']
        r['cursor'] = integer(d['cursor'], 0, sum(map(len, lines))-1)
    r['actions'].append(dict(cost=cost,cursor=r['cursor']))
    r['closed'] = not cost or sum(e['cost']==2 for e in r['actions'])==3


def tracking_state(r):
    # Never project a microphone session reference or actor. The reading
    # position is a separate channel from scoring.
    current = r.get('tracking', {})
    result = dict(position=current.get('position', 0), paused=current.get('paused', False),
                  revision=current.get('revision', 0))
    if current.get('mode') == 'automatic' and current.get('lease_until', 0) > time():
        result.update(mode='automatic', epoch=current['epoch'])
    return result


def apply_tracking(s, d, actor=None):
    pid = s.get('current')
    require(s.get('guided') and s['phase'] == 'reciting' and not s.get('paused') and
            pid and pid == d.get('entry') and s['rounds'][pid], 'No active passage.')
    r = s['rounds'][pid][-1]
    require(type(d.get('slot')) is int and d['slot'] == r['slot'] and not r['closed'],
            'The question changed or closed.')
    current = tracking_state(r)
    raw = r.get('tracking', {})
    revision = d.get('tracking_revision')
    require(type(revision) is int and revision == current['revision'],
            'The reading position changed. Check the current passage.')
    mode = d.get('mode')
    require(mode in ('move', 'pause', 'resume', 'manual', 'start_auto', 'auto_move', 'auto_relocalize', 'stop_auto'),
            'Choose a tracking action.')
    # Local recognition sends only a bounded word index, never speech or text.
    if mode in ('start_auto', 'auto_move', 'auto_relocalize', 'stop_auto'):
        require(s.get('automatic_tracking_enabled') is True, 'The host has disabled automatic tracking. Use manual tracking.')
        require(set(d) <= {'action', 'version', 'phase', 'index', 'generation', 'entry',
                           'slot', 'tracking_revision', 'mode', 'position', 'session', 'relocalized_from'},
                'Send a reading position only.')
        session = d.get('session')
        require(actor is not None and isinstance(session, str) and len(session) == 36 and
                session.isascii() and all(c in '0123456789abcdef-' for c in session),
                'Invalid automatic tracking session.')
        require(not current['paused'], 'Resume tracking first.')
        if mode == 'start_auto':
            require(current.get('mode') != 'automatic', 'An automatic writer is already active. Take over manually first.')
            current.update(mode='automatic', epoch=revision + 1, session=session, actor=str(actor),
                           lease_until=time()+AUTO_TRACKING_LEASE_SECONDS)
        else:
            require(current.get('mode') == 'automatic' and raw.get('session') == session and
                    raw.get('actor') == str(actor), 'Automatic tracking expired, stopped or was taken over.')
            if mode == 'stop_auto':
                current.pop('mode')
                current.pop('epoch')
            else:
                lines = passage(s['decks'][pid][r['slot']])['lines']
                position = integer(d.get('position'), 0, sum(map(len, lines))-1)
                if mode == 'auto_relocalize':
                    # Only the active host writer may assert a relocation from
                    # this exact authoritative word. The client matches actual
                    # acoustic evidence; the server never accepts audio or
                    # alters any judge's marks.
                    require(type(d.get('relocalized_from')) is int and
                            d['relocalized_from'] == current['position'],
                            'The reading position changed. Confirm the passage again.')
                else:
                    require(-8 <= position-current['position'] <= 16,
                            'Automatic position is too far away. Use manual tracking.')
                if position == current['position']:
                    return False
                current.update(position=position, session=session, actor=str(actor),
                               lease_until=time()+AUTO_TRACKING_LEASE_SECONDS)
    else:
        # Any manual move, pause or takeover revokes the automatic writer.
        current.pop('mode', None)
        current.pop('epoch', None)
        if mode == 'move':
            require(not current['paused'], 'Resume tracking first.')
            lines = passage(s['decks'][pid][r['slot']])['lines']
            current['position'] = integer(d.get('position'), 0, sum(map(len, lines))-1)
        elif mode in ('pause', 'resume'):
            current['paused'] = mode == 'pause'
    current['revision'] += 1
    r['tracking'] = current
    return True


def revoke_automatic_tracking(s):
    # End/pause revokes any old microphone writer, even if a judge later
    # reopens the passage by undoing an intervention.
    pid = s.get('current')
    rounds = s.get('rounds', {}).get(pid, [])
    if not rounds:
        return
    r = rounds[-1]
    current = tracking_state(r)
    if r.get('tracking', {}).get('mode') == 'automatic':
        current.pop('mode', None)
        current.pop('epoch', None)
        current['revision'] += 1
        r['tracking'] = current


def configure_automatic_tracking(s, enabled):
    require(s.get('guided') and s.get('question_scoring') and
            s.get('phase') in ('ready', 'reciting') and type(enabled) is bool,
            'Choose an automatic tracking preference for an active Hifz competition.')
    if s.get('automatic_tracking_enabled', False) is enabled:
        return False
    if not enabled:
        revoke_automatic_tracking(s)
    s['automatic_tracking_enabled'] = enabled
    return True


def project(s, role):
    private = role in ('host','judge')
    pid = s['current']
    out = dict(guided=True)
    if role == 'host':
        out['absent'] = s.get('absent', [])
    if private:
        out['automatic_tracking_enabled'] = s.get('automatic_tracking_enabled') is True
        out['registration'] = s['registration']
        out['lead_id'] = next(iter(s['judge_ids']), None)
        out['scored'] = {k:len(v) for k,v in s['marks'].items()}
    if not pid or s['phase']=='finished':
        return out
    rounds = s['rounds'][pid]
    count = len(s['decks'][pid])
    out.update(count=count,used=[r['slot'] for r in rounds],ready_to_mark=ready_to_mark(s,pid))
    if rounds:
        r = rounds[-1]
        out.update(closed=r['closed'],cursor=r['cursor'],slot=r['slot'],
                   passage=passage(s['decks'][pid][r['slot']]),
                   errors=[e['cursor'] for e in r['actions'] if e['cost']])
        if not r['closed'] and role in ('host', 'judge', 'display'):
            out['tracking'] = tracking_state(r)
        if private:
            out.update(interventions=sum(e['cost']==2 for e in r['actions']),
                       self_corrections=sum(e['cost']==1 for e in r['actions']),
                       can_undo=bool(r['actions']) and not s['marks'].get(pid),
                       memory=round(memory_units(s,pid)/count,2),
                       question_marks=round(remaining_units(r,count)/count,2))
        if role == 'judge' and r.get('private_scoring'):
            for key in ('errors', 'cursor', 'can_undo', 'memory', 'question_marks'):
                out.pop(key, None)
    return out


DEDUCTIONS = {
    'hesitation': 0.5, 'self_correction': 1, 'judge_correction': 2,
    'minor_tajweed': 1, 'major_tajweed': 2,
}
MEMORY_ACTIONS = ('self_correction', 'judge_correction')
LIVE_JUDGE_ACTIONS = ('mark_question', 'undo_question', 'submit_question', 'submit_assessment', 'official_intervention', 'official_undo')


def configure_deductions(s, values):
    require(isinstance(values, dict) and set(values) == set(DEDUCTIONS), 'Set every deduction.')
    require(all(type(v) in (int, float) and 0.5 <= v <= 10 and v * 2 == int(v * 2)
                for v in values.values()), 'Use half-mark increments between 0.5 and 10.')
    s['deductions'] = values.copy()


def choose_question(s, pid, slot):
    require(s['current'] == pid and not s.get('paused') and s['phase'] == 'reciting',
            'No active contestant.')
    require(pid not in s.get('early_finished', {}), 'This contestant’s question round has ended.')
    slot = integer(slot, 0, len(s['decks'][pid])-1)
    rounds = s['rounds'][pid]
    if s.get('selected_slot') == slot or (rounds and rounds[-1]['slot'] == slot and not rounds[-1]['closed']):
        return False
    require(s.get('selected_slot') is None, 'A question has already been selected.')
    require(not rounds or all_questions_saved(s, pid),
            'Wait for all judges to submit this question.')
    require(not any(r['slot'] == slot for r in rounds), 'Choose an unused number.')
    s['selected_slot'] = slot
    return True


def open_selection(s, d):
    pid = s['current']
    require(pid and pid == d.get('entry'), 'The contestant changed.')
    require(pid not in s.get('early_finished', {}), 'This contestant’s question round has ended.')
    slot = s.get('selected_slot')
    require(slot is not None, 'Wait for the contestant to select a question.')
    apply(s, 'pick', {'entry': pid, 'slot': slot})
    s['rounds'][pid][-1].update(submissions={}, private_actions={}, retired={}, private_scoring=True)
    s['selected_slot'] = None


def live_scores(s, r, judge):
    marks = 50 / len(s['decks'][s['current']])
    personal = r['private_actions'].get(judge, [])
    # Existing opened passages retain their recorded shared assessments.
    # New passages tally each judge's own memory marks independently. Explicit
    # official interventions still deduct across the panel, as before; overlap
    # with the very same private incident is counted once at the higher cost.
    memory = sum(a['cost'] for a in r['actions'])
    if r.get('private_scoring'):
        incidents = {(a['cursor'], a.get('occurrence', 1)): a['cost'] for a in r['actions']}
        for a in personal:
            if a['kind'] in MEMORY_ACTIONS:
                key = (a['cursor'], a.get('occurrence', 1))
                incidents[key] = max(incidents.get(key, 0), a['cost'])
        memory = sum(incidents.values())
    return {
        'Memorisation': round(max(0, marks - memory), 6),
        'Tajweed': round(max(0, 30 - sum(a['cost'] for a in personal if a['kind'].endswith('_tajweed'))), 6),
        'Fluency': round(max(0, 10 - sum(a['cost'] for a in personal if a['kind'] == 'hesitation')), 6),
    }


def official_interventions(r):
    return sum(a.get('kind') == 'judge_correction' for a in r['actions'])


def aggregate_assessment(s, pid, judge):
    rounds = s['rounds'][pid]
    panel = {
        criterion: sum(row['submissions'][judge] if criterion == 'Voice'
                       else live_scores(s, row, judge)[criterion] for row in rounds) / len(rounds)
        for criterion in CRITERIA
    }
    if pid in s.get('early_finished', {}):
        # Only actual assessed passages contribute. Convert their earned
        # memorisation fraction to the usual /50 scale for a /100 result;
        # never assign marks or deductions to unopened passages.
        assessed_max = 50 * len(rounds) / len(s['decks'][pid])
        earned = sum(live_scores(s, row, judge)['Memorisation'] for row in rounds)
        panel['Memorisation'] = min(50, round(earned / assessed_max * 50, 6))
    elif any(row.get('private_scoring') for row in rounds):
        panel['Memorisation'] = min(50, round(sum(
            live_scores(s, row, judge)['Memorisation'] for row in rounds), 6))
    return panel


def review_assessment(s, pid, judge):
    rounds = s['rounds'][pid]
    if not ready_to_mark(s, pid) or not all(judge in r.get('submissions', {}) for r in rounds):
        return None
    return aggregate_assessment(s, pid, judge)


def apply_live_judge(s, action, d, uid):
    pid = s['current']
    require(pid and pid == d.get('entry') and s['rounds'][pid], 'No active passage.')
    r = s['rounds'][pid][-1]
    who = str(uid)
    if action == 'submit_assessment':
        already = s['marks'].get(pid, {}).get(who)
        if already is not None:
            return False
        assessment = review_assessment(s, pid, who)
        require(assessment is not None, 'Finish and save every question before submitting your assessment.')
        s['marks'].setdefault(pid, {})[who] = assessment
        return True
    require(type(d.get('slot')) is int and d['slot'] == r['slot'], 'The question changed.')
    own = r['private_actions'].setdefault(who, [])
    if action == 'submit_question':
        v = d.get('voice')
        require(type(v) in (int, float) and 0 <= v <= 10 and v * 2 == int(v * 2),
                'Voice must be between 0 and 10 in half-mark increments.')
        if who in r['submissions']:
            require(r['submissions'][who] == v, 'Marks are locked; request an audited correction.')
            return False
        require(r['closed'], 'Finish the passage before submitting.')
        r['submissions'][who] = v
        rounds = s['rounds'][pid]
        # Already-open historical recitations retain their original automatic
        # aggregation. New calls require each judge to explicitly submit.
        if (pid not in s.get('assessment_required', []) and len(rounds) == len(s['decks'][pid])
                and len(r['submissions']) == s['judges']):
            s['marks'][pid] = {judge: aggregate_assessment(s, pid, judge)
                               for judge in map(str, s['judge_ids'])}
        return True
    if action == 'complete_question':
        require(not r.get('private_scoring') or uid == next(iter(s.get('judge_ids', [])), None),
                'Only the lead judge may finish the passage.')
        if r['closed']:
            return False
        r.update(closed=True, close_reason='manual')
        return True
    if r.get('private_scoring'):
        return apply_private_mark(s, r, action, d, uid)
    if action == 'official_intervention':
        action = 'mark_question'
    elif action == 'official_undo':
        action = 'undo_question'
    identifier = d.get('action_id')
    require(isinstance(identifier, str) and 16 <= len(identifier) <= 80 and
            identifier.isascii() and all(c.isalnum() or c in '-_' for c in identifier),
            'Invalid marking reference.')
    retired = r['retired'].setdefault(who, [])
    shared_retired = r['retired'].setdefault('shared', [])
    official = r['actions']
    current = next((a for a in own + official if a['id'] == identifier), None)
    if identifier in retired or identifier in shared_retired:
        return False
    if action == 'mark_question' and current:
        require(current['kind'] == d.get('kind') and current.get('cursor') == d.get('cursor') and
                current.get('occurrence', 1) == d.get('occurrence', 1),
                'Marking reference is already used.')
        return False
    require(who not in r['submissions'], 'Marks have already been submitted.')
    if action == 'undo_question':
        require(current is not None, 'Unknown mark.')
        if current in official:
            require(not r['submissions'], 'Use an audited correction after any judge submits.')
            official.remove(current)
            shared_retired.append(identifier)
            # Delayed retries for the removed mistake must not add it again.
            r['mark_generation'] = r.get('mark_generation', 0) + 1
            r['cursor'] = next((a['cursor'] for a in reversed(official) if a.get('cursor') is not None), 0)
            if r.get('close_reason') == 'interventions' and official_interventions(r) < 3:
                r.update(closed=False, close_reason=None)
        else:
            own.remove(current)
            retired.append(identifier)
        return True
    require(action == 'mark_question', 'Unknown judging action.')
    kind = d.get('kind')
    require(isinstance(kind, str) and kind in DEDUCTIONS, 'Unknown deduction.')
    cursor = d.get('cursor')
    shared = kind in MEMORY_ACTIONS
    occurrence = 1
    if shared or cursor is not None:
        lines = passage(s['decks'][pid][r['slot']])['lines']
        integer(cursor, 0, sum(map(len, lines))-1)
    if shared:
        occurrence = integer(d.get('occurrence', 1), 1, 20)
        generation = d.get('generation', 0)
        require(type(generation) is int and generation == r.get('mark_generation', 0),
                'A mistake was undone. Check the current passage and record it again if needed.')
        # The word and occurrence identify an incident even across devices.
        # Respond successfully to a second record of the same incident, even
        # if the first record closed the passage. A conflicting classification
        # needs Undo and an explicit reclassification, not a second deduction.
        existing = next((a for a in official if a.get('cursor') == cursor and
                         a.get('occurrence', 1) == occurrence), None)
        if existing:
            require(existing['kind'] == kind, 'This mistake already has a different deduction.')
            return False
        if occurrence > 1:
            require(any(a.get('cursor') == cursor and a.get('occurrence', 1) == occurrence - 1
                        for a in official), 'Record the previous mistake at this word first.')
    require(not r['closed'], 'The passage is closed.')
    require(len(own) + len(official) + len(retired) + len(shared_retired) < 160,
            'Marking limit reached for this passage.')
    target = official if shared else own
    seq = r.get('mark_sequence', 0) + 1
    r['mark_sequence'] = seq
    target.append(dict(id=identifier, kind=kind, cost=s.get('deductions', DEDUCTIONS)[kind],
                       cursor=cursor, occurrence=occurrence, sequence=seq))
    if shared:
        r['cursor'] = cursor
    if official_interventions(r) >= 3:
        r.update(closed=True, close_reason='interventions')
    return True


def apply_private_mark(s, r, action, d, uid):
    """Use separate private and official namespaces. The event row lock in
    EventView is the transaction boundary for retries and concurrent judges."""
    who = str(uid)
    own = r['private_actions'].setdefault(who, [])
    official = action in ('official_intervention', 'official_undo')
    require(not official or uid == next(iter(s.get('judge_ids', [])), None),
            'Only the lead judge may record an official intervention.')
    target = r['actions'] if official else own
    retired = r['retired'].setdefault('shared' if official else who, [])
    identifier = d.get('action_id')
    require(isinstance(identifier, str) and 16 <= len(identifier) <= 80 and
            identifier.isascii() and all(c.isalnum() or c in '-_' for c in identifier),
            'Invalid marking reference.')
    if identifier in retired:
        return False
    current = next((a for a in target if a['id'] == identifier), None)
    undo = action in ('undo_question', 'official_undo')
    kind = d.get('kind', 'judge_correction' if official else None)
    cursor = d.get('cursor')
    occurrence = d.get('occurrence', 1)
    if current and not undo:
        require(current['kind'] == kind and current.get('cursor') == cursor and
                current.get('occurrence', 1) == occurrence, 'Marking reference is already used.')
        return False
    require(who not in r['submissions'], 'Marks have already been submitted.')
    if undo:
        require(current is not None, 'Unknown mark.')
        if official:
            require(not r['submissions'], 'Use an audited correction after any judge submits.')
        target.remove(current)
        retired.append(identifier)
        if official:
            r['mark_generation'] = r.get('mark_generation', 0) + 1
            if r.get('close_reason') == 'interventions' and official_interventions(r) < 3:
                r.update(closed=False, close_reason=None)
        return True
    require(action in ('mark_question', 'official_intervention'), 'Unknown judging action.')
    require(isinstance(kind, str) and kind in DEDUCTIONS, 'Unknown deduction.')
    require(not official or kind in MEMORY_ACTIONS, 'Only recitation corrections are official interventions.')
    if kind in MEMORY_ACTIONS or cursor is not None:
        lines = passage(s['decks'][s['current']][r['slot']])['lines']
        integer(cursor, 0, sum(map(len, lines))-1)
    if kind in MEMORY_ACTIONS:
        occurrence = integer(occurrence, 1, 20)
        if official:
            generation = d.get('generation', 0)
            require(type(generation) is int and generation == r.get('mark_generation', 0),
                    'An intervention was undone. Check the current passage.')
        existing = next((a for a in target if a['kind'] in MEMORY_ACTIONS and
                         a.get('cursor') == cursor and a.get('occurrence', 1) == occurrence), None)
        if existing:
            require(existing['kind'] == kind, 'This mistake already has a different deduction.')
            return False
        if occurrence > 1:
            require(any(a['kind'] in MEMORY_ACTIONS and a.get('cursor') == cursor and
                        a.get('occurrence', 1) == occurrence - 1 for a in target),
                    'Record the previous mistake at this word first.')
    else:
        occurrence = 1
    require(not r['closed'], 'The passage is closed.')
    require(len(target) + len(retired) < 160, 'Marking limit reached for this passage.')
    seq = len(target) + len(retired) + 1
    target.append(dict(id=identifier, kind=kind, cost=s.get('deductions', DEDUCTIONS)[kind],
                       cursor=cursor, occurrence=occurrence, sequence=seq))
    if official and official_interventions(r) >= 3:
        r.update(closed=True, close_reason='interventions')
    return True


def private_assessment(s, r, key):
    private = r.get('private_scoring', False)
    personal = r['private_actions'].get(key, [])
    actions = sorted(personal if private else personal + r['actions'], key=lambda a: a.get('sequence', 0))
    submitted = key in r['submissions']
    eligible = [] if submitted else (personal if private or r['submissions'] else actions)
    info = dict(actions=actions, scores=live_scores(s, r, key), submitted=submitted,
                voice=r['submissions'].get(key), generation=r.get('mark_generation', 0),
                undo_action_id=eligible[-1]['id'] if eligible else None)
    if private and key == str(next(iter(s.get('judge_ids', [])), None)):
        info['official_undo_action_id'] = r['actions'][-1]['id'] if r['actions'] and not r['submissions'] else None
        info['official_actions'] = list(r['actions'])
    return info


def live_projection(s, role, *, judge=None):
    pid = s.get('current')
    info = dict(question_scoring=True)
    if role == 'host':
        info['distribution'] = s.get('passage_distribution', {})
    if role in ('host', 'judge'):
        info['deductions'] = s.get('deductions', DEDUCTIONS)
    if not pid or s['phase'] == 'finished':
        return info
    rounds = s['rounds'][pid]
    if role in ('host', 'judge', 'participant'):
        info.update(selected_slot=s.get('selected_slot'),
                    answered_count=sum(row['closed'] for row in rounds),
                    early_finished=pid in s.get('early_finished', {}),
                    can_select=pid not in s.get('early_finished', {}) and
                    not s.get('paused') and (not rounds or all_questions_saved(s, pid)) and
                    len(rounds) < len(s['decks'][pid]))
    if role == 'host':
        info['can_finish_early'] = can_finish_early(s, pid)
    if not rounds:
        return info
    r = rounds[-1]
    if role in ('host', 'judge'):
        info.update(interventions=official_interventions(r),
                    self_corrections=sum(a['kind'] == 'self_correction' for a in r['actions']),
                    question_submissions=len(r['submissions']))
    if s.get('earned'):
        info.update(round_seconds=r['seconds'], warning=r['warning'], urgent=r['urgent'])
        if role == 'participant':
            info['mic_epoch'] = r['revision']
        if role in ('host','judge'):
            info.update(round_id=r['revision'], control_version=r.get('control_version',0), close_reason=r.get('close_reason'))
        if role == 'host':
            info.update(assessment_submissions=list(s['marks'].get(pid, {})),
                        judge_submissions=list(r['submissions']))
            from .earned import scores
            info['judge_assessments'] = {k:dict(scores=scores(r,r['sheets'][k])) for k in r['submissions']}
        return info
    if role == 'host':
        info['assessment_submissions'] = list(s['marks'].get(pid, {}))
        info['assessment_complete'] = [str(uid) for uid in s['judge_ids']
                                       if review_assessment(s, pid, str(uid)) is not None]
        info['judge_submissions'] = list(r['submissions'])
        info['judge_assessments'] = {str(uid): private_assessment(s, r, str(uid)) for uid in s['judge_ids']}
    if role in ('host', 'judge'):
        info['private_scoring'] = bool(r.get('private_scoring'))
    if judge is not None:
        key = str(judge)
        info['my_question'] = private_assessment(s, r, key)
        info['my_assessment'] = review_assessment(s, pid, key)
        info['my_assessment_submitted'] = key in s['marks'].get(pid, {})
        info['my_review'] = [
            dict(number=row['slot'] + 1, **live_scores(s, row, key),
                 Voice=row['submissions'][key])
            for row in rounds if key in row.get('submissions', {})
        ]
        if role == 'judge' and r.get('private_scoring'):
            info['errors'] = [a['cursor'] for a in r['private_actions'].get(key, []) if a.get('cursor') is not None]
            info['question_marks'] = info['my_question']['scores']['Memorisation']
            info.pop('memory', None)
    return info
