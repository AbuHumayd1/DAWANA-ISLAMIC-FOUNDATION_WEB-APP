"""Synthetic tests of automatic housing, without a participant or staff request."""
from concurrent.futures import ThreadPoolExecutor
from datetime import date, timedelta
from threading import Barrier
from unittest.mock import patch

from django.core.exceptions import PermissionDenied
from django.contrib.auth import get_user_model
from django.db import close_old_connections, connections
from django.test import TestCase, TransactionTestCase, override_settings, skipUnlessDBFeature
from django.utils import timezone
from rest_framework.test import APITestCase

from . import tests as payment_fixtures
from .allocation import AllocationError, assign_participant
from .fulfillment_models import CamperFulfillmentJob
from .housing_runtime import process_housing_cycle, run_housing_loop
from .models import DigitalIDIssue, HouseAllocation, HousingJob
from .payment_views import _apply_verified_transaction
from .test_housing_phase2 import HousingFixtures


@override_settings(DAWANA_WEBSITE_ONLY=False)
class AutomaticHousingRuntimeTests(HousingFixtures, TestCase):
    def setUp(self):
        self.initialize()
        self.edition.is_active = True
        self.edition.save(update_fields=['is_active'])

    def test_two_pending_female_jobs_are_processed_without_portal_request(self):
        campers = [self.participant(age=15), self.participant(age=17)]
        existing = self.participant(age=18)
        original = assign_participant(existing.pk, self.edition.pk,
                                      self.female_house().pk, self.actor)
        for camper in campers:
            HousingJob.objects.create(edition=self.edition, participant=camper)
        with override_settings(DIC_AUTOMATION_ACTOR_ID=self.actor.pk):
            self.assertEqual(process_housing_cycle(), 2)
            self.assertEqual(process_housing_cycle(), 0)
        for camper in campers:
            allocation = HouseAllocation.objects.get(participant=camper, status='allocated')
            self.assertEqual(allocation.house.gender, 'female')
            self.assertEqual(HousingJob.objects.get(participant=camper).state, 'completed')
            self.assertEqual(camper.registration_items.first().order.payment_status, 'paid')
        self.assertTrue(HouseAllocation.objects.filter(pk=original.pk, status='allocated',
                                                      house_id=original.house_id).exists())
        self.assertEqual(HouseAllocation.objects.filter(status='allocated').count(), 3)

    def test_discovery_repairs_missing_job_but_not_unpaid_or_held(self):
        eligible = self.participant(age=20)
        unpaid = self.participant(age=20, paid=False)
        held = self.participant(age=20)
        job = HousingJob.objects.create(edition=self.edition, participant=held,
                                        state='held', reason='Supervisor review required.')
        with override_settings(DIC_AUTOMATION_ACTOR_ID=self.actor.pk):
            self.assertEqual(process_housing_cycle(discover_missing=True), 1)
            self.assertEqual(process_housing_cycle(discover_missing=True), 0)
        self.assertTrue(HouseAllocation.objects.filter(participant=eligible, status='allocated').exists())
        self.assertFalse(HouseAllocation.objects.filter(participant__in=[unpaid, held]).exists())
        self.assertFalse(HousingJob.objects.filter(participant=unpaid).exists())
        job.refresh_from_db()
        self.assertEqual(job.state, 'held')
        self.assertEqual(job.reason, 'Supervisor review required.')

    def test_retry_wait_and_expired_claim_recovery(self):
        delayed = self.participant(age=20)
        expired = self.participant(age=20)
        waiting = HousingJob.objects.create(edition=self.edition, participant=delayed,
                                            retry_at=timezone.now() + timedelta(minutes=10))
        interrupted = HousingJob.objects.create(edition=self.edition, participant=expired,
            state='processing', attempts=1, claimed_at=timezone.now() - timedelta(minutes=20))
        with override_settings(DIC_AUTOMATION_ACTOR_ID=self.actor.pk):
            self.assertEqual(process_housing_cycle(), 1)
        waiting.refresh_from_db()
        interrupted.refresh_from_db()
        self.assertEqual(waiting.state, 'pending')
        self.assertEqual(waiting.attempts, 0)
        self.assertEqual(interrupted.state, 'completed')
        self.assertEqual(interrupted.attempts, 2)

    def test_configuration_and_permission_fail_closed(self):
        camper = self.participant(age=20)
        job = HousingJob.objects.create(edition=self.edition, participant=camper)
        with override_settings(DIC_AUTOMATION_ACTOR_ID=0):
            with self.assertRaises(PermissionDenied):
                process_housing_cycle()
        with override_settings(DIC_AUTOMATION_ACTOR_ID=self.actor.pk, DAWANA_WEBSITE_ONLY=True):
            self.assertEqual(process_housing_cycle(), 0)
        self.edition.allocation_approved_configuration = '0' * 64
        self.edition.save(update_fields=['allocation_approved_configuration'])
        with override_settings(DIC_AUTOMATION_ACTOR_ID=self.actor.pk):
            with self.assertRaises(AllocationError):
                process_housing_cycle()
        job.refresh_from_db()
        self.assertEqual(job.state, 'pending')
        self.assertEqual(job.attempts, 0)
        self.assertFalse(HouseAllocation.objects.filter(participant=camper).exists())

    def test_loop_recovers_from_exception_and_closes_thread_connections(self):
        from unittest.mock import Mock
        stop = Mock()
        stop.is_set.side_effect = [False, False, True]
        with patch('dic.housing_runtime.process_housing_cycle',
                   side_effect=[RuntimeError('synthetic'), 0]) as cycle, \
             patch('dic.housing_runtime.connections.close_all') as close:
            run_housing_loop(stop)
        self.assertEqual(cycle.call_count, 2)
        self.assertEqual(close.call_count, 2)
        self.assertEqual(stop.wait.call_count, 2)

    def test_discovery_retries_after_the_startup_database_recovers(self):
        from unittest.mock import Mock
        stop = Mock()
        stop.is_set.side_effect = [False] * 5 + [True]
        with patch('dic.housing_runtime.time.monotonic', side_effect=[0, 15, 30, 300, 315]), \
             patch('dic.housing_runtime.process_housing_cycle',
                   side_effect=[RuntimeError('synthetic startup outage'), 0, 0, 0, 0]) as cycle, \
             patch('dic.housing_runtime.connections.close_all'):
            run_housing_loop(stop)
        self.assertEqual([entry.kwargs['discover_missing'] for entry in cycle.call_args_list],
                         [True, True, False, False, True])
        self.assertEqual([entry.args for entry in stop.wait.call_args_list], [(15,)] * 5)

    def test_shutdown_completes_current_claim_but_starts_no_more(self):
        from threading import Event

        from .housing_queue import process_claim as real_process_claim
        stopped = Event()
        first, second = self.participant(), self.participant()
        for camper in (first, second):
            HousingJob.objects.create(edition=self.edition, participant=camper)

        def finish_then_stop(*args):
            result = real_process_claim(*args)
            stopped.set()
            return result

        with override_settings(DIC_AUTOMATION_ACTOR_ID=self.actor.pk), \
             patch('dic.housing_runtime.process_claim', side_effect=finish_then_stop), \
             patch('dic.housing_runtime.connections.close_all'):
            run_housing_loop(stopped)
        self.assertTrue(HousingJob.objects.filter(participant=first, state='completed').exists())
        self.assertTrue(HousingJob.objects.filter(participant=second, state='pending', attempts=0).exists())

    def test_actor_must_be_active_staff_with_both_housing_permissions(self):
        from django.contrib.auth.models import Permission

        camper = self.participant()
        job = HousingJob.objects.create(edition=self.edition, participant=camper)
        actor = get_user_model().objects.create_user(username='synthetic-housing-actor', is_staff=True)
        actor.user_permissions.add(Permission.objects.get(content_type__app_label='dic',
                                                          codename='can_process_housing_queue'))
        with override_settings(DIC_AUTOMATION_ACTOR_ID=actor.pk):
            with self.assertRaises(PermissionDenied):
                process_housing_cycle()
            job.refresh_from_db()
            self.assertEqual((job.state, job.attempts), ('pending', 0))
            actor.user_permissions.add(Permission.objects.get(content_type__app_label='dic',
                                                              codename='can_allocate_participants'))
            type(actor).objects.filter(pk=actor.pk).update(is_active=False)
            with self.assertRaises(PermissionDenied):
                process_housing_cycle()
            type(actor).objects.filter(pk=actor.pk).update(is_active=True)
            self.assertEqual(process_housing_cycle(), 1)

    def test_tick_is_bounded_and_backlog_remains_pending(self):
        for _ in range(11):
            HousingJob.objects.create(edition=self.edition, participant=self.participant())
        with override_settings(DIC_AUTOMATION_ACTOR_ID=self.actor.pk):
            self.assertEqual(process_housing_cycle(), 10)
            self.assertEqual(HousingJob.objects.filter(edition=self.edition, state='pending', attempts=0).count(), 1)
            self.assertEqual(process_housing_cycle(), 1)
        self.assertEqual(HouseAllocation.objects.filter(edition=self.edition, status='allocated').count(), 11)


