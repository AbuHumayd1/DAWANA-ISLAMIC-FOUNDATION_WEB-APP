from unittest import TestCase

from . import recitation as rec
from .engine import RuleError


class PassageAllocationTests(TestCase):
    def test_bundled_windows_cover_every_juz_and_category(self):
        self.assertEqual(len(rec.verses()), 6236)
        for juz in range(1, 31):
            for parts in ([juz], [juz, juz % 30 + 1], [juz, juz % 30 + 1, (juz + 5) % 30 + 1]):
                deck = rec.draw(parts)
                self.assertEqual(len(deck), 4 if len(parts) == 1 else 6)
                for part in parts:
                    self.assertEqual(sum(rec.verses()[q[0]][0] == part for q in deck), len(deck) // len(parts))
                self.assert_no_overlaps(deck)
                for first, last in deck:
                    rows = rec.verses()[first:last+1]
                    self.assertEqual(len({r[0] for r in rows}), 1)
                    self.assertFalse({r[1] for r in rows} & rec.EXCLUDED)
                    self.assertEqual(len(rec.passage([first, last])['lines']), 10 if len(parts) == 1 else 15)

    def assert_no_overlaps(self, deck):
        rows = sorted(rec.passage_bounds(q) for q in deck)
        self.assertTrue(all(a[1] < b[0] for a, b in zip(rows, rows[1:])))

    def test_registration_prevents_global_overlap_and_preserves_existing_deck(self):
        s = rec.setup([1, 2, 3])
        rec.register(s, 'a', 'A', [1])
        original = s['decks']['a'].copy()
        rec.register(s, 'b', 'B', [1])
        rec.register(s, 'a', 'A again', [1])
        self.assertEqual(s['decks']['a'], original)
        self.assert_no_overlaps([q for deck in s['decks'].values() for q in deck])
        rec.validate_decks(s)
        s['decks']['b'] = original
        with self.assertRaisesRegex(RuleError, 'overlap'):
            rec.validate_decks(s)

    def test_configured_thirds_and_safe_failure_when_capacity_exhausted(self):
        s = rec.setup([1, 2, 3])
        policy = ['beginning', 'middle', 'end', 'anywhere']
        rec.set_distribution(s, rec.CATEGORIES[0], policy)
        rec.register(s, 'a', 'A', [1])
        labels = {rec.window_region(1, *rec.passage_bounds(q)) for q in s['decks']['a']}
        self.assertTrue(set(policy[:3]) <= labels)
        with self.assertRaisesRegex(RuleError, 'cannot change'):
            rec.set_distribution(s, rec.CATEGORIES[0], ['anywhere'] * 4)
        with self.assertRaisesRegex(RuleError, 'insufficient distinct passages'):
            rec.draw([1], reserved=[q[:2] for q in rec.candidates(1, 10)])

    def test_lifecycle_does_not_mutate_state_when_capacity_fails(self):
        s = rec.setup([1, 2, 3])
        s['decks']['existing'] = [q[:2] for q in rec.candidates(1, 10)]
        with self.assertRaises(RuleError):
            rec.register(s, 'new', 'New', [1])
        self.assertNotIn('new', s['decks'])
        self.assertEqual(s['entries'], [])
