"""Prepared, NOT executed: requires separately approved isolated PostgreSQL setup.

Do not run against an existing application database. A normal Django test runner
can apply pending migrations, including dic.0027, unless its migration setup is
explicitly constrained. This module does not create or migrate any DB on import.
"""
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta, timezone as dt_timezone
from decimal import Decimal
from unittest.mock import patch
from uuid import uuid4
from django.contrib.auth import get_user_model
from django.db import close_old_connections
from django.test import TestCase, TransactionTestCase
from rest_framework.exceptions import ValidationError
from dic.test_participant_portal import PortalFixtures
from dic.models import CampCheckIn, CampEdition, House, HouseAllocation, HouseScoreTransaction, DICAdminAuditEvent
from dic.activity_scoring import record_activity, record_daily_batch, record_daily_activity_batch
from dic.activity_scoring_api import camper_scores, daily_summary
from dic.scoring_services import reverse_score, combined_leaderboard, scoring_houses, record_score
from .models import ActivityAward
from dic.scoring_catalogue import activity_for


class AwardFixtures(PortalFixtures):
    def setUp(self):
        PortalFixtures.setUp(self)
        self.day = date(2026, 10, 25)
        self.edition.year = 2026
        self.edition.camp_start_date = self.day - timedelta(days=6)
        self.edition.camp_end_date = self.day + timedelta(days=1)
        self.edition.housing_age_reference_date = date(2026, 12, 23)
        self.edition.save()
        self.clock = patch('dic.activity_scoring.timezone.localdate', return_value=self.day)
        self.clock.start()
        self.addCleanup(self.clock.stop)
        self.actor = get_user_model().objects.create_user(username='synthetic-activity-officer', is_staff=True, is_superuser=True)
        self.house = House.objects.create(edition=self.edition, name='Synthetic house one', gender='male', capacity=30)
        self.other_house = House.objects.create(edition=self.edition, name='Synthetic house two', gender='male', capacity=30)
        self.allocation = HouseAllocation.objects.create(edition=self.edition, participant=self.item.participant,
            house=self.house, source='admin', status='allocated')
        CampCheckIn.objects.create(edition=self.edition, participant=self.item.participant,
            checked_in_by=self.actor, checked_in_at=datetime.combine(self.edition.camp_start_date, datetime.min.time(), tzinfo=dt_timezone.utc))

    def award(self, code='SAL01', **extra):
        data = dict(activity=code, date=self.day, participant=self.item.participant_id,
            slot='fajr' if code.startswith('SAL0') and code in ('SAL01', 'SAL02', 'SAL03') else '',
            note='Synthetic verified achievement', verified=True, request_id=uuid4())
        data.update(extra)
        return record_activity(self.edition, self.actor, data)


class LegacyPolicyFixtures(AwardFixtures):
    # Generate pre-policy-change synthetic history using the preserved legacy
    # evaluator. Only this test fixture substitutes the retired catalogue.
    def setUp(self):
        super().setUp()
        legacy = patch('dic.activity_scoring.active_activity_for', side_effect=activity_for)
        legacy.start()
        self.addCleanup(legacy.stop)


