"""Earned Hifz marks. Existing sessions keep their original assessment scheme."""
from copy import deepcopy
from secrets import token_hex
from . import recitation
from .engine import require, integer

LIMITS = dict(Memorisation=60, Accuracy=20, Tajweed=10, Fluency=10)
COST = dict(self=0.5, word=1, phrase=2, major=3)
DEFAULT = dict(seconds=None, warning=30, urgent=10)


def configure(s, d):
    require(s['phase'] in ('ready', 'reciting'), 'This session is closed.')
    target = d.get('target', 'session')
    pid = s.get('current')
    require(target in ['session', *s['categories']] or (pid and target == pid), 'Choose a timing scope.')
    seconds = d.get('seconds')
    settings = dict(seconds=None if seconds is None else integer(seconds, 0, 7200),
                    warning=integer(d.get('warning'), 0, 7200), urgent=integer(d.get('urgent'), 0, 7200))
    require(settings['urgent'] <= settings['warning'], 'Final warning must be the shorter interval.')
    s.setdefault('timers', {})[target] = settings


def settings(s):
    pid = s.get('current')
    category = next((e['category'] for e in s['entries'] if e['id'] == pid), None)
    timers = s.get('timers', {})
    return timers.get(pid, timers.get(category, timers.get('session', DEFAULT)))


def grading_mode(s):
    return s.get('grading_mode', 'automatic')


def can_configure_grading(s):
    pid = s.get('current')
    return bool(s.get('earned') and not s.get('paused') and s['phase'] in ('ready', 'reciting')
                and (not pid or not s['rounds'][pid] or recitation.ready_to_mark(s, pid)))


def configure_grading(s, mode):
    require(mode in ('automatic', 'manual'), 'Choose manual or automatic grading.')
    if grading_mode(s) == mode:
        return False
    require(can_configure_grading(s), 'Change grading before the next contestant starts.')
    s['grading_mode'] = mode
    return True


def begin(s, now, seconds=None, mode=None):
    pid = s['current']
    r = s['rounds'][pid][-1]
    lines = len(recitation.passage(s['decks'][pid][r['slot']])['lines'])
    config = settings(s)
    if seconds is None:
        seconds = config['seconds']
    if seconds is None:
        seconds = 90 if lines <= 5 else 180 if lines <= 10 else 270
    seconds = integer(seconds, 0, 7200)
    r.update(lines=lines, sheets={}, revision=token_hex(12), seconds=seconds,
             grading_mode=mode or grading_mode(s),
             warning=config['warning'], urgent=config['urgent'])
    s.update(deadline=now+seconds if seconds else None, remaining=None)


def close(s, reason):
    r = s['rounds'][s['current']][-1]
    r.update(closed=True, close_reason=reason)
    s.update(deadline=None, remaining=None)
    recitation.revoke_automatic_tracking(s)


def expire(s, now):
    if s.get('earned') and not s.get('paused') and s.get('deadline') is not None and now >= s['deadline']:
        r = s['rounds'][s['current']][-1]
        r['control_version'] = r.get('control_version',0)+1
        close(s, 'time')
        return True
    return False


def scores(r, sheet):
    if r.get('grading_mode') == 'manual':
        return dict(sheet['manual_marks'])
    fraction = sheet['lines']/r['lines']
    return dict(Memorisation=60*fraction, Accuracy=max(0, 20*fraction-sum(COST[k] for k in sheet['errors'])),
                Fluency=sheet['fluency']*fraction, Tajweed=sheet['tajweed']*fraction)


def complete(r, sheet):
    if r.get('grading_mode') == 'manual':
        return 'manual_marks' in sheet
    return sheet.get('lines') == 0 or all(k in sheet for k in ('lines','fluency','tajweed'))


def blank():
    return dict(errors=[], version=0)