@override_settings(DAWANA_WEBSITE_ONLY=False)
class ConcurrentHousingRuntimeTests(HousingFixtures, TransactionTestCase):
    @skipUnlessDBFeature('has_select_for_update_skip_locked')
    def test_two_cycles_do_not_duplicate_allocations(self):
        self.initialize()
        self.edition.is_active = True
        self.edition.save(update_fields=['is_active'])
        campers = [self.participant(age=15), self.participant(age=17)]
        for camper in campers:
            HousingJob.objects.create(edition=self.edition, participant=camper)
        gate = Barrier(2)

        def worker():
            close_old_connections()
            try:
                gate.wait(timeout=5)
                return process_housing_cycle()
            finally:
                connections.close_all()

        with override_settings(DIC_AUTOMATION_ACTOR_ID=self.actor.pk), ThreadPoolExecutor(max_workers=2) as pool:
            results = [pool.submit(worker) for _ in range(2)]
            self.assertEqual(sum(result.result(timeout=15) for result in results), 2)
        for camper in campers:
            self.assertEqual(HouseAllocation.objects.filter(participant=camper, status='allocated').count(), 1)
            job = HousingJob.objects.get(participant=camper)
            self.assertEqual((job.state, job.attempts), ('completed', 1))


@override_settings(DAWANA_WEBSITE_ONLY=False, PAYSTACK_MODE='test', PAYSTACK_SECRET_KEY='sk_test_unit_mock',
                   DIC_AUTO_FULFILLMENT_ENABLED=True)