class ActivityAwardIntegrationTests(LegacyPolicyFixtures, TestCase):
    def test_one_contribution_idempotency_prayer_exclusion_and_reversal(self):
        request_id = uuid4()
        award, created = self.award(request_id=request_id)
        repeated, created_again = self.award(request_id=request_id)
        self.assertTrue(created)
        self.assertFalse(created_again)
        self.assertEqual(repeated.pk, award.pk)
        with self.assertRaises(ValidationError):
            self.award('SAL02')
        self.award('SAL03')
        self.assertEqual(ActivityAward.objects.count(), 2)
        self.assertEqual(HouseScoreTransaction.objects.count(), 2)
        self.assertEqual(camper_scores(self.item, 1)['total'], 5)
        reverse_score(self.edition, self.actor, award.ledger_entry_id, dict(reason='Synthetic correction', request_id=uuid4()))
        self.assertEqual(camper_scores(self.item, 1)['total'], 2)
        self.assertEqual(ActivityAward.objects.count(), 2)
        self.assertEqual(HouseScoreTransaction.objects.count(), 3)

    def test_transfer_preserves_original_credit_and_current_house_scope(self):
        first, _ = self.award()
        self.allocation.status = 'reassigned'
        self.allocation.save(update_fields=['status'])
        HouseAllocation.objects.create(edition=self.edition, participant=self.item.participant,
            house=self.other_house, source='admin', status='allocated')
        second, _ = self.award('SAL03')
        first.refresh_from_db()
        self.assertEqual(first.house_id, self.house.pk)
        self.assertEqual(second.house_id, self.other_house.pk)
        scores = camper_scores(self.item, 1)
        self.assertEqual(scores['total'], 5)
        self.assertEqual(scores['house'], self.other_house.name)
        self.assertEqual(scores['house_leaderboard'][0]['points'], 2)

    def test_failed_award_rolls_back_ledger_and_audit(self):
        before = DICAdminAuditEvent.objects.count()
        with patch('dic.activity_scoring.ActivityAward.objects.create', side_effect=RuntimeError('Synthetic failure after ledger insertion')):
            with self.assertRaises(RuntimeError):
                self.award()
        self.assertEqual(HouseScoreTransaction.objects.count(), 0)
        self.assertEqual(ActivityAward.objects.count(), 0)
        self.assertEqual(DICAdminAuditEvent.objects.count(), before)

    def test_daily_caps_and_same_task_cannot_be_relabelled(self):
        self.award('SRV01', slot='task-one')
        with self.assertRaises(ValidationError):
            self.award('SRV06', slot='task-one')
        self.award('SRV02', slot='task-two')
        with self.assertRaises(ValidationError):
            self.award('SRV05', slot='task-three')
        self.award('CHR02', slot='incident-one')
        self.assertEqual(camper_scores(self.item, 1)['total'], 15)

    def test_missing_arrival_rejects_without_posting(self):
        # Synthetic test row only, rolled back by the isolated test transaction.
        CampCheckIn.objects.filter(participant=self.item.participant).delete()
        with self.assertRaises(ValidationError):
            self.award()
        self.assertFalse(HouseScoreTransaction.objects.exists())

    def test_collective_bonus_is_not_personal_and_cannot_repeat(self):
        data = dict(activity='HSP02', date=self.day, house=self.house.pk, verified=True,
            attendees=[self.item.participant_id], exemptions=[], note='Synthetic verified attendance', request_id=uuid4())
        award, created = record_activity(self.edition, self.actor, data)
        self.assertTrue(created)
        self.assertIsNone(award.participant_id)
        self.assertEqual(award.ledger_entry.points, 10)
        self.assertEqual(camper_scores(self.item, 1)['total'], 0)
        with self.assertRaises(ValidationError):
            record_activity(self.edition, self.actor, {**data, 'request_id': uuid4()})

    def test_milestone_requires_underlying_awards_and_protects_reversal(self):
        with self.assertRaises(ValidationError):
            self.award('MIL01')
        sources = [self.award('SAL06', date=self.day - timedelta(days=i))[0] for i in range(3)]
        milestone, _ = self.award('MIL01')
        with self.assertRaises(ValidationError):
            self.award('MIL01')
        with self.assertRaises(ValidationError):
            reverse_score(self.edition, self.actor, sources[0].ledger_entry_id, dict(reason='Synthetic correction', request_id=uuid4()))
        reverse_score(self.edition, self.actor, milestone.ledger_entry_id, dict(reason='Synthetic bonus correction', request_id=uuid4()))
        reverse_score(self.edition, self.actor, sources[0].ledger_entry_id, dict(reason='Synthetic source correction', request_id=uuid4()))


class ActivityAwardConcurrencyTests(LegacyPolicyFixtures, TransactionTestCase):
    def test_competing_requests_cannot_exceed_service_cap(self):
        self.award('SRV01', slot='first-task')
        edition_id, actor_id, pid, day = self.edition.pk, self.actor.pk, self.item.participant_id, self.day
        def submit(task):
            close_old_connections()
            try:
                record_activity(CampEdition.objects.get(pk=edition_id), get_user_model().objects.get(pk=actor_id),
                    dict(activity='SRV02', date=day, participant=pid, slot=task, verified=True,
                        note='Synthetic concurrent task', request_id=uuid4()))
                return 'recorded'
            except ValidationError:
                return 'rejected'
            finally:
                close_old_connections()
        with ThreadPoolExecutor(max_workers=2) as executor:
            outcomes = list(executor.map(submit, ['second-task', 'third-task']))
        self.assertCountEqual(outcomes, ['recorded', 'rejected'])
        self.assertEqual(sum(ActivityAward.objects.values_list('ledger_entry__points', flat=True)), 10)


