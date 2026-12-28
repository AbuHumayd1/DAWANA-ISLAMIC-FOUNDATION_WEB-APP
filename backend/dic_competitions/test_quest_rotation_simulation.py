"""Synthetic 400-game Quest rotation acceptance; no real question text or records.

Executed by Django/unittest using synthetic pool sizes only.
"""
from collections import Counter
from unittest import TestCase
from .engine import quest_state, quest_select, quest_action, quest_submit, quest_exposures

class QuestRotationSimulationTests(TestCase):
    def test_100_complete_games_per_class(self):
        for name, general in [('Ta’lim', 248), ('Lower', 273), ('Upper', 273), ('Da’wah', 298)]:
            pool = [dict(id=i, camp=False, prompt='x', options=['a','b','c','d'], correct=0,
                         subject=str(i%8)) for i in range(general)]
            pool += [dict(id=10000+i, camp=True, lesson_day=i//6+1, prompt='x',
                          options=['a','b','c','d'], correct=0) for i in range(42)]
            ties = [dict(id=20000+i, prompt='x', options=['a','b','c','d'], correct=0) for i in range(11)]
            usage, previous, counts = {}, [], Counter()
            general_repeats = camp_repeats = 0
            for game in range(100):
                state = quest_state(list(range(8)), pool, ties, 10, 5, 20, 30, 15,
                                    single_match=True, fixed_pairings=True, usage=usage, previous=previous)
                state['single_match'] = True
                ids = {q['id'] for q in state['board']}
                assert len(ids) == 20 and len(ids & set(range(10000,10042))) == 6
                assert {1,7} <= {q['lesson_day'] for q in state['board'] if q['camp']}
                general_repeats += len({i for i in ids & set(previous) if i < 10000})
                camp_repeats += len({i for i in ids & set(previous) if i >= 10000})
                state['quest_usage_archive'] = usage
                for tile in range(20):
                    now = game*1000 + tile*40
                    quest_select(state, tile, state['active'])
                    quest_action(state, 'reveal_question', {}, now)
                    if tile == 0:
                        quest_submit(state, 1, state['active'], now+1)
                        quest_action(state, 'resolve', {}, now+2)
                        quest_submit(state, 0, 1-state['active'], now+3)
                        quest_action(state, 'resolve', {}, now+4)
                    else:
                        quest_submit(state, 0, state['active'], now+1)
                        quest_action(state, 'resolve', {}, now+2)
                    quest_action(state, 'next', {}, now+5)
                assert state['phase'] == 'finished'
                usage = quest_exposures(state, game*1000)
                previous = list(ids)
                counts.update(ids)
            assert sum(counts.values()) == 2000
            assert len(counts) == general+42
            assert set(range(98, general)).issubset(counts)
            assert general_repeats == camp_repeats == 0
            assert max(counts[i] for i in range(general))-min(counts[i] for i in range(general)) <= 1
            print(name, 'games=100', 'unique general=', sum(i<10000 for i in counts),
                  'unique camp=', sum(i>=10000 for i in counts),
                  'general exposure min/max=', min(counts[i] for i in range(general)), max(counts[i] for i in range(general)),
                  'camp min/max=', min(counts[i] for i in range(10000,10042)), max(counts[i] for i in range(10000,10042)),
                  'adjacent general repeats=', general_repeats, 'adjacent camp repeats=', camp_repeats)