def grade(s, who, d):
    pid = d.get('entry')
    require(isinstance(pid, str) and pid in s['rounds'] and s['phase']=='reciting'
            and who not in s['marks'].get(pid, {}), 'This assessment is locked.')
    rows = s['rounds'][pid]
    if d['action'] == 'confirm_sheet':
        require(recitation.ready_to_mark(s, pid), 'Finish the recitation first.')
        require(d.get('versions') == versions(rows, who), 'Check the latest marks first.')
        require(all(who in r['submissions'] for r in rows), 'Review all missing marks.')
        totals = [scores(r, r['sheets'][who]) for r in rows]
        s['marks'].setdefault(pid, {})[who] = {
            k: round(sum(t[k] for t in totals)/len(rows), 6) for k in LIMITS}
        return
    r = next((r for r in rows if r['revision'] == d.get('revision')), None)
    require(r is not None, 'Question changed.')
    sheet = r['sheets'].setdefault(who, blank())
    require(d.get('sheet_version') == sheet['version'], 'Assessment changed. Review the latest marks.')
    field = d.get('field')
    value = d.get('value')
    manual = r.get('grading_mode') == 'manual'
    require(field == 'undo' or (field == 'manual_marks' if manual else field != 'manual_marks'),
            'Use the grading mode selected for this question.')
    if field == 'manual_marks':
        require(isinstance(value, dict) and set(value) == set(LIMITS)
                and all(type(v) in (float, int) and 0 <= v <= LIMITS[k]
                        and v * 2 == int(v * 2) for k, v in value.items()),
                'Enter each criterion within its limit, in half-mark increments.')
    history = sheet.setdefault('history', [])
    if field == 'undo':
        require(history, 'No changes to undo.')
        previous = history.pop()
        sheet = r['sheets'][who] = dict(previous, history=history, version=sheet['version'])
    else:
        history.append({k:deepcopy(v) for k,v in sheet.items() if k not in ('version','history')})
        del history[:-40]
        if field == 'manual_marks':
            sheet[field] = value.copy()
        elif field == 'lines':
            require(type(value) in (int,float) and 0 <= value <= r['lines'] and value*2 == int(value*2),
                    'Enter completed whole or half lines.')
            sheet[field] = value
            if value == 0:
                sheet.update(tajweed=0, fluency=0)
        elif field in ('fluency','tajweed'):
            sheet[field] = integer(value, 0, 10)
        else:
            require(field=='error' and isinstance(value,str) and value in COST and len(sheet['errors'])<100,
                    'Choose one incident type.')
            sheet['errors'].append(value)
    sheet['version'] += 1
    r['submissions'].pop(who, None)
    if complete(r, sheet):
        r['submissions'][who] = True


def versions(rows, who):
    return [[r['revision'],r['sheets'].get(who, {}).get('version',0)] for r in rows]


def desk(s, who):
    work = []
    for e in s['entries']:
        pid = e['id']
        rows = s['rounds'][pid]
        if not rows or who in s['marks'].get(pid, {}):
            continue
        questions = []
        for r in rows:
            sheet = r['sheets'].get(who, blank())
            questions.append(dict(slot=r['slot'], revision=r['revision'], maximum=r['lines'],
                                  sheet=dict({k:v for k,v in sheet.items() if k!='history'},canUndo=bool(sheet.get('history'))),
                                  grading_mode=r.get('grading_mode', 'automatic'),
                                  scores=scores(r,sheet) if complete(r,sheet) else None))
        work.append(dict(entry=pid, name=e['name'], questions=questions, versions=versions(rows,who),
                         ready=recitation.ready_to_mark(s,pid)))
    return work


def control(s, d, now):
    pid = s.get('current')
    require(pid and pid==d.get('entry') and s['rounds'][pid] and not s['marks'].get(pid)
            and s.get('selected_slot') is None and pid not in s.get('early_finished',{}),
            'This turn is locked.')
    r = s['rounds'][pid][-1]
    require(r['revision']==d.get('revision'), 'Passage changed.')
    action = d['action']
    r['control_version'] = r.get('control_version',0)+1
    if action == 'restart_passage':
        require(d.get('confirmed') is True, 'Confirm clearing the current question.')
        recitation.revoke_automatic_tracking(s)
        s['rounds'][pid][-1] = dict(slot=r['slot'], closed=False, actions=[], cursor=0,
                                    submissions={}, private_actions={}, retired={}, private_scoring=True)
        begin(s, now, r['seconds'], mode=r.get('grading_mode', 'automatic'))
        return
    if action == 'reopen_passage':
        require(r['closed'] and len(r['actions'])<3, 'Undo the last intervention first.')
        r.update(closed=False, close_reason=None)
        s['deadline'] = now+r['seconds'] if r['seconds'] else None
        return
    if action == 'undo_prompt':
        require(r['actions'], 'No intervention.')
        r['actions'].pop()
        return
    require(not r['closed'], 'Passage ended.')
    if action == 'prompt_given':
        # Discard buffered recognition before the judge supplies words.
        recitation.revoke_automatic_tracking(s)
        r['actions'].append(dict(cursor=r['cursor'],cost=0,kind='judge_correction'))
        if len(r['actions']) == 3:
            close(s,'interventions')
    else:
        close(s,'manual')
