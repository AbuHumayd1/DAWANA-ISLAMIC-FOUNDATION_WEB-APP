"""Synthetic fixtures for rehearsing through the same authorized game endpoints."""
from uuid import uuid4

from . import engine, recitation


def sample_bank(count):
    return [
        dict(id=f'practice-{number}', prompt=f'Which number is {number} + 1?',
             options=[str(number + shift) for shift in range(4)], correct=1,
             camp=number % 10 < 3)
        for number in range(1, count + 1)
    ]


def make_state(kind, official, format_name, *, sample_id='practice'):
    if kind == 'live':
        sprint = format_name == 'sprint'
        state = engine.live_state(sample_bank(12 if sprint else 5), 10 if sprint else 20)
        state.update(format=format_name, mode='standalone')
    elif kind == 'quest':
        names = ('Cedar', 'Olive', 'Palm', 'Fig', 'Acacia', 'Cypress', 'Juniper', 'Oak')
        teams = [dict(id=i, name=name, colour='#B79B58', representative=None) for i, name in enumerate(names)]
        questions = sample_bank(110)
        reserve = [{**q, 'id': f'reserve-{i}'} for i, q in enumerate(sample_bank(11))]
        state = engine.quest_state(teams, questions, reserve, 10, 5, 10, 30, 15, True)
        state.update(instant=True, class_label='Practice class')
    else:
        state = recitation.setup([official])
        recitation.register(state, sample_id, 'Maryam (sample)', [30])
        state['registration'] = False
    state['rehearsal'] = True
    return state


def make_open_play_state(kind, official):
    state = make_state(kind, official, 'classic', sample_id=str(uuid4()) if kind == 'quran' else 'practice')
    state['open_play'] = True
    if kind == 'quran':
        # A delayed marks submission from a previous run must not match the new contestant.
        state['private_projection'] = True
    return state

def make_live_hifz_practice():
    """Synthetic, resumable standalone event using the actual Hifz engine.

    The three named seats are event-local identities, not staff accounts.
    No real camper is enrolled and no official question allocation is changed.
    """
    state = recitation.setup([-1, -2, -3])
    state.update(rehearsal=True, open_play=True, live_practice=True,
                 private_projection=True, question_scoring=True,
                 judge_slots={str(-n): f'Judge {n}' for n in range(1, 4)},
                 last_judge_slot=-3)
    recitation.register(state, str(uuid4()), 'Practice contestant', [30])
    state['registration'] = False
    return state
