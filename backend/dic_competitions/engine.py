"""Pure server-side transitions. A caller must lock the Event row before mutation."""
from copy import deepcopy
import secrets
import re


class RuleError(ValueError):
    pass


def require(condition, message):
    if not condition:
        raise RuleError(message)


def integer(value, low, high):
    require(type(value) is int and low <= value <= high, f'Enter a whole number from {low} to {high}.')
    return value


def start_clock(state, seconds, now):
    state['deadline'] = now + seconds


def pause(state, now):
    require(not state.get('paused') and state['phase'] != 'finished', 'Cannot pause now.')
    state['remaining'] = max(0, state['deadline'] - now) if state.get('deadline') is not None else None
    state['deadline'] = None
    state['paused'] = True


def resume(state, now):
    require(state.get('paused'), 'Not paused.')
    state['paused'] = False
    remaining = state.pop('remaining', None)
    state['deadline'] = now + remaining if remaining is not None else None


def balanced_deck(bank, rng):
    # Interleave shuffled subject/difficulty groups; assignments persist in the
    # event, and no question is used twice. Empty metadata is its own group.
    groups = {}
    for question in bank:
        groups.setdefault((question.get('difficulty', ''), question.get('subject', '')), []).append(question)
    for group in groups.values():
        rng.shuffle(group)
    result = []
    while groups:
        keys = list(groups)
        rng.shuffle(keys)
        for key in keys:
            result.append(groups[key].pop())
            if not groups[key]:
                del groups[key]
    return result


def quest_rotation_deck(bank, usage, rng, previous=()):
    """Prefer less-exposed questions, then older exposures; randomise equal ranks."""
    previous = set(previous)
    buckets = {}
    for question in bank:
        count, last = usage.get(str(question['id']), (0, 0))
        buckets.setdefault((count, last, question['id'] in previous), []).append(question)
    return [question for rank in sorted(buckets)
            for question in balanced_deck(buckets[rank], rng)]


def quest_exposures(state, fallback_time):
    """Actual displayed questions, including unresolved ones; not allocated decks."""
    used = dict(state.get('quest_usage_archive', {}))
    ids = {str(row['question']) for history in state.get('match_history', []) + [state.get('history', [])]
           for row in history}
    ids.update(str(state['board'][tile]['id']) for tile in state.get('used', [])
               if 0 <= tile < len(state.get('board', [])))
    times = state.get('quest_presented_at', {})
    ids.update(times)
    for key in ids:
        count, last = used.get(key, (0, 0))
        used[key] = [count + 1, max(last, times.get(key, fallback_time))]
    return used


def refresh_quest_general(state, pool, usage, rng):
    """Reallocate only unopened fixtures; preserve each fixture's camp/tie slots."""
    if state['phase'] not in ('board', 'between') or state.get('paused') or state.get('used') or state.get('history') or state.get('selected') is not None or any(state['scores']):
        return False
    bank = state['bank']
    spans = fixture_spans(state)
    if not spans or spans[-1][1] != len(bank):
        return False
    frozen = set(completed_fixtures(state))
    eligible = [q for q in pool if not q.get('camp')]
    frozen_ids = {q['id'] for fixture, (start, end) in enumerate(spans)
                  if fixture in frozen for q in bank[start:end]}
    eligible = [q for q in eligible if q['id'] not in frozen_ids]
    slots = [i for fixture, (start, end) in enumerate(spans) if fixture not in frozen
             for i in range(start, end) if not bank[i].get('camp')]
    if not slots or len(eligible) < len(slots):
        return False
    existing = {bank[i]['id'] for i in slots}
    # Reuse the same allocation until the approved pool changes; a previously
    # frozen fixture becoming completed alone must not cause a re-draw.
    full_signature = ','.join(map(str, sorted(q['id'] for q in pool if not q.get('camp'))))
    if state.get('quest_general_pool') == full_signature:
        return False
    if not {q['id'] for q in eligible} - existing:
        return False
    replacements = quest_rotation_deck(eligible, usage, rng)[:len(slots)]
    rng.shuffle(replacements)
    for index, replacement in zip(slots, replacements):
        bank[index] = replacement
    fixture = state['match']
    start, end = spans[fixture]
    state['board'] = bank[start:end]
    state['quest_general_pool'] = full_signature
    return True


def lesson_day(reference):
    if not reference.strip().lower().startswith('[camp] '):
        return 0
    match = re.search(r'\bday\s+0?([1-7])\b', reference, re.I)
    return int(match[1]) if match else 0


def match_count(config):
    return 11 if config.get('preliminaries') else 7