class DailyAwardIntegrationTests(AwardFixtures, TestCase):
    def daily(self, code='D26I01', **extra):
        return self.award(code, **extra)

    def test_active_limits_reversal_and_replay_preserve_ledger(self):
        ref = uuid4()
        original, created = self.daily(request_id=ref)
        self.assertTrue(created)
        self.assertEqual(self.daily(request_id=ref), (original, False))
        with self.assertRaises(ValidationError):
            self.daily()
        self.assertEqual(camper_scores(self.item, 1)['total'], 5)
        reverse_score(self.edition, self.actor, original.ledger_entry_id,
            dict(reason='Synthetic correction', request_id=uuid4()))
        self.assertEqual(self.daily(request_id=ref), (original, False))
        self.assertEqual(camper_scores(self.item, 1)['total'], 0)
        replacement, created = self.daily()
        self.assertTrue(created)
        self.assertNotEqual(replacement.pk, original.pk)
        day_summary = daily_summary(self.edition, self.day)
        self.assertEqual([row['id'] for row in day_summary['awards']], [replacement.pk])
        self.assertTrue(daily_summary(self.edition, self.day, day_summary['version'])['unchanged'])
        self.assertEqual(ActivityAward.objects.count(), 2)
        self.assertEqual(HouseScoreTransaction.objects.count(), 3)
        self.assertEqual(camper_scores(self.item, 1)['total'], 5)
        rows = combined_leaderboard(scoring_houses(self.edition), HouseScoreTransaction.objects.filter(edition=self.edition))
        self.assertEqual(next(row['net'] for row in rows if row['house_id'] == self.house.pk), 5)

    def test_house_daily_global_limit_and_replacement(self):
        def award(house, **kwargs):
            return self.daily('D26H01', participant=None, house=house.pk, note='', **kwargs)
        original, _ = award(self.house)
        old = daily_summary(self.edition, self.day)
        with self.assertRaises(ValidationError):
            award(self.other_house)
        self.assertEqual(camper_scores(self.item, 1)['total'], 0)
        reverse_score(self.edition, self.actor, original.ledger_entry_id,
            dict(reason='Wrong house', request_id=uuid4()))
        self.assertEqual(daily_summary(self.edition, self.day, old['version'])['awards'], [])
        replacement, _ = award(self.other_house)
        self.assertEqual(replacement.ledger_entry.points, 10)
        self.assertEqual(daily_summary(self.edition, self.day)['awards'][0]['house'], self.other_house.name)
        self.assertEqual(award(self.house, date=self.day - timedelta(days=1))[0].ledger_entry.points, 10)

    def test_retired_codes_and_legacy_history(self):
        # A historically awarded milestone stays at its original value.
        with patch('dic.activity_scoring.active_activity_for', side_effect=activity_for):
            for i in range(3):
                self.award('QUR01', date=self.day - timedelta(days=i))
            milestone, _ = self.award('MIL03')
        for code in ('MIL03', 'SAL01', 'HCL01'):
            with self.assertRaises(ValidationError):
                self.award(code)
        self.assertEqual(milestone.ledger_entry.points, 10)
        current, _ = self.daily()
        self.assertEqual(current.ledger_entry.points, 5)
        self.assertEqual(camper_scores(self.item, 1)['total'], 24)
        for spelling in ('Qur’an Consistency', "Qur'an consistency", 'Cleanest House', 'HCL01'):
            with self.assertRaises(ValidationError):
                record_score(self.edition, self.actor, dict(house=self.house.pk, entry_type='award',
                    activity=spelling, points=99, request_id=uuid4()))

    def test_verified_legacy_competition_result_lane_unchanged(self):
        # Competitions have their own verified target and official result marks;
        # these four result awards do not appear in either daily catalogue.
        data = dict(activity='HKN03', date=self.day, house=self.house.pk, slot='seerah-finals',
            verified=True, results=[dict(house=self.house.pk, marks=Decimal('90')), dict(house=self.other_house.pk, marks=Decimal('90'))],
            note='Synthetic assessed tie', request_id=uuid4())
        first, _ = record_activity(self.edition, self.actor, data)
        second, _ = record_activity(self.edition, self.actor, {**data, 'house': self.other_house.pk, 'request_id': uuid4()})
        self.assertEqual((first.ledger_entry.points, second.ledger_entry.points), (20, 20))
        self.assertEqual(daily_summary(self.edition, self.day)['awards'], [])
        with self.assertRaises(ValidationError):
            record_activity(self.edition, self.actor, {**data, 'slot': '', 'request_id': uuid4()})
        with self.assertRaises(ValidationError):
            record_activity(self.edition, self.actor, {**data, 'request_id': uuid4()})
        self.assertEqual(ActivityAward.objects.count(), 2)

    def test_atomic_multi_camper_award_and_reference_binding(self):
        other = self.paid_order.items.exclude(pk=self.item.pk).get()
        HouseAllocation.objects.create(edition=self.edition, participant=other.participant,
            house=self.other_house, source='admin', status='allocated')
        ref = uuid4()
        payload = dict(activity='D26I02', date=self.day, verified=True, request_id=ref,
            participants=[self.item.participant_id, other.participant_id])
        with self.assertRaises(ValidationError):
            record_daily_batch(self.edition, self.actor, payload)
        self.assertFalse(ActivityAward.objects.exists())
        self.assertFalse(HouseScoreTransaction.objects.exists())
        CampCheckIn.objects.create(edition=self.edition, participant=other.participant,
            checked_in_by=self.actor, checked_in_at=datetime.combine(self.edition.camp_start_date, datetime.min.time(), tzinfo=dt_timezone.utc))
        rows = record_daily_batch(self.edition, self.actor, payload)
        self.assertEqual([created for _, created in rows], [True, True])
        replay = record_daily_batch(self.edition, self.actor, {**payload, 'participants': list(reversed(payload['participants']))})
        self.assertEqual([created for _, created in replay], [False, False])
        with self.assertRaises(ValidationError):
            record_daily_batch(self.edition, self.actor, {**payload, 'note': 'Changed details'})
        self.assertEqual(ActivityAward.objects.count(), 2)
        self.assertEqual(camper_scores(self.item, 1)['total'], 5)
        self.assertEqual(camper_scores(other, 1)['total'], 5)

    def test_individual_multi_activity_atomic_replay_and_house_binding(self):
        payload = dict(activities=['D26I02', 'D26I04'], participant=self.item.participant_id,
            house=self.house.pk, date=self.day, verified=True, request_id=uuid4())
        rows = record_daily_activity_batch(self.edition, self.actor, payload)
        self.assertEqual([created for _, created in rows], [True, True])
        self.assertEqual(camper_scores(self.item, 1)['total'], 10)
        replay = record_daily_activity_batch(self.edition, self.actor,
            {**payload, 'activities': list(reversed(payload['activities']))})
        self.assertEqual([created for _, created in replay], [False, False])
        for changed in (
            {'activities': ['D26I01', 'D26I03']}, {'note': 'changed'},
            {'house': self.other_house.pk}, {'date': self.day - timedelta(days=1)},
        ):
            with self.assertRaises(ValidationError):
                record_daily_activity_batch(self.edition, self.actor, {**payload, **changed})
        for invalid in (
            {'activities': ['D26I01', 'D26I04']},  # Second claim already exists: first rolls back.
            {'activities': ['D26I01', 'D26I01']}, {'activities': ['D26H01']},
            {'activities': ['D26I01'], 'house': self.other_house.pk},
            {'activities': ['D26I01'], 'verified': False},
        ):
            with self.assertRaises(ValidationError):
                record_daily_activity_batch(self.edition, self.actor,
                    {**payload, 'request_id': uuid4(), **invalid})
        self.assertEqual(ActivityAward.objects.count(), 2)
        self.assertEqual(HouseScoreTransaction.objects.count(), 2)
        self.assertEqual(camper_scores(self.item, 1)['total'], 10)
        self.assertEqual({row['activity'] for row in daily_summary(self.edition, self.day)['awards']},
            {'D26I02', 'D26I04'})

    def test_individual_multi_activity_api_permissions_and_readback(self):
        from django.contrib.auth.models import Permission
        from django.urls import reverse
        from rest_framework.test import APIClient
        url = reverse('dic:operations-activity-scoring') + f'?edition={self.edition.pk}'
        body = dict(activities=['D26I01', 'D26I03'], participant=str(self.item.participant_id),
            house=self.house.pk, date=str(self.day), verified=True, request_id=str(uuid4()))
        client = APIClient()
        self.assertEqual(client.post(url, body, format='json').status_code, 403)
        user = get_user_model().objects.create_user(username='synthetic-multi-award-staff', is_staff=True)
        user.user_permissions.add(*Permission.objects.filter(content_type__app_label='dic',
            codename__in=('can_view_dic_operations', 'can_view_dic_scores')))
        client.force_login(user)
        self.assertEqual(client.post(url, body, format='json').status_code, 403)
        user.user_permissions.add(Permission.objects.get(content_type__app_label='dic', codename='can_record_dic_scores'))
        self.assertEqual(client.post(url, {**body, 'points': 999}, format='json').status_code, 400)
        response = client.post(url, body, format='json')
        self.assertEqual(response.status_code, 201, response.data)
        self.assertEqual(response.data['count'], 2)
        self.assertEqual(response.data['points'], 10)
        self.assertEqual(len(response.data['daily']['awards']), 2)
        self.assertIn('no-store', response['Cache-Control'])
        replay = client.post(url, body, format='json')
        self.assertEqual(replay.status_code, 200)
        self.assertFalse(replay.data['created'])
        self.assertEqual(HouseScoreTransaction.objects.count(), 2)

    def test_two_authorised_accounts_see_same_summary_without_private_fields(self):
        from django.contrib.auth.models import Permission
        from rest_framework.test import APIClient
        from django.urls import reverse
        url = reverse('dic:operations-activity-scoring') + f'?edition={self.edition.pk}'
        clients = []
        for index in range(2):
            user = get_user_model().objects.create_user(username=f'summary-official-{index}', is_staff=True)
            user.user_permissions.add(*Permission.objects.filter(content_type__app_label='dic',
                codename__in=('can_view_dic_operations', 'can_view_dic_scores', 'can_record_dic_scores')))
            client = APIClient()
            client.force_login(user)
            clients.append(client)
        denied = APIClient().get(url + '&summary=1')
        self.assertEqual(denied.status_code, 403)
        options = clients[0].get(url)
        self.assertEqual(options.status_code, 200, options.data)
        self.assertEqual(len(options.data['individual']), 4)
        self.assertEqual(len(options.data['collective']), 4)
        self.assertEqual(len(options.data['members']), 1)
        before = clients[1].get(url + '&summary=1&date=' + str(self.day)).json()
        self.assertEqual(before['awards'], [])
        body = dict(activity='D26I03', date=str(self.day), participant=str(self.item.participant_id),
            verified=True, request_id=str(uuid4()))
        saved = clients[0].post(url, body, format='json')
        self.assertEqual(saved.status_code, 201, saved.data)
        after = clients[1].get(url + '&summary=1&date=' + str(self.day) + '&version=' + before['version'])
        self.assertEqual(after.status_code, 200)
        self.assertIn('no-store', after['Cache-Control'])
        self.assertEqual(after.json()['awards'][0]['points'], 5)
        self.assertEqual(set(after.json()['awards'][0]), {'id','activity','kind','participant','name','house','points','staff','time'})
        unchanged = clients[1].get(url + '&summary=1&date=' + str(self.day) + '&version=' + after.json()['version']).json()
        self.assertTrue(unchanged['unchanged'])
        self.assertNotIn('awards', unchanged)
        self.assertEqual(clients[1].post(url, {**body, 'request_id': str(uuid4())}, format='json').status_code, 400)
        self.assertEqual(clients[1].post(url, {**body, 'activity': 'MIL03', 'request_id': str(uuid4())}, format='json').status_code, 400)
        self.assertEqual(ActivityAward.objects.count(), 1)

    def test_lagos_boundary_and_other_edition_rejected(self):
        self.clock.stop()
        from django.utils import timezone
        # 23:00 UTC is midnight in Lagos; future dates cannot be credited.
        for instant, allowed in ((datetime.combine(self.day, datetime.min.time(), tzinfo=dt_timezone.utc) - timedelta(hours=1, seconds=1), False),
                                 (datetime.combine(self.day, datetime.min.time(), tzinfo=dt_timezone.utc) - timedelta(hours=1), True)):
            with patch('django.utils.timezone.now', return_value=instant):
                if allowed:
                    self.assertTrue(self.daily()[1])
                else:
                    with self.assertRaises(ValidationError):
                        self.daily()
        self.clock.start()
        self.edition.year = 2097
        self.edition.save(update_fields=['year'])
        with self.assertRaises(ValidationError):
            self.daily('D26I03')