class VerifiedPaymentHousingRuntimeTests(HousingFixtures, APITestCase):
    create_pending_attempt = payment_fixtures.PaymentApiTests.create_pending_attempt
    provider_result = payment_fixtures.PaymentApiTests.provider_result

    def setUp(self):
        payment_fixtures.PaymentApiTests.setUp(self)
        self.actor = get_user_model().objects.create_user(username='synthetic-payment-housing-actor',
                                                         is_staff=True, is_superuser=True)
        self.edition.housing_age_reference_date = date(2026, 12, 23) if self.edition.year == 2026 else self.edition.camp_start_date
        self.edition.save(update_fields=['housing_age_reference_date'])
        self.approve_balanced_strategy(self.edition)

    def make_inventory(self, edition):
        if edition.year != 2026:
            return super().make_inventory(edition)
        for gender in ('female', 'male'):
            for index in range(4):
                self.make_house(edition, name=f'Synthetic {gender} house {index}', gender=gender, capacity=30)

    def test_verification_enqueues_then_runtime_allocates_without_touching_digital_id(self):
        attendee = self.order.items.get().participant
        attempt = self.create_pending_attempt()
        self.assertFalse(HousingJob.objects.exists())
        _apply_verified_transaction(attempt.pk, self.provider_result(attempt.reference))
        self.order.refresh_from_db()
        self.assertEqual((self.order.payment_status, self.order.status), ('paid', 'confirmed'))
        self.assertEqual(HousingJob.objects.get(participant=attendee).state, 'pending')
        identities = list(DigitalIDIssue.objects.order_by('pk').values())
        fulfilment = list(CamperFulfillmentJob.objects.order_by('pk').values())
        self.assertTrue(fulfilment, 'Verified settlement should retain its independent ID work.')
        with override_settings(DIC_AUTOMATION_ACTOR_ID=self.actor.pk):
            self.assertEqual(process_housing_cycle(), 1)
            _apply_verified_transaction(attempt.pk, self.provider_result(attempt.reference))
            self.assertEqual(process_housing_cycle(), 0)
        allocation = HouseAllocation.objects.get(participant=attendee, status='allocated')
        self.assertEqual(allocation.house.gender, attendee.sex.lower())
        self.assertEqual(HousingJob.objects.get(participant=attendee).state, 'completed')
        self.assertEqual(list(DigitalIDIssue.objects.order_by('pk').values()), identities)
        self.assertEqual(list(CamperFulfillmentJob.objects.order_by('pk').values()), fulfilment)