def quest_durations(class_label, direct, steal):
    # Approved class policy. Existing active deadlines remain authoritative;
    # apply these durations only when a new question/steal opportunity opens.
    label = re.sub(r"[^a-z]", "", (class_label or "").casefold())
    if label in ("tahdheebupper", "dawah"):
        return 60, 30
    if label in ("tahdheeblower", "talim", "taleem"):
        return 30, 15
    return direct, steal


def quest_new_clock(state, seconds, now):
    if state.get('quest_ready_clock'):
        # Question appears first. Only the current authenticated projector
        # or the host can acknowledge this one opaque opportunity.
        state['deadline'] = None
        state['pending_clock'] = dict(id=secrets.token_urlsafe(16), seconds=seconds)
    else:
        start_clock(state, seconds, now)


def quest_start_pending_clock(state, clock_id, now):
    pending = state.get('pending_clock')
    if not pending and state.get('last_clock_id') == clock_id and isinstance(clock_id, str):
        return False  # Lost response or duplicate projector acknowledgement.
    require(not state.get('paused') and state['phase'] in ('question', 'steal')
            and pending and isinstance(clock_id, str) and pending['id'] == clock_id,
            'The timer is not waiting for this display.')
    state['last_clock_id'] = clock_id
    state.pop('pending_clock', None)
    start_clock(state, pending['seconds'], now)
    return True