class DailyAwardConcurrencyTests(AwardFixtures, TransactionTestCase):
    def test_different_officials_different_houses_same_category(self):
        from threading import Barrier
        from django.contrib.auth.models import Permission
        users = []
        for index in range(2):
            user = get_user_model().objects.create_user(username=f'synthetic-daily-scorer-{index}', is_staff=True)
            user.user_permissions.add(*Permission.objects.filter(content_type__app_label='dic',
                codename__in=('can_view_dic_operations', 'can_view_dic_scores', 'can_record_dic_scores')))
            users.append(user.pk)
        barrier = Barrier(2)
        edition_id, day = self.edition.pk, self.day
        def submit(pair):
            house_id, user_id = pair
            close_old_connections()
            try:
                barrier.wait(timeout=10)
                record_activity(CampEdition.objects.get(pk=edition_id), get_user_model().objects.get(pk=user_id),
                    dict(activity='D26H01', date=day, house=house_id, verified=True, request_id=uuid4()))
                return 'recorded'
            except ValidationError:
                return 'rejected'
            finally:
                close_old_connections()
        with ThreadPoolExecutor(max_workers=2) as executor:
            outcomes = list(executor.map(submit, zip((self.house.pk, self.other_house.pk), users)))
        self.assertCountEqual(outcomes, ['recorded', 'rejected'])
        self.assertEqual(ActivityAward.objects.count(), 1)
        self.assertEqual(sum(HouseScoreTransaction.objects.values_list('points', flat=True)), 10)


    def test_two_officials_cannot_award_same_camper_twice(self):
        from threading import Barrier
        from django.contrib.auth.models import Permission
        users = []
        for index in range(2):
            user = get_user_model().objects.create_user(username=f'synthetic-individual-scorer-{index}', is_staff=True)
            user.user_permissions.add(*Permission.objects.filter(content_type__app_label='dic',
                codename__in=('can_view_dic_operations', 'can_view_dic_scores', 'can_record_dic_scores')))
            users.append(user.pk)
        edition_id, pid, day = self.edition.pk, self.item.participant_id, self.day
        barrier = Barrier(2)
        def submit(user_id):
            close_old_connections()
            try:
                barrier.wait(timeout=10)
                record_activity(CampEdition.objects.get(pk=edition_id), get_user_model().objects.get(pk=user_id),
                    dict(activity='D26I04', date=day, participant=pid, verified=True, request_id=uuid4()))
                return 'recorded'
            except ValidationError:
                return 'rejected'
            finally:
                close_old_connections()
        with ThreadPoolExecutor(max_workers=2) as executor:
            self.assertCountEqual(list(executor.map(submit, users)), ['recorded', 'rejected'])
        self.assertEqual(ActivityAward.objects.count(), 1)
        self.assertEqual(camper_scores(self.item, 1)['total'], 5)
        self.assertEqual(sum(HouseScoreTransaction.objects.values_list('points', flat=True)), 5)

    def test_simultaneous_overlapping_individual_batches_never_partially_post(self):
        from threading import Barrier
        barrier = Barrier(2)
        edition_id, pid, day, house_id, actor_id = (
            self.edition.pk, self.item.participant_id, self.day, self.house.pk, self.actor.pk)

        def submit(codes):
            close_old_connections()
            try:
                barrier.wait(timeout=10)
                record_daily_activity_batch(CampEdition.objects.get(pk=edition_id),
                    get_user_model().objects.get(pk=actor_id),
                    dict(activities=codes, participant=pid, house=house_id, date=day,
                        verified=True, request_id=uuid4()))
                return 'recorded'
            except ValidationError:
                return 'rejected'
            finally:
                close_old_connections()

        with ThreadPoolExecutor(max_workers=2) as executor:
            result = list(executor.map(submit, [['D26I01', 'D26I02'], ['D26I02', 'D26I03']]))
        self.assertCountEqual(result, ['recorded', 'rejected'])
        self.assertEqual(ActivityAward.objects.count(), 2)
        self.assertEqual(HouseScoreTransaction.objects.count(), 2)
        self.assertEqual(camper_scores(self.item, 1)['total'], 10)
