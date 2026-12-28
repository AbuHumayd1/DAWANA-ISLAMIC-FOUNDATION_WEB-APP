from collections import Counter
from random import Random
from unittest import TestCase

from .live_selection import select, usage
from .engine import advance_arena, live_command, live_state


class LiveSelectionTests(TestCase):
    def test_edition_states_prioritize_unseen_and_keep_active_reserved(self):
        history = [
            (1, {'phase': 'finished', 'index': 0, 'bank': [{'id': 1}], 'question_usage_archive': {'2': [2, 1]}}, 3),
            (2, {'phase': 'lobby', 'bank': [{'id': 3}], 'counts_toward_leaderboard': False}, 4),
            (3, {'phase': 'finished', 'bank': [{'id': 4}], 'rehearsal': True}, 5),
        ]
        counts, active, last = usage(history)
        self.assertEqual(counts, {1: 1, 2: 2})
        self.assertEqual(active, {3})
        pool = [{'id': i} for i in range(1, 5)]
        self.assertEqual(select(pool, 3, counts, active, False, Random(3)), [{'id': 4}])
        self.assertEqual({q['id'] for q in select(pool, 2, counts, active, True, Random(3))}, {1, 4})
        self.assertEqual(usage(history, exclude_event=2)[1], set())

    def test_actual_classic_and_sprint_transitions_record_presentation_not_allocation(self):
        bank = [{'id': 10}, {'id': 11}, {'id': 12}]
        for fmt in ('classic', 'sprint'):
            state = live_state(bank, 10)
            state.update(format=fmt, players={'guest': {'label': 'Guest', 'score': 0}})
            self.assertEqual(usage([(1, state, 2)])[0], {})
            live_command(state, 'start', 100)
            self.assertEqual(usage([(1, state, 2)])[2], {10: 100})
            if fmt == 'sprint':
                advance_arena(state, 'live', 110)
            else:
                live_command(state, 'resolve', 110)
                live_command(state, 'leaderboard', 110)
                live_command(state, 'start', 125)
            self.assertEqual(usage([(1, state, 2)])[2], {10: 100, 11: 110 if fmt == 'sprint' else 125})

    def test_hundred_games_per_pool_cover_all_375_with_no_repeated_question_per_deck(self):
        rng = Random(2026)
        counts = Counter()
        for pool_id in range(5):
            pool = [{'id':pool_id*75+i, 'subject': str(i%11), 'difficulty': str(i%3)} for i in range(75)]
            known_old = {q['id'] for q in pool[:15]}
            first_cycle_seen = set()
            total_for_pool = 0
            for turn in range(100):
                size = 15 if turn % 2 == 0 else 12
                deck = select(pool, size, counts, set(), True, rng)
                ids = {q['id'] for q in deck}
                self.assertEqual(len(ids), size)
                if total_for_pool + size <= 75:
                    self.assertTrue(ids.isdisjoint(first_cycle_seen))
                    first_cycle_seen.update(ids)
                else:
                    still_unseen = {q['id'] for q in pool if not counts[q['id']]}
                    self.assertTrue(still_unseen.issubset(ids))
                counts.update(ids)
                total_for_pool += size
            frequencies = [counts[q['id']] for q in pool]
            self.assertEqual((min(frequencies), max(frequencies)), (18, 18))
            self.assertEqual(len(set(counts) & ({q['id'] for q in pool} - known_old)), 60)
        self.assertEqual((len(counts), sum(counts.values())), (375, 6750))
