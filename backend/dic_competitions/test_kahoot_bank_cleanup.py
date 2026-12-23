from datetime import date
from io import StringIO

from django.contrib.auth import get_user_model
from django.core.management import call_command
from django.core.management.base import CommandError
from django.test import TestCase, override_settings
from rest_framework.test import APIClient

from dic.models import AcademicClass, CampEdition

from .kahoot_bank import APTITUDE_REFERENCE
from .models import Event, Question
from .views import kahoot_availability, questions


class KahootBankCleanupTests(TestCase):
    def test_retired_pack_is_excluded_and_can_be_deleted_without_touching_results(self):
        edition = CampEdition.objects.create(name='Kahoot bank test', year=2091,
            camp_start_date=date(2091, 12, 23), camp_end_date=date(2091, 12, 28))
        user = get_user_model().objects.create_user('bank-reviewer')
        defaults = dict(edition=edition, options=['A', 'B', 'C', 'D'], correct=0,
                        approved_by=user, created_by=user)
        aptitude = Question.objects.create(**defaults, bank='live', prompt='Calculate a percentage',
                                           reference=APTITUDE_REFERENCE)
        quran = Question.objects.create(**defaults, bank='live', prompt='Qur’an question',
                                        reference='Qur’an reference')
        outside_kahoot = Question.objects.create(**defaults, bank='tie', prompt='Separate bank question',
                                                 reference=APTITUDE_REFERENCE)
        snapshot = {'phase': 'lobby', 'bank': [{'id': aptitude.pk, 'prompt': aptitude.prompt}]}
        game = Event.objects.create(edition=edition, kind='live', name='Existing game',
                                    created_by=user, state=snapshot)
        self.assertEqual([row['id'] for row in questions(edition, 'live')], [quran.pk])
        self.assertEqual(kahoot_availability(edition), {'live': 1})
        call_command('remove_dic_kahoot_aptitude', edition=edition.pk, stdout=StringIO())
        self.assertTrue(Question.objects.filter(pk=aptitude.pk).exists())
        with self.assertRaises(CommandError):
            call_command('remove_dic_kahoot_aptitude', edition=edition.pk, apply=True, stdout=StringIO())
        snapshot.update(phase='finished', history=[{'score': 17}])
        Event.objects.filter(pk=game.pk).update(state=snapshot)
        for _ in range(2):
            call_command('remove_dic_kahoot_aptitude', edition=edition.pk, apply=True, stdout=StringIO())
        self.assertFalse(Question.objects.filter(pk=aptitude.pk).exists())
        self.assertEqual(Question.objects.filter(pk__in=[quran.pk, outside_kahoot.pk]).count(), 2)
        game.refresh_from_db()
        self.assertEqual(game.state, snapshot)

