"""DIC recitation rounds. Only compact indices and confirmed judging actions are persisted."""
from functools import lru_cache
import json
from pathlib import Path
from secrets import SystemRandom

from .engine import require, integer

CATEGORIES = ['1 Juz', '2 Ajzā’', '3 Ajzā’']
CRITERIA = {'Tajweed': 30, 'Fluency': 10, 'Voice': 10}
LEAD_ACTIONS = ('follow', 'self_correction', 'judge_correction', 'undo', 'complete_question')
rng = SystemRandom()
# quran-meta 7.1.0 and the bundled layout place these on opposite sides of a juz boundary.
EXCLUDED = {'3:92', '9:93'}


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


def sample_passages(pool, count):
    if not count:
        return []
    for a,b,left,right in rng.sample(pool, len(pool)):
        rest = [x for x in pool if x[3] < left or x[2] > right]
        result = sample_passages(rest, count-1)
        if result is not None:
            return [[a,b], *result]
    return None


def draw(parts):
    require(isinstance(parts, list) and 1 <= len(parts) <= 3, 'Select one, two or three ajzā’.')
    for part in parts:
        integer(part, 1, 30)
    require(len(set(parts)) == len(parts), 'Select different ajzā’.')
    count = {1:4, 2:3, 3:2}[len(parts)]
    questions = []
    for part in parts:
        group = sample_passages(candidates(part, 10 if len(parts)==1 else 15), count)
        require(group is not None, 'Insufficient distinct passages for this selection.')
        questions.extend(group)
    rng.shuffle(questions)
    return questions


def passage(pair):
    first,last = pair
    data = verses()
    rows = {}
    for _,_,_,lines in data[first:last+1]:
        for index,words in lines:
            rows.setdefault(index, []).extend(words)
    return dict(start=data[first][1], end=data[last][1], lines=list(rows.values()))


def setup(judges):
    return dict(guided=True, registration=True, phase='ready', paused=False, deadline=None,
                categories=CATEGORIES, criteria=CRITERIA, judges=len(judges), judge_ids=judges,
                entries=[], marks={}, current=None, decks={}, rounds={})


def register(s, pid, name, parts):
    require(s['registration'], 'Registration has closed.')
    existing = next((e for e in s['entries'] if e['id']==pid), None)
    require(existing or len(s['entries'])<300, 'Registration is full.')
    deck = draw(parts)
    entry = dict(id=pid, name=name, parts=sorted(parts), category=CATEGORIES[len(parts)-1])
    if existing:
        existing.update(entry)
    else:
        s['entries'].append(entry)
    s['decks'][pid] = deck
    s['rounds'][pid] = []


def ready_to_mark(s, pid):
    rounds = s['rounds'][pid]
    return len(rounds)==len(s['decks'][pid]) and all(r['closed'] for r in rounds)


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
        require(not pid or len(s['marks'].get(pid,{}))==s['judges'], 'Finish scoring this contestant first.')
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


def project(s, role):
    private = role in ('host','judge')
    pid = s['current']
    out = dict(guided=True)
    if role == 'host':
        out['absent'] = s.get('absent', [])
    if private:
        out['registration'] = s['registration']
        out['lead_id'] = s['judge_ids'][0]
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
        if private:
            out.update(interventions=sum(e['cost']==2 for e in r['actions']),
                       self_corrections=sum(e['cost']==1 for e in r['actions']),
                       can_undo=bool(r['actions']) and not s['marks'].get(pid),
                       memory=round(memory_units(s,pid)/count,2),
                       question_marks=round(remaining_units(r,count)/count,2))
    return out