def quest_state(teams, bank, ties, direct, steal, questions, direct_seconds, steal_seconds, preliminaries=False, *, fixed_pairings=False, single_match=False, usage=None, previous=()):
    rounds = 1 if single_match else match_count(dict(preliminaries=preliminaries))
    require(len(teams) == 8, 'Exactly eight houses are required.')
    rng = secrets.SystemRandom()
    teams = list(teams)
    if not fixed_pairings:
        rng.shuffle(teams)
    require(len(bank) >= rounds * questions and len(ties) >= rounds, f'Approve enough distinct questions for {rounds} matches and at least {rounds} tie-breakers.')
    require(questions in (10, 20, 30), 'Choose 10, 20 or 30 questions for an exact 70/30 split.')
    camp_size = questions * 3 // 10
    general_size = questions - camp_size
    order = (lambda rows: quest_rotation_deck(rows, usage, rng, previous)) if usage is not None else (lambda rows: balanced_deck(rows, rng))
    camp = order([q for q in bank if q.get('camp')])
    general = order([q for q in bank if not q.get('camp')])
    require(len(camp) >= rounds * camp_size and len(general) >= rounds * general_size,
            f'Approve {rounds * general_size} general and {rounds * camp_size} camp material questions for this class.')
    # Preserve the randomised subject mix within each lesson. Sample the
    # whole course for shorter brackets, including its closing lessons.
    if all(item.get('lesson_day') for item in camp):
        camp.sort(key=lambda item: item['lesson_day'])
        needed = rounds * camp_size
        samples = [camp[i * (len(camp)-1) // (needed-1)]['lesson_day'] for i in range(needed)]
        if usage is not None:
            buckets = {}
            for q in camp:
                buckets.setdefault(q['lesson_day'], []).append(q)
            # When a single match has fewer camp slots than lesson days,
            # keep the first/last lessons, but rotate omitted middle days.
            days = sorted(buckets)
            if 2 <= needed < len(days):
                middle = days[1:-1]
                rng.shuffle(middle)
                middle.sort(key=lambda day: sum(usage.get(str(q['id']), (0, 0))[0]
                                                for q in buckets[day]) / len(buckets[day]))
                samples = sorted([days[0], *middle[:needed-2], days[-1]])
            camp = [buckets[day].pop(0) for day in samples]
        else:
            camp = [camp[i * (len(camp)-1) // (needed-1)] for i in range(needed)]
    pool_signature = ','.join(map(str, sorted(q['id'] for q in general))) if usage is not None else ''
    bank = []
    for match in range(rounds):
        board = (general[match*general_size:(match+1)*general_size]
                 + camp[match*camp_size:(match+1)*camp_size])
        rng.shuffle(board)
        bank.extend(board)
    ties = (quest_rotation_deck(ties, usage, rng, previous) if usage is not None
            else list(ties))
    if usage is None:
        rng.shuffle(ties)
    return dict(phase='board', preliminaries=preliminaries, teams=teams, matches=[], match=0, pairs=[teams[i:i+2] for i in range(0, 8, 2)],
                active=0, scores=[0, 0], used=[], selected=None, answer=None, question=None,
                bank=bank, ties=ties, board=bank[:questions], round_size=questions, direct=direct, steal=steal,
                direct_seconds=direct_seconds, steal_seconds=steal_seconds, deadline=None, paused=False, history=[], match_history=[],
                **({'quest_general_pool': pool_signature} if usage is not None else {}))


def active_seat(state):
    return 1 - state['active'] if state['phase'] in ('steal', 'steal_answer') else state['active']


def quest_select(state, tile, seat):
    require(not state['paused'] and state['phase'] == 'board' and seat == state['active'], 'It is not your selection turn.')
    integer(tile, 0, len(state['board'])-1)
    require(tile not in state['used'], 'That question is already used.')
    state['selected'] = tile
    state['phase'] = 'selection'


def quest_submit(state, option, seat, now):
    integer(option, 0, 3)
    require(not state['paused'] and state['phase'] in ('question', 'steal') and active_seat(state) == seat, 'No answer opportunity for this seat.')
    require(state.get('deadline') is not None, 'Wait for the question timer to start.')
    require(now <= state['deadline'], 'Time has expired.')
    state['answer'] = option
    state['pending_remaining'] = max(0, state['deadline'] - now)
    state['deadline'] = None
    state['phase'] = 'answer' if state['phase'] == 'question' else 'steal_answer'


def completed_fixtures(state):
    # Existing saved tournaments recorded completed fixtures in bracket order.
    # New completions retain the canonical fixture slot even when played out of order.
    return {match.get('fixture', index): match for index, match in enumerate(state['matches'])}


def available_fixtures(state):
    if (state.get('single_match') or state.get('paused') or state['phase'] not in ('board', 'between')
            or state['used'] or state['history'] or state['selected'] is not None
            or any(state['scores'])):
        return []
    completed = completed_fixtures(state)
    return [i for i, pair in enumerate(state['pairs']) if i not in completed and len(pair) == 2]


def fixture_spans(state):
    sizes = state.get('fixture_sizes')
    if sizes is None:
        size = state['round_size']
        sizes = [size] * (len(state['bank']) // size)
    spans = []
    start = 0
    for size in sizes:
        spans.append((start, start + size))
        start += size
    return spans


def quest_configurable(state):
    return (state['phase'] in ('board', 'between') and not state.get('paused')
            and not state['used'] and not state['history'] and state['selected'] is None
            and not any(state['scores']) and state['match'] not in completed_fixtures(state))


def configure_quest_fixture(state, count, direct, steal, pool, usage):
    require(quest_configurable(state), 'Configure the match before selecting its first question.')
    require(type(count) is int and count in (10, 20, 30), 'Choose 10, 20 or 30 questions for an exact 70/30 split.')
    integer(direct, 5, 3600)
    integer(steal, 5, 3600)
    spans = fixture_spans(state)
    start, end = spans[state['match']]
    original = state['bank'][start:end]
    if count != len(original):
        blocked = {q['id'] for q in state['bank'][:start] + state['bank'][end:] + state['ties']}
        blocked.update(r['question'] for history in state['match_history'] for r in history)
        rng = secrets.SystemRandom()
        # Keep the existing approved allocation where possible; only use new
        # unreserved questions to fill a larger board.
        extra = quest_rotation_deck([q for q in pool if q['id'] not in blocked
                                     and q['id'] not in {x['id'] for x in original}], usage, rng)
        board = []
        for camp, needed in ((False, count * 7 // 10), (True, count * 3 // 10)):
            candidates = [q for q in original if bool(q.get('camp')) == camp]
            candidates += [q for q in extra if bool(q.get('camp')) == camp]
            require(len(candidates) >= needed,
                    f'Not enough unreserved {"camp-material" if camp else "general"} questions for this match.')
            board.extend(candidates[:needed])
        rng.shuffle(board)
        sizes = [b-a for a,b in spans]
        sizes[state['match']] = count
        state['fixture_sizes'] = sizes
        state['bank'][start:end] = board
        state['board'] = board[:]
        state['round_size'] = count
    state.update(direct_seconds=direct, steal_seconds=steal, custom_timing=True)


def load_fixture(state, fixture, phase):
    start, end = fixture_spans(state)[fixture]
    state.update(match=fixture, phase=phase, scores=[0, 0], used=[], active=0, history=[],
                 selected=None, answer=None, question=None, deadline=None, attempt=[],
                 answer_generation=0, board=state['bank'][start:end], round_size=end-start)
    state.pop('pending_remaining', None)
    state.pop('pending_clock', None)
    state.pop('last_clock_id', None)
    state.pop('reveal_until', None)


def quest_action(state, action, data, now):
    if action == 'configure_timing':
        require(state['phase'] in ('board', 'between', 'reveal'), 'Configure timing between questions.')
        direct = integer(data.get('direct_seconds'), 5, 3600)
        steal = integer(data.get('steal_seconds'), 5, 3600)
        state.update(direct_seconds=direct, steal_seconds=steal, custom_timing=True)
        return
    if action == 'pause':
        require(state.get('deadline') is None or now < state['deadline'], 'Time elapsed. Check the latest attempt before pausing.')
        return pause(state, now)
    if action == 'resume':
        return resume(state, now)
    require(not state['paused'], 'Resume the match first.')
    phase = state['phase']
    if action == 'start_pending_clock':
        return quest_start_pending_clock(state, data.get('clock_id'), now)
    if action == 'switch_fixture':
        fixture = integer(data.get('fixture'), 0, len(state['pairs'])-1)
        require(fixture in available_fixtures(state), 'Choose an unplayed, ready fixture before opening its first question.')
        if fixture != state['match']:
            load_fixture(state, fixture, phase)
        return
    if action == 'select':
        quest_select(state, data.get('tile'), state['active'])
        if state.get('instant'):
            quest_action(state, 'reveal_question', data, now)
        return
    if action == 'reject_selection':
        require(phase == 'selection', 'No pending selection.')
        state.update(phase='board', selected=None)
    elif action == 'reveal_question':
        require(phase == 'selection', 'Select a number first.')
        state['used'].append(state['selected'])
        state['question'] = state['board'][state['selected']]
        state.setdefault('quest_presented_at', {})[str(state['question']['id'])] = now
        state.update(phase='question', answer=None, attempt=[], answer_generation=0)
        state.pop('pending_remaining', None)
        state.pop('last_clock_id', None)
        state['quest_ready_clock'] = data.get('await_projector') is True
        if not state.get('custom_timing'):
            state['direct_seconds'], state['steal_seconds'] = quest_durations(
                state.get('class_label'), state['direct_seconds'], state['steal_seconds'])
        quest_new_clock(state, state['direct_seconds'], now)
    elif action == 'submit':
        quest_submit(state, data.get('option'), active_seat(state), now)
    elif action == 'reopen_answer':
        require(phase in ('answer', 'steal_answer'), 'No pending answer to change.')
        remaining = state.pop('pending_remaining', None)
        # Older pending states retained their running deadline.
        if remaining is None:
            remaining = max(0, (state.get('deadline') or now) - now)
        state.update(phase='question' if phase == 'answer' else 'steal', answer=None,
                     answer_generation=state.get('answer_generation', 0) + 1)
        start_clock(state, remaining, now)
    elif action == 'resolve':
        require(phase in ('question', 'steal', 'answer', 'steal_answer'), 'No open answer opportunity.')
        submitted = phase in ('answer', 'steal_answer')
        require(submitted or (state.get('deadline') is not None and now >= state['deadline']), 'Wait for an answer or the timer to end.')
        seat = active_seat(state)
        correct = submitted and state['answer'] == state['question']['correct']
        steal = phase in ('steal', 'steal_answer')
        state.pop('pending_remaining', None)
        state['attempt'].append(dict(seat=seat, option=state['answer'] if submitted else None, correct=correct))
        if correct:
            state['scores'][seat] += state['steal'] if steal else state['direct']
        if not correct and not steal:
            state.update(phase='steal', answer=None)
            if not state.get('custom_timing'):
                _, state['steal_seconds'] = quest_durations(
                    state.get('class_label'), state['direct_seconds'], state['steal_seconds'])
            quest_new_clock(state, state['steal_seconds'], now)
        else:
            state['history'].append(dict(question=state['question']['id'], attempts=deepcopy(state['attempt']), scores=list(state['scores'])))
            state.update(phase='reveal', deadline=None, reveal_until=None)
    elif action == 'next':
        require(phase == 'reveal', 'Resolve all answer opportunities first.')
        state.update(question=None, answer=None, selected=None, deadline=None)
        state.pop('last_clock_id', None)
        state['active'] = 1 - state['active']
        if len(state['used']) < len(state['board']):
            state['phase'] = 'board'
        elif state['scores'][0] == state['scores'][1]:
            require(bool(state['ties']), 'No approved tie-breakers remain; add a reviewed reserve before continuing.')
            state['board'].append(state['ties'].pop(0))
            state['phase'] = 'board'
        else:
            winner = state['pairs'][state['match']][int(state['scores'][1] > state['scores'][0])]
            state['matches'].append(dict(fixture=state['match'], teams=state['pairs'][state['match']], scores=list(state['scores']), winner=winner))
            state['match_history'].append(deepcopy(state['history']))
            n = len(state['matches'])
            offset = 4 if state.get('preliminaries') else 0
            if state.get('single_match') or n == offset + 7:
                state.update(phase='finished', winner=winner)
            else:
                completed = completed_fixtures(state)
                if offset and n == 4:
                    # Cross-pair opposite halves so a rematch can only occur in the final.
                    wins = [completed[i]['winner'] for i in range(4)]
                    losses = [next(t for t in completed[i]['teams'] if t != wins[i]) for i in range(4)]
                    state['pairs'].extend([[wins[i], losses[(i+2)%4]] for i in range(4)])
                if n == offset + 4:
                    w = [completed[i]['winner'] for i in range(offset, offset+4)]
                    state['pairs'].extend([w[:2], w[2:4]])
                if n == offset + 6:
                    state['pairs'].append([completed[i]['winner'] for i in range(offset+4, offset+6)])
                next_fixture = next(i for i in range(len(state['pairs'])) if i not in completed)
                load_fixture(state, next_fixture, 'between')
    elif action == 'start_match':
        require(phase == 'between', 'No next match.')
        state['phase'] = 'board'
    else:
        raise RuleError('Unknown match action.')


def live_state(bank, seconds, accuracy_points=500, speed_points=500):
    return dict(phase='lobby', bank=bank, index=-1, question=None, seconds=seconds,
                players={}, answers={}, history=[], deadline=None, paused=False,
                accuracy_points=accuracy_points, speed_points=speed_points)


def live_answer(state, player, option, now, revision=None):
    integer(option, 0, 3)
    require(player in state['players'], 'Join the game first.')
    require(state['phase'] == 'question' and not state['paused'] and now <= state['deadline'], 'Answers are closed.')
    prior = state['answers'].get(player)
    if prior and prior['option'] == option:
        return
    changeable = state.get('format') in ('classic', 'sprint')
    if prior:
        require(changeable, 'Your answer is already locked.')
        require(type(revision) is int and revision == prior.get('revision', 1),
                'Your answer changed. Refresh before changing it again.')
    elif revision is not None:
        require(type(revision) is int and revision == 0, 'Your answer changed. Refresh before answering.')
    points = 0
    if option == state['question']['correct']:
        points = state.get('accuracy_points',500) + round(state.get('speed_points',500) * min(1, max(0, (state['deadline']-now-state.get('speed_offset', 0))/state.get('round_seconds',state['seconds']))))
    state['answers'][player] = dict(option=option, points=points)
    if changeable:
        state['answers'][player]['revision'] = prior.get('revision', 1) + 1 if prior else 1


def live_action(state, action, now):
    if action == 'end':
        require(state['phase'] in ('lobby', 'reveal'), 'Resolve the active question first.')
        state.update(phase='finished', deadline=None, paused=False, question=None)
        return
    if action in ('pause', 'resume'):
        require(state['phase'] == 'question', 'Pause during an active question.')
        if action == 'pause':
            require(not state['paused'] and now < state['deadline'], 'Timer already stopped.')
            pause(state, now)
        else:
            resume(state, now)
        return
    require(not state['paused'], 'Resume the timer first.')
    if action == 'start':
        require(state['phase'] in ('lobby', 'reveal'), 'Finish this question first.')
        state['index'] += 1
        if state['index'] >= len(state['bank']):
            state.update(phase='finished', deadline=None, question=None)
        else:
            state.update(phase='question', question=state['bank'][state['index']], answers={}, speed_offset=0)
            state.setdefault('question_presentations', {})[str(state['question']['id'])] = now
            state['round_seconds'] = state.get('schedule', {}).get(str(state['index']), state['seconds'])
            start_clock(state, state['round_seconds'], now)
    elif action == 'resolve':
        require(state['phase'] == 'question' and (now >= state['deadline'] or
                state.get('format') == 'classic' and state['players'] and len(state['answers']) == len(state['players'])),
                'Wait until everyone answers or the timer ends.')
        for player, answer in state['answers'].items():
            state['players'][player]['score'] += answer['points']
        state['history'].append(dict(question=state['question']['id'], answers=deepcopy(state['answers'])))
        state.update(phase='reveal', deadline=None)
    else:
        raise RuleError('Unknown audience action.')


def leaderboard(state):
    return sorted(state['players'].values(), key=lambda p: (-p['score'], p['label'].casefold()))


def quran_results(state):
    rows = []
    for entry in state['entries']:
        marks = state['marks'].get(entry['id'], {})
        if marks and len(marks) >= state['judges']:
            scores = [sum(mark.values()) for mark in marks.values()]
            total = sum(scores)/len(scores)
            if state.get('guided') and not all('Memorisation' in mark for mark in marks.values()):
                from .recitation import memory_units
                count = len(state['decks'][entry['id']])
                total = (memory_units(state,entry['id'])*len(scores)+sum(scores)*count)/(count*len(scores))
            row = dict(id=entry['id'], name=entry['name'], category=entry['category'], score=round(total, 2))
            answered = state.get('early_finished', {}).get(entry['id'])
            if answered is not None:
                row.update(questions_answered=answered,
                           questions_allocated=len(state['decks'][entry['id']]))
            rows.append(row)
    rows.sort(key=lambda r: (r['category'], -r['score'], r['name']))
    category = None
    position = rank = 0
    previous = None
    for row in rows:
        if row['category'] != category:
            category, position, rank, previous = row['category'], 0, 0, None
        position += 1
        if row['score'] != previous:
            rank = position
        row['rank'] = rank
        previous = row['score']
    return rows


def projection(state, kind, role, now, access=None):
    # Explicit whitelist: never serialize internal state or future questions to players/projectors.
    result = dict(ended_early=state.get('ended_early', False), single_match=state.get('single_match', False),
                  phase=state['phase'], paused=state.get('paused', False), deadline=state.get('deadline'),
                  server_time=now, remaining=state.get('remaining'))
    if kind in ('quest','live'):
        result.update(warning=state.get('warning', 10), urgent=state.get('urgent', 5))
        if role=='host' and kind=='live':
            result.update(round_seconds=state.get('round_seconds'), schedule=state.get('schedule', {}))
    if kind == 'quest':
        result.update(preliminaries=state.get('preliminaries', False), teams=state['pairs'][state['match']], match=state['match'], scores=state['scores'],
                      active=active_seat(state), tiles=len(state['board']), used=state['used'], selected=state['selected'],
                      tie_breaker=len(state['board']) > state['round_size'] and len(state['used']) >= state['round_size'],
                      matches=state['matches'], winner=state.get('winner'), submitted=state['phase'] in ('answer', 'steal_answer'),
                      answer_generation=state.get('answer_generation', 0))
        if state.get('pending_clock'):
            result['pending_clock'] = (state['pending_clock'] if role in ('host', 'display') else
                                       {'seconds': state['pending_clock']['seconds']})
        if result['submitted']:
            result['pending_remaining'] = state.get('pending_remaining', max(0, (state.get('deadline') or now) - now))
            result['deadline'] = None
            result['pending_answer'] = state['answer']
            if role != 'seat':
                result['selected_answer'] = state['answer']
        if role != 'host':
            def safe(team):
                return {k: team[k] for k in ('id', 'name', 'colour')}
            result['teams'] = [safe(t) for t in result['teams']]
            result['matches'] = [dict(teams=[safe(t) for t in m['teams']], scores=m['scores'], winner=safe(m['winner'])) for m in result['matches']]
            if result['winner']:
                result['winner'] = safe(result['winner'])
        if role == 'seat':
            result['seat'] = access.seat
            result['seat_match'] = access.match
            own_locked = state['phase'] in ('answer', 'steal_answer') and access.seat == active_seat(state)
            own_attempt = next((attempt for attempt in state.get('attempt', []) if attempt['seat'] == access.seat), None) if state['question'] else None
            result['submitted'] = own_locked or bool(own_attempt and own_attempt['option'] is not None)
            if own_locked:
                result['selected_answer'] = state['answer']
            elif own_attempt:
                result['selected_answer'] = own_attempt['option']
        if role == 'host':
            result['answer'] = state['answer']
            result['history'] = state['history']
            result.update(direct_seconds=state['direct_seconds'], steal_seconds=state['steal_seconds'])
            result['pairings'] = [[{k: t[k] for k in ('id', 'name', 'colour')} for t in pair]
                                  for pair in state['pairs']]
            result['available_fixtures'] = available_fixtures(state)
            result.update(question_count=state['round_size'], can_configure_game=quest_configurable(state))
        if state['question']:
            question = state['question']
            result['question'] = dict(prompt=question['prompt'], options=question['options'])
            if role == 'host' or state['phase'] == 'reveal':
                result['question']['correct'] = question['correct']
            if state['phase'] in ('steal', 'steal_answer', 'reveal'):
                result['attempts'] = state.get('attempt', [])
    elif kind == 'live':
        result['presentation'] = 'grand_finale' if state.get('presentation') == 'grand_finale' else 'standard'
        result.update(index=state['index'], count=len(state['bank']), players=len(state['players']),
                      answered=len(state['answers']))
        if state['question'] and state['phase'] != 'leaderboard':
            q = state['question']
            result['question'] = dict(prompt=q['prompt'], options=q['options'])
            if state['phase'] == 'reveal' or role == 'host':
                result['question']['correct'] = q['correct']
        format_name = state.get('format')
        phase = state['phase']
        if format_name:
            result['format'] = format_name
            ordered = leaderboard(state)
            if phase == 'lobby' and role != 'player':
                result['nicknames'] = [p['label'] for p in ordered]
            if phase == 'reveal':
                result['question']['explanation'] = state['question'].get('explanation', '')
                result['distribution'] = [sum(a['option'] == option for a in state['answers'].values()) for option in range(4)]
            if phase == 'leaderboard':
                ranks = live_ranks(state)
                # Only the shared stage needs the complete ranking. Keep the
                # player payload compact and retain the existing top-five view.
                keys = list(ranks) if role in ('host', 'display') else list(ranks)[:5]
                result['leaderboard'] = [
                    dict(label=state['players'][k]['label'], score=state['players'][k]['score'], **ranks[k])
                    for k in keys
                ]
            if phase in ('finale', 'finished'):
                count = min(3, len(ordered))
                result['podium_size'] = count
                result['podium'] = [
                    dict(place=i + 1, **ordered[i])
                    for i in range(count - 1, count - state.get('revealed', 0) - 1, -1)
                ]
        elif phase in ('reveal', 'finished'):
            result['leaderboard'] = leaderboard(state)[:20]
        if role == 'player':
            player = str(access.pk)
            if phase == 'finished' and format_name and not state.get('ended_early'):
                result['review'] = personal_review(state, player)
            # Sprint scores can reveal live standings. Keep them private until podium publication.
            result['me'] = {'label': state['players'][player]['label']}
            if not format_name or (format_name == 'classic' and phase not in ('finale', 'finished')):
                result['me']['score'] = state['players'][player]['score']
            result['submitted'] = player in state['answers']
            if format_name:
                result['answer_revision'] = state['answers'].get(player, {}).get('revision', 1 if result['submitted'] else 0)
                result['can_change_answer'] = phase == 'question' and not state.get('paused') and now < (state.get('deadline') or 0)
            if result['submitted']:
                result['selected_answer'] = state['answers'][player]['option']
            if format_name == 'classic' and phase in ('reveal', 'leaderboard'):
                answer = state['answers'].get(player)
                correct = bool(answer and answer['option'] == state['question']['correct'])
                streak = 0
                for round_data in reversed(state['history']):
                    if not round_data['answers'].get(player, {}).get('points'):
                        break
                    streak += 1
                result['feedback'] = dict(
                    correct=correct, points=answer['points'] if answer else 0, streak=streak,
                    **live_ranks(state)[player],
                )
    else:
        result['current'] = next((dict(name=e['name'], category=e['category']) for e in state['entries'] if e['id'] == state.get('current')), None)
        if role in ('host', 'judge'):
            result['current_id'] = state.get('current')
            result.update(entries=state['entries'], categories=state['categories'], criteria=state['criteria'], judges=state['judges'])
            if role == 'judge':
                result['entries'] = [{k:v for k,v in e.items() if k != 'prompt' or (state['phase'] == 'reciting' and e['id'] == state.get('current'))} for e in state['entries']]
            if role == 'host':
                result.update(marks=state['marks'], results=quran_results(state), judge_ids=state.get('judge_ids'), portions=state.get('portions', {}))
        if state['phase'] == 'finished' and not state.get('ended_early'):
            result['results'] = quran_results(state)
    return result


def advance_arena(state, kind, now):
    """Catch up from stored deadlines. Sprint deadlines never depend on poll time."""
    if state.get('paused'):
        return False
    if kind == 'quest' and state.get('instant'):
        if state['phase'] in ('question', 'steal') and state.get('deadline') is not None and now >= state['deadline']:
            quest_action(state, 'resolve', {}, now)
            return True
    if kind != 'live' or state.get('format') != 'sprint' or state['phase'] != 'question':
        return False
    changed = False
    while state['phase'] == 'question':
        deadline = state['deadline']
        sprint = state['format'] == 'sprint'
        everyone_answered = state['players'] and len(state['answers']) == len(state['players'])
        if now < deadline and (sprint or not everyone_answered):
            break
        live_action(state, 'resolve', deadline)
        changed = True
        if sprint:
            start_arena_question(state, deadline)
    return changed


def start_arena_question(state, now):
    live_action(state, 'start', now)
    if state['phase'] == 'finished':
        state.update(phase='finale', revealed=0)


def live_command(state, action, now):
    if not state.get('format'):
        return live_action(state, action, now)
    phase = state['phase']
    if action == 'reveal_place':
        require(phase == 'finale', 'The podium is not ready.')
        count = min(3, len(state['players']))
        state['revealed'] += 1
        if state['revealed'] == count:
            state['phase'] = 'finished'
    elif action == 'leaderboard':
        require(phase == 'reveal' and state['format'] == 'classic', 'This leaderboard is unavailable.')
        state['phase'] = 'leaderboard'
    elif action == 'start':
        require(phase in ('lobby', 'leaderboard') or (phase == 'reveal' and state['index'] + 1 == len(state['bank'])),
                'Finish the current screen first.')
        if phase == 'lobby':
            require(bool(state['players']), 'Wait for at least one player.')
        if phase == 'leaderboard':
            state['phase'] = 'reveal'
        start_arena_question(state, now)
    else:
        require(action in ('end', 'pause', 'resume') or (state['format'] == 'classic' and action in ('pause', 'resume', 'resolve')),
                'This action is unavailable for this game.')
        live_action(state, action, now)
        if action == 'end':
            state.update(phase='finale' if state['players'] else 'finished', revealed=0)


def live_ranks(s):
    def ranks(previous):
        def points(key):
            return s['players'][key]['score'] - (s['answers'].get(key, {}).get('points', 0) if previous else 0)
        ordered = sorted(s['players'], key=lambda k: (-points(k), s['players'][k]['label'].casefold()))
        result = {}
        last = None
        for index, key in enumerate(ordered, 1):
            score = points(key)
            if score != last:
                rank = index
                last = score
            result[key] = rank
        return result
    current = ranks(False)
    prior = ranks(True) if len(s['history']) > 1 else current
    return {key: dict(rank=rank, movement=prior[key]-rank) for key, rank in current.items()}


def personal_review(s, player):
    require(s['phase'] == 'finished' and player in s['players'], 'Results are unavailable.')
    bank = {q['id']: q for q in s['bank']}
    rows = []
    for row in s['history']:
        q = bank[row['question']]
        selected = row['answers'].get(player, {}).get('option')
        rows.append(dict(prompt=q['prompt'], options=q['options'], correct=q['correct'],
                         selected=selected, explanation=q.get('explanation', '')))
    hits = sum(r['selected'] == r['correct'] for r in rows)
    return dict(rows=rows, correct=hits, score=s['players'][player]['score'],
                rank=live_ranks(s)[player]['rank'], accuracy=round(100*hits/max(1, len(rows))))


def adjust_time(s, data, now):
    require(s['phase'] in ('question', 'steal', 'reciting'), 'Open a timed question first.')
    left = s.get('remaining') if s.get('paused') else (
        s['deadline'] - now if s.get('deadline') is not None else None)
    require(left is not None and left > 0, 'Clock already stopped.')
    seconds = integer(data.get('seconds'), 1, 7200)
    target = left + seconds if data.get('extend') is True else seconds
    require(target <= 7200, 'Choose at most two hours.')
    if s.get('paused'):
        s['remaining'] = target
    else:
        start_clock(s, target, now)
    if 'players' in s:
        # Preserve elapsed time and already locked awards on clock changes.
        s['speed_offset'] = s.get('speed_offset', 0) + target - left
    return dict(before=left, after=target)


def repair_quest(s, d, now):
    require(s['phase'] in ('board', 'reveal', 'steal', 'steal_answer'), 'Correct within this fixture.')
    mode = d.get('mode')
    if mode == 'cancel_steal':
        require(s['phase'] in ('steal', 'steal_answer'), 'No active steal.')
        s.update(phase='reveal', deadline=None, remaining=None, answer=None)
        s.pop('pending_clock', None)
        s.pop('pending_remaining', None)
        s['history'].append(dict(question=s['question']['id'], attempts=deepcopy(s['attempt']),
                                 scores=list(s['scores']), cancelled_steal=True))
        return
    require(s['phase'] in ('board', 'reveal'), 'Finish this attempt first.')
    i = integer(d.get('row'), 0, len(s['history'])-1)
    row = s['history'][i]
    require(not row.get('void'), 'Already voided.')
    require(mode in ('void', 'retry', 'award'), 'Choose a correction.')
    if mode == 'retry':
        require(s['phase'] == 'reveal' and i == len(s['history'])-1 and not s['paused'],
                'Reopen only the latest reveal before moving on.')
    delta = [0, 0]
    for n, attempt in enumerate(row['attempts']):
        if attempt['correct']:
            delta[attempt['seat']] -= s['steal'] if n else s['direct']
    if mode == 'award':
        n = integer(d.get('attempt'), 0, len(row['attempts'])-1)
        delta[row['attempts'][n]['seat']] += s['steal'] if n else s['direct']
    for seat, change in enumerate(delta):
        require(s['scores'][seat]+change >= 0, 'Reconcile manual corrections first.')
        s['scores'][seat] += change
        for later in s['history'][i:]:
            later['scores'][seat] += change
    for n, attempt in enumerate(row['attempts']):
        attempt['correct'] = mode == 'award' and n == d['attempt']
    row['void'] = mode == 'void'
    if mode == 'retry':
        s['history'].pop()
        s.update(phase='question', answer=None, attempt=[], answer_generation=s.get('answer_generation', 0)+1)
        quest_new_clock(s, s['direct_seconds'], now)
    elif s['phase'] == 'reveal' and i == len(s['history'])-1:
        s['attempt'] = deepcopy(row['attempts'])