@override_settings(DIC_COMPETITIONS_ENABLED=True)
class KahootBankSafeguardAPITests(TestCase):
    def setUp(self):
        self.edition = CampEdition.objects.create(
            name='Synthetic bank API', year=2092,
            camp_start_date=date(2092, 12, 23), camp_end_date=date(2092, 12, 28),
        )
        self.camp_class = AcademicClass.objects.create(edition=self.edition, name='Dawah')
        self.user = get_user_model().objects.create_superuser('bank-api-host', password='synthetic-only')
        self.host = APIClient()
        self.host.force_login(self.user)
        query = f'?edition={self.edition.pk}'
        self.bank_url = '/api/v1/dic/operations/competitions/bank/' + query
        self.events_url = '/api/v1/dic/operations/competitions/events/' + query
        self.roster_url = '/api/v1/dic/operations/competitions/roster/' + query

    def row(self, bank, prompt, reference='Qur’an reference'):
        return dict(bank=bank, prompt=prompt, reference=reference,
                    options=['A', 'B', 'C', 'D'], correct=0)

    def question(self, bank, prompt, reference='Qur’an reference', approved=True):
        return Question.objects.create(
            edition=self.edition, created_by=self.user,
            approved_by=self.user if approved else None,
            **self.row(bank, prompt, reference),
        )

    def test_studio_blocks_import_and_approval_of_retired_pack(self):
        # Both regular and case/whitespace-variant imports must fail, and a
        # partially valid bulk import must be atomic.
        for bank in ('live', 'live:Dawah'):
            with self.subTest(bank=bank):
                response = self.host.post(self.bank_url, dict(rows=[
                    self.row(bank, 'Allowed first row'),
                    self.row(bank, 'Retired exercise', '  ' + APTITUDE_REFERENCE.upper() + '  '),
                ]), format='json')
                self.assertEqual(response.status_code, 400, response.data)
                self.assertIn('retired', str(response.data))
                self.assertFalse(Question.objects.filter(edition=self.edition).exists())
        retired = self.question('live', 'Old draft', APTITUDE_REFERENCE, approved=False)
        islamic = self.question('live:Dawah', 'Allowed Islamic draft', approved=False)
        studio = self.host.get(self.bank_url)
        self.assertEqual(studio.status_code, 200, studio.data)
        self.assertEqual({row['id'] for row in studio.json()['rows']}, {islamic.pk})
        blocked = self.host.post(self.bank_url, dict(action='approve_bulk',
            ids=[islamic.pk, retired.pk], confirmed=True), format='json')
        self.assertEqual(blocked.status_code, 400, blocked.data)
        islamic.refresh_from_db()
        self.assertIsNone(islamic.approved_by_id)
        retired.refresh_from_db()
        self.assertIsNone(retired.approved_by_id)
        # Even editing a hidden, retired draft through its direct ID cannot
        # reclassify it into the active bank.
        blocked_edit = self.host.post(self.bank_url, dict(rows=[
            dict(self.row('live', 'Renamed retired draft'), id=retired.pk)
        ]), format='json')
        self.assertEqual(blocked_edit.status_code, 404, blocked_edit.data)
        allowed = self.host.post(self.bank_url, dict(rows=[
            self.row('live:Dawah', 'Valid new class question')
        ]), format='json')
        self.assertEqual(allowed.status_code, 201, allowed.data)
        approved = self.host.post(self.bank_url, dict(action='approve', id=islamic.pk), format='json')
        self.assertEqual(approved.status_code, 200, approved.data)

    def test_classic_sprint_and_replays_draw_only_eligible_bank_questions(self):
        open_good = self.question('live', 'Open Islamic question')
        self.question('live', 'Old open calculation', APTITUDE_REFERENCE)
        class_good = self.question('live:Dawah', 'Class Islamic question')
        self.question('live:Dawah', 'Old class calculation', APTITUDE_REFERENCE.lower())
        # Matching reference in a non-Kahoot bank is deliberately unaffected.
        quest = self.question('Dawah', 'Quest question', APTITUDE_REFERENCE)
        historical = Event.objects.create(
            edition=self.edition, kind='live', name='Finished historical game',
            created_by=self.user, state={'phase': 'finished', 'history': [{'score': 17}]},
        )
        initial_state = historical.state.copy()
        roster = self.host.get(self.roster_url)
        self.assertEqual(roster.status_code, 200, roster.data)
        self.assertEqual(roster.json()['kahoot_availability'], {'live': 1, 'live:Dawah': 1})
        self.assertEqual([row['id'] for row in questions(self.edition, 'Dawah')], [quest.pk])
        for format_name in ('classic', 'sprint'):
            for fields, expected in (
                ({'mode': 'standalone'}, open_good.pk),
                ({'mode': 'classroom', 'class_id': self.camp_class.pk}, class_good.pk),
            ):
                for _ in range(2):  # Fresh replay uses the same guarded deck path.
                    response = self.host.post(self.events_url, dict(kind='live',
                        name='Bank-safe game', format=format_name, questions=1, **fields), format='json')
                    self.assertEqual(response.status_code, 201, response.data)
                    game = Event.objects.get(pk=response.json()['id'])
                    self.assertEqual([row['id'] for row in game.state['bank']], [expected])
                    unavailable = self.host.post(self.events_url, dict(kind='live',
                        name='Concurrent game', format=format_name, questions=1, **fields), format='json')
                    self.assertEqual(unavailable.status_code, 400, unavailable.data)
                    game.state.update(phase='finished', index=0)
                    game.save(update_fields=['state'])
        historical.refresh_from_db()
        self.assertEqual(historical.state, initial_state)
        self.assertEqual(Question.objects.filter(edition=self.edition).count(), 5)
