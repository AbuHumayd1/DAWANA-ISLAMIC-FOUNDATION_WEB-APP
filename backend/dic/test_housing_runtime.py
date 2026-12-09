"""Synthetic tests of automatic housing, without a participant or staff request."""
from datetime import timedelta
from unittest.mock import patch

from django.core.exceptions import PermissionDenied
from django.test import TestCase, override_settings
from django.utils import timezone

from .allocation import AllocationError, assign_participant
from .housing_runtime import process_housing_cycle, run_housing_loop
from .models import HouseAllocation, HousingJob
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
