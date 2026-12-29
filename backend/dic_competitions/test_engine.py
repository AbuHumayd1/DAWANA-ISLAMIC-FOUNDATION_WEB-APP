import unittest
from copy import deepcopy
from types import SimpleNamespace
from .engine import (RuleError, quest_state, quest_action, quest_submit, quest_select,
                     live_state, live_action, live_answer, projection, quran_results)


def q(i):
    return dict(id=i, prompt=f'Question {i}', options=['A', 'B', 'C', 'D'], correct=1)


def tournament():
    teams = [dict(id=i, name=f'House {i}', colour='', representative='private') for i in range(8)]
    return quest_state(teams, [dict(q(i), camp=i<21) for i in range(70)], [q(i) for i in range(70, 77)], 10, 5, 10, 30, 15)


class CompetitionRulesTests(unittest.TestCase):
    def test_projector_readiness_never_consumes_the_answer_interval(self):
        from .engine import advance_arena, quest_start_pending_clock
        for label, seconds, steal_seconds in (("Ta'lim", 30, 15), ('Tahdheeb Lower', 30, 15),
                               ('Tahdheeb Upper', 60, 30), ('Da’wah', 60, 30)):
            with self.subTest(label=label):
                state = tournament()
                state.update(instant=True, class_label=label)
                quest_action(state, 'select', {'tile': 0, 'await_projector': True}, 100)
                pending = state['pending_clock']
                self.assertEqual(pending['seconds'], seconds)
                self.assertIsNone(state['deadline'])
                self.assertFalse(advance_arena(state, 'quest', 180))
                public = projection(state, 'quest', 'display', 180)
                self.assertIn('prompt', public['question'])
                self.assertNotIn('correct', public['question'])
                self.assertEqual(public['pending_clock']['id'], pending['id'])
                seat = projection(state, 'quest', 'seat', 180, SimpleNamespace(seat=0, match=0))
                self.assertNotIn('id', seat['pending_clock'])
                with self.assertRaises(RuleError):
                    quest_submit(state, 1, 0, 180)
                with self.assertRaises(RuleError):
                    quest_action(state, 'resolve', {}, 180)
                with self.assertRaises(RuleError):
                    quest_start_pending_clock(state, 'stale', 180)
                quest_action(state, 'pause', {}, 181)
                with self.assertRaises(RuleError):
                    quest_start_pending_clock(state, pending['id'], 182)
                quest_action(state, 'resume', {}, 200)
                self.assertTrue(quest_start_pending_clock(state, pending['id'], 203))
                deadline = 203 + seconds
                self.assertEqual(state['deadline'], deadline)
                self.assertFalse(quest_start_pending_clock(state, pending['id'], 208))
                self.assertEqual(state['deadline'], deadline)
                quest_action(state, 'submit', {'option': 0}, 213)
                quest_action(state, 'reopen_answer', {}, 300)
                self.assertEqual(state['deadline'], 300 + seconds - 10)
                quest_action(state, 'submit', {'option': 0}, 302)
                quest_action(state, 'resolve', {}, 303)
                self.assertEqual(state['phase'], 'steal')
                steal = state['pending_clock']
                self.assertEqual(steal['seconds'], steal_seconds)
                self.assertNotEqual(steal['id'], pending['id'])
                self.assertIsNone(state['deadline'])
                with self.assertRaises(RuleError):
                    quest_start_pending_clock(state, pending['id'], 305)
                self.assertTrue(quest_start_pending_clock(state, steal['id'], 306))
                self.assertEqual(state['deadline'], 306 + steal_seconds)
                quest_action(state, 'submit', {'option': 1}, 307)
                quest_action(state, 'resolve', {}, 309)
                self.assertEqual(state['scores'], [0, 5])
                with self.assertRaises(RuleError):
                    quest_action(state, 'resolve', {}, 311)

    def test_custom_quest_timing_survives_class_defaults(self):
        state = tournament()
        state.update(instant=True, class_label='Tahdheeb Upper')
        quest_action(state, 'configure_timing', {'direct_seconds': 95, 'steal_seconds': 45}, 100)
        quest_action(state, 'select', {'tile': 0}, 101)
        self.assertEqual(state['deadline'], 196)
        with self.assertRaises(RuleError):
            quest_action(state, 'configure_timing', {'direct_seconds': 10, 'steal_seconds': 10}, 102)
        quest_action(state, 'submit', {'option': 0}, 103)
        quest_action(state, 'resolve', {}, 104)
        self.assertEqual(state['deadline'], 149)
        self.assertEqual(state['phase'], 'steal')

    def test_custom_quest_timing_validation_is_atomic(self):
        state = tournament()
        before = deepcopy(state)
        for direct, steal in ((0, 30), (30, 3601), (True, 30), (30, '20')):
            with self.assertRaises(RuleError):
                quest_action(state, 'configure_timing', {'direct_seconds': direct, 'steal_seconds': steal}, 100)
            self.assertEqual(state, before)

    def test_active_legacy_deadline_is_not_replaced(self):
        from .engine import advance_arena
        state = tournament()
        state.update(instant=True, class_label='Tahdheeb Upper', deadline=130)
        quest_select(state, 0, 0)
        quest_action(state, 'reveal_question', {}, 100)
        # Old client does not opt into readiness; next question uses new policy.
        self.assertEqual(state['deadline'], 160)
        self.assertNotIn('pending_clock', state)
        self.assertFalse(advance_arena(state, 'quest', 159))
        state['deadline'] = 130  # Existing in-progress legacy round.
        self.assertTrue(advance_arena(state, 'quest', 130))
        self.assertEqual(state['deadline'], 160)  # Newly opened steal receives 30s.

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

    def test_pending_confirmation_pauses_and_reopens_without_auto_scoring(self):
        from .engine import advance_arena
        s = tournament()
        s['instant'] = True
        quest_action(s, 'select', {'tile': 0}, 100)
        quest_action(s, 'submit', {'option': 0}, 105)
        self.assertEqual(s['phase'], 'answer')
        self.assertEqual(s['scores'], [0, 0])
        self.assertIsNone(s['deadline'])
        self.assertEqual(s['pending_remaining'], 25)
        self.assertFalse(advance_arena(s, 'quest', 1000))
        public = projection(s, 'quest', 'display', 1000)
        self.assertEqual(public['selected_answer'], 0)
        self.assertNotIn('correct', public['question'])
        quest_action(s, 'reopen_answer', {}, 1000)
        self.assertEqual(s['deadline'], 1025)
        self.assertEqual(s['answer_generation'], 1)
        quest_action(s, 'submit', {'option': 1}, 1002)
        quest_action(s, 'resolve', {}, 2000)
        self.assertEqual(s['scores'], [10, 0])
        self.assertFalse(advance_arena(s, 'quest', 3000))
        self.assertEqual(s['phase'], 'reveal')
        with self.assertRaises(RuleError):
            quest_action(s, 'resolve', {}, 3000)
        quest_action(s, 'next', {}, 3001)
        self.assertEqual(s['phase'], 'board')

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

    def test_lesson_order_for_both_brackets(self):
        from .engine import lesson_day
        self.assertEqual(lesson_day('[camp] Textbook Day 07 p. 22'), 7)
        self.assertEqual(lesson_day('Report Day 2'), 0)
        self.assertEqual(lesson_day('[camp] Day 14'), 0)
        for prelim in (False, True):
            pool = [dict(q(i), camp=i<33, lesson_day=1+i//5) for i in range(110)]
            state = quest_state(list(range(8)), pool, list(range(11)), 10, 5, 10, 30, 15, prelim)
            days = [sorted(q['lesson_day'] for q in state['bank'][i:i+10] if q['camp'])
                    for i in range(0, len(state['bank']), 10)]
            self.assertTrue(all(len(group)==3 for group in days))
            self.assertTrue(all(a[-1]<=b[0] for a,b in zip(days,days[1:])))
            self.assertEqual((days[0][0],days[-1][-1]), (1,7))

    def test_source_balance_and_shortages(self):
        for size in (10, 20, 30):
            for count in (size*21//10-1, size*21//10, size*21//10+1):
                pool = [dict(q(i), camp=i<count) for i in range(7*size)]
                args = (list(range(8)), pool, list(range(7)), 10, 5, size, 30, 15)
                if count != size*21//10:
                    with self.assertRaises(RuleError):
                        quest_state(*args)
                    continue
                bank = quest_state(*args)['bank']
                self.assertEqual(len({item['id'] for item in bank}), 7*size)
                for start in range(0, len(bank), size):
                    self.assertEqual(sum(item['camp'] for item in bank[start:start+size]), size*3//10)

    def test_tournament_bracket_and_tiebreak(self):
        self.play_bracket(tournament(), 7)

    def test_preliminaries_seed_every_house_once_and_keep_the_mix(self):
        bank = [dict(q(i), camp=i<33) for i in range(110)]
        s = quest_state([dict(id=i) for i in range(8)], bank, [q(i) for i in range(110,121)],
                        10, 5, 10, 30, 15, preliminaries=True)
        self.play_bracket(s, 11)
        self.assertEqual(sorted(t['id'] for pair in s['pairs'][4:8] for t in pair), list(range(8)))
        for i, pair in enumerate(s['pairs'][4:8]):
            self.assertEqual(pair[0], s['matches'][i]['winner'])
            self.assertNotIn(pair[1], s['pairs'][i])
        self.assertEqual(len({r['question'] for h in s['match_history'] for r in h}),121)

    def play_bracket(self, s, count):
        for match in range(count):
            if match:
                quest_action(s, 'start_match', {}, 100)
            self.assertEqual(sum(q['camp'] for q in s['board']), 3)
            for tile in range(10):
                quest_select(s, tile, s['active'])
                quest_action(s, 'reveal_question', {}, 100)
                quest_submit(s, 1, s['active'], 110)
                quest_action(s, 'resolve', {}, 110)
                quest_action(s, 'next', {}, 110)
            self.assertEqual(s['phase'], 'board')
            self.assertEqual(len(s['board']), 11)
            quest_select(s, 10, s['active'])
            quest_action(s, 'reveal_question', {}, 100)
            quest_submit(s, 1, s['active'], 110)
            quest_action(s, 'resolve', {}, 110)
            quest_action(s, 'next', {}, 110)
            self.assertEqual(len(s['matches']), match + 1)
        self.assertEqual(s['phase'], 'finished')
        self.assertIn('winner', s)

    def test_switch_pending_fixtures_preserves_bracket_decks_and_results(self):
        for preliminaries, order in (
            (False, [2, 0, 3, 1, 5, 4, 6]),
            (True, [2, 0, 3, 1, 7, 5, 4, 6, 9, 8, 10]),
        ):
            with self.subTest(preliminaries=preliminaries):
                initial = tournament()
                if preliminaries:
                    initial = quest_state(initial['teams'], [dict(q(i), camp=i<33) for i in range(110)],
                                          [q(i) for i in range(110,121)], 10, 5, 10, 30, 15, True,
                                          fixed_pairings=True)
                state = initial
                bank = list(state['bank'])
                original = deepcopy(state['pairs'])
                results = {}
                for index, fixture in enumerate(order):
                    self.assertIn(fixture, projection(state, 'quest', 'host', 0)['available_fixtures'])
                    self.assertNotIn('available_fixtures', projection(state, 'quest', 'display', 0))
                    quest_action(state, 'switch_fixture', {'fixture': fixture}, 0)
                    self.assertEqual(state['match'], fixture)
                    self.assertEqual(state['board'], bank[fixture*10:(fixture+1)*10])
                    self.assertEqual(state['pairs'][:4], original)
                    if state['phase'] == 'between':
                        quest_action(state, 'start_match', {}, 0)
                    for tile in range(11):
                        quest_action(state, 'select', {'tile': tile}, 1)
                        quest_action(state, 'reveal_question', {}, 1)
                        quest_submit(state, 1, state['active'], 2)
                        quest_action(state, 'resolve', {}, 2)
                        if tile == 0:
                            before = deepcopy(state)
                            with self.assertRaises(RuleError):
                                quest_action(state, 'switch_fixture', {'fixture': fixture}, 2)
                            self.assertEqual(state, before)
                        quest_action(state, 'next', {}, 3)
                    finished = state['matches'][-1]
                    self.assertEqual(finished['fixture'], fixture)
                    results[fixture] = finished['winner']
                    if index < len(order)-1:
                        with self.assertRaises(RuleError):
                            quest_action(state, 'switch_fixture', {'fixture': fixture}, 4)
                offset = 4 if preliminaries else 0
                self.assertEqual(state['pairs'][offset+4:offset+6],
                                 [[results[offset], results[offset+1]], [results[offset+2], results[offset+3]]])
                self.assertEqual(state['pairs'][offset+6], [results[offset+4], results[offset+5]])
                self.assertEqual(state['winner'], results[offset+6])
                self.assertEqual(len({row['question'] for history in state['match_history'] for row in history}), len(order)*11)
                self.assertEqual(state['phase'], 'finished')

    def test_legacy_completed_fixture_without_slot_remains_compatible(self):
        state = tournament()
        for tile in range(11):
            quest_action(state, 'select', {'tile': tile}, 0)
            quest_action(state, 'reveal_question', {}, 0)
            quest_submit(state, 1, state['active'], 1)
            quest_action(state, 'resolve', {}, 1)
            quest_action(state, 'next', {}, 1)
        state['matches'][0].pop('fixture')  # saved events predating fixture switching
        before = deepcopy(state['matches'])
        quest_action(state, 'switch_fixture', {'fixture': 3}, 0)
        self.assertEqual(state['match'], 3)
        self.assertEqual(state['matches'], before)
        with self.assertRaises(RuleError):
            quest_action(state, 'switch_fixture', {'fixture': 0}, 0)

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

    def test_kahoot_pause_preserves_timer_and_blocks_answers(self):
        s = live_state([q(1)], 20)
        s['players']['1'] = dict(label='Player', score=0)
        live_action(s,'start',100)
        live_action(s,'pause',105)
        with self.assertRaises(RuleError):
            live_answer(s,'1',1,110)
        with self.assertRaises(RuleError):
            live_action(s,'resolve',140)
        live_action(s,'resume',160)
        self.assertEqual(s['deadline'],175)
        live_answer(s,'1',1,160)
        live_action(s,'resolve',175)
        self.assertEqual(s['players']['1']['score'],875)
        live_action(s,'end',176)
        self.assertEqual(s['phase'],'finished')


class QuestRotationTests(unittest.TestCase):
    def pool(self, general=250):
        return [dict(q(i), camp=False, subject=str(i % 6)) for i in range(general)] + [
            dict(q(10000+i), camp=True, lesson_day=i//6+1) for i in range(42)]

    def state(self, pool, **kwargs):
        return quest_state([dict(id=i) for i in range(8)], pool, [q(20000+i) for i in range(11)],
                           10, 5, 20, 30, 15, **kwargs)

    def test_unplayed_refresh_freezes_completed_fixture_and_all_camp_slots(self):
        import random
        from .engine import refresh_quest_general
        old = self.state(self.pool(98))
        before = deepcopy(old)
        # A completed previous fixture remains untouched.
        old['matches'] = [{'fixture': 0}]
        old['match'] = 1
        old['board'] = old['bank'][20:40]
        pool = self.pool()
        self.assertTrue(refresh_quest_general(old, pool, {}, random.Random(321)))
        self.assertEqual(old['bank'][:20], before['bank'][:20])
        self.assertEqual(old['ties'], before['ties'])
        self.assertEqual([q for q in old['bank'] if q['camp']], [q for q in before['bank'] if q['camp']])
        self.assertTrue(any(q['id'] >= 98 and q['id'] < 10000 for q in old['bank'][20:]))
        self.assertEqual(len({q['id'] for q in old['bank']}), 140)
        self.assertTrue(all(sum(q['camp'] for q in old['bank'][i:i+20]) == 6 for i in range(0,140,20)))
        self.assertEqual(old['board'], old['bank'][20:40])
        self.assertFalse(refresh_quest_general(old, pool, {}, random.Random(321)))
        # A newly approved question does not permit redrawing an opened fixture.
        quest_select(old, 0, 0)
        quest_action(old, 'reveal_question', {}, 42)
        active = deepcopy(old)
        self.assertFalse(refresh_quest_general(old, self.pool(251), {}, random.Random(321)))
        self.assertEqual(old, active)

    def test_rotation_prioritises_actual_exposure_and_retains_reset_history(self):
        from .engine import quest_exposures
        pool = self.pool(100)
        first = self.state(pool, single_match=True, usage={})
        for tile in range(8):
            quest_action(first, 'select', {'tile':tile}, tile*40)
            quest_action(first, 'reveal_question', {}, tile*40)
            quest_submit(first, first['question']['correct'], first['active'], tile*40+1)
            quest_action(first, 'resolve', {}, tile*40+2)
            quest_action(first, 'next', {}, tile*40+3)
        usage = quest_exposures(first, 0)
        self.assertEqual(len(usage), 8)
        ids = [q['id'] for q in first['board']]
        second = self.state(pool, single_match=True, usage=usage, previous=ids)
        second['quest_usage_archive'] = usage
        self.assertTrue(set(ids).isdisjoint(q['id'] for q in second['board'] if not q['camp']))
        self.assertEqual(quest_exposures(second, 0), usage)
        quest_select(second, 0, 0)
        quest_action(second, 'reveal_question', {}, 400)
        latest = quest_exposures(second, 0)
        self.assertEqual(sum(v[0] for v in latest.values()), 9)
        self.assertEqual(latest[str(second['question']['id'])][1],400)

class ConfigurableGameTests(unittest.TestCase):
    def test_fixture_size_change_keeps_other_decks_and_history(self):
        from .engine import configure_quest_fixture, fixture_spans, load_fixture, refresh_quest_general
        import random
        source = QuestRotationTests().pool()
        s = QuestRotationTests().state(source, fixed_pairings=True)
        first, other = deepcopy(s['bank'][:20]), deepcopy(s['bank'][40:])
        s['matches'] = [{'fixture': 0, 'scores': [10, 0]}]
        s['match_history'] = [[{'question':first[0]['id']}]]
        load_fixture(s, 1, 'between')
        configure_quest_fixture(s, 10, 45, 12, source, {})
        self.assertEqual(s['round_size'], 10)
        self.assertEqual(sum(q['camp'] for q in s['board']), 3)
        self.assertEqual(s['bank'][:20], first)
        self.assertEqual(s['bank'][30:], other)
        self.assertEqual(s['matches'], [{'fixture': 0, 'scores': [10, 0]}])
        configure_quest_fixture(s, 20, 45, 12, source, {})
        self.assertEqual(sum(q['camp'] for q in s['board']), 6)
        self.assertEqual(s['bank'][:20], first)
        self.assertEqual(s['bank'][40:], other)
        self.assertEqual(len({q['id'] for q in s['bank']}), len(s['bank']))
        # An extra large match requires sufficient unreserved camp questions.
        previous = deepcopy(s)
        with self.assertRaises(RuleError):
            configure_quest_fixture(s, 30, 45, 12, source, {})
        self.assertEqual(s, previous)
        configure_quest_fixture(s, 10, 45, 12, source, {})
        refresh_quest_general(s, QuestRotationTests().pool(251), {}, random.Random(9))
        self.assertEqual(s['bank'][:20], first)
        self.assertEqual(len({q['id'] for q in s['bank']}), len(s['bank']))
        self.assertEqual([end-start for start,end in fixture_spans(s)], [20,10,20,20,20,20,20])
        self.assertEqual(s['board'], s['bank'][20:30])
        quest_action(s,'start_match',{},100)
        quest_select(s,0,s['active'])
        quest_action(s,'reveal_question',{},100)
        self.assertEqual(s['deadline'],145)
        with self.assertRaises(RuleError):
            configure_quest_fixture(s,20,30,15,source,{})
        quest_submit(s,0,s['active'],101)
        quest_action(s,'resolve',{},102)
        self.assertEqual(s['deadline'],114)

    def test_live_answer_revision_and_final_choice_only(self):
        from .engine import advance_arena, live_command
        for fmt in ('classic','sprint'):
            with self.subTest(fmt=fmt):
                s=live_state([q(1)],20)
                s.update(format=fmt,players={'1':dict(label='Guest',score=0)})
                live_command(s,'start',100)
                live_answer(s,'1',0,102,0)
                self.assertFalse(advance_arena(s,'live',103))
                self.assertEqual(s['players']['1']['score'],0)
                live_answer(s,'1',1,110,1)
                out=projection(s,'live','player',111,SimpleNamespace(pk=1))
                self.assertEqual(out['answer_revision'],2)
                self.assertEqual(out['selected_answer'],1)
                self.assertTrue(out['can_change_answer'])
                self.assertNotIn('correct',out['question'])
                with self.assertRaises(RuleError):
                    live_answer(s,'1',0,111,1)
                live_answer(s,'1',1,112,1)  # Lost response is idempotent.
                self.assertEqual(s['answers']['1']['points'],750)
                with self.assertRaises(RuleError):
                    live_answer(s,'1',0,121,2)
                if fmt=='classic':
                    live_command(s,'resolve',120)
                else:
                    self.assertTrue(advance_arena(s,'live',120))
                self.assertEqual(s['players']['1']['score'],750)
                self.assertEqual(len(s['history']),1)
