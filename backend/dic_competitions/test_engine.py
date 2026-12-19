import unittest
from types import SimpleNamespace
from .engine import (RuleError, quest_state, quest_action, quest_submit, quest_select,
                     live_state, live_action, live_answer, projection, quran_results)


def q(i):
    return dict(id=i, prompt=f'Question {i}', options=['A', 'B', 'C', 'D'], correct=1)


def tournament():
    teams = [dict(id=i, name=f'House {i}', colour='', representative='private') for i in range(8)]
    return quest_state(teams, [q(i) for i in range(14)], [q(i) for i in range(14, 21)], 10, 5, 2, 30, 15)


class CompetitionRulesTests(unittest.TestCase):
    def test_steal_has_no_public_answer_and_scores_once(self):
        s = tournament()
        quest_select(s, 0, 0)
        quest_action(s, 'reveal_question', {}, 100)
        self.assertEqual(s['deadline'], 130)
        quest_submit(s, 0, 0, 120)
        quest_action(s, 'resolve', {}, 121)
        self.assertEqual(s['phase'], 'steal')
        out = projection(s, 'quest', 'display', 121)
        self.assertNotIn('correct', out['question'])
        self.assertNotIn('representative', out['teams'][0])
        quest_submit(s, 1, 1, 132)
        quest_action(s, 'resolve', {}, 133)
        self.assertEqual(s['scores'], [0, 5])
        self.assertEqual(projection(s, 'quest', 'display', 133)['question']['correct'], 1)
        with self.assertRaises(RuleError):
            quest_action(s, 'resolve', {}, 133)

    def test_pause_preserves_deadline_and_denies_answers(self):
        s = tournament()
        quest_select(s, 0, 0)
        quest_action(s, 'reveal_question', {}, 100)
        quest_action(s, 'pause', {}, 110)
        with self.assertRaises(RuleError):
            quest_submit(s, 1, 0, 111)
        quest_action(s, 'resume', {}, 300)
        self.assertEqual(s['deadline'], 320)
        with self.assertRaises(RuleError):
            quest_submit(s, 1, 0, 321)

    def test_early_resolution_and_wrong_seat_denied(self):
        s = tournament()
        with self.assertRaises(RuleError):
            quest_select(s, 0, 1)
        quest_select(s, 0, 0)
        quest_action(s, 'reveal_question', {}, 100)
        with self.assertRaises(RuleError):
            quest_action(s, 'resolve', {}, 110)
        with self.assertRaises(RuleError):
            quest_submit(s, 1, 1, 110)

    def test_tournament_bracket_and_tiebreak(self):
        s = tournament()
        for match in range(7):
            if match:
                quest_action(s, 'start_match', {}, 100)
            for tile in range(2):
                quest_select(s, tile, s['active'])
                quest_action(s, 'reveal_question', {}, 100)
                quest_submit(s, 1, s['active'], 110)
                quest_action(s, 'resolve', {}, 110)
                quest_action(s, 'next', {}, 110)
            self.assertEqual(s['phase'], 'board')
            self.assertEqual(len(s['board']), 3)
            quest_select(s, 2, s['active'])
            quest_action(s, 'reveal_question', {}, 100)
            quest_submit(s, 1, s['active'], 110)
            quest_action(s, 'resolve', {}, 110)
            quest_action(s, 'next', {}, 110)
            self.assertEqual(len(s['matches']), match + 1)
        self.assertEqual(s['phase'], 'finished')
        self.assertIn('winner', s)

    def test_audience_deadlines_duplicate_and_authoritative_points(self):
        s = live_state([q(1)], 20)
        s['players']['1'] = dict(label='Guest', score=0)
        live_action(s, 'start', 100)
        live_answer(s, '1', 1, 110)
        live_answer(s, '1', 1, 111)
        with self.assertRaises(RuleError):
            live_answer(s, '1', 2, 111)
        with self.assertRaises(RuleError):
            live_answer(s, '1', 1, 121)
        out = projection(s, 'live', 'player', 111, SimpleNamespace(pk=1))
        self.assertTrue(out['submitted'])
        self.assertNotIn('correct', out['question'])
        self.assertNotIn('leaderboard', out)
        live_action(s, 'resolve', 120)
        self.assertEqual(s['players']['1']['score'], 750)
        live_action(s, 'start', 121)
        self.assertEqual(s['phase'], 'finished')

    def test_quran_requires_minimum_judges_and_hides_private_marks(self):
        s = dict(phase='reciting', entries=[dict(id='1', name='Camper', category='A', prompt='Private')],
                 current='1', marks={'1': {'1': {'memory': 90}}}, judges=2, criteria={'memory':100}, categories=['A'])
        self.assertEqual(quran_results(s), [])
        out = projection(s, 'quran', 'display', 0)
        self.assertNotIn('marks', out)
        self.assertNotIn('entries', out)
        s['marks']['1']['2'] = {'memory':80}
        self.assertEqual(quran_results(s)[0]['score'], 85)
