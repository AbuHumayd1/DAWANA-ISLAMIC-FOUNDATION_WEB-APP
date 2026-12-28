"""Workerless housing is isolated from payment and scoped to verified bookings."""
from unittest.mock import patch
from datetime import date
from django.utils import timezone

from django.test import TestCase, override_settings

from .allocation import unallocated_paid_participants
from .housing_queue import claim_for_participants
from .housing_self_service import housing_public_state, process_authorized_housing
from .models import HouseAllocation, HousingJob, RegistrationOrder
from .test_housing_phase2 import HousingFixtures


class PortalHousingTests(HousingFixtures, TestCase):
    def setUp(self):
        self.initialize()

    def test_verified_paid_portal_request_assigns_one_camper_without_worker(self):
        camper = self.participant(age=27)
        order = camper.registration_items.first().order
        with override_settings(DAWANA_WEBSITE_ONLY=False, DIC_AUTOMATION_ACTOR_ID=self.actor.pk):
            self.assertEqual(process_authorized_housing([order]), 'processed')
            self.assertEqual(process_authorized_housing([order]), 'awaiting')
        self.assertEqual(HouseAllocation.objects.filter(participant=camper, status='allocated').count(), 1)
        self.assertEqual(HousingJob.objects.get(participant=camper).state, 'completed')
        self.assertEqual(housing_public_state(camper.pk, self.edition, True)['status'], 'assigned')
        self.assertEqual(order.payment_status, 'paid')

    def test_failed_allocation_is_awaiting_not_a_payment_failure(self):
        camper = self.participant(age=27)
        order = camper.registration_items.first().order
        # Deliberately invalidate the approval fingerprint, so no allocation
        # is attempted and no financial records are written.
        self.edition.allocation_approved_configuration = '0' * 64
        self.edition.save(update_fields=['allocation_approved_configuration'])
        with override_settings(DAWANA_WEBSITE_ONLY=False, DIC_AUTOMATION_ACTOR_ID=self.actor.pk):
            self.assertEqual(process_authorized_housing([order]), 'awaiting')
        order.refresh_from_db()
        self.assertEqual(order.payment_status, 'paid')
        self.assertEqual(order.status, 'confirmed')
        self.assertFalse(HouseAllocation.objects.filter(participant=camper).exists())
        self.assertEqual(housing_public_state(camper.pk, self.edition, False),
                         {'status': 'awaiting', 'message': 'Awaiting house allocation'})

    def test_scope_never_claims_another_paid_camper(self):
        authorized = self.participant(age=24)
        unrelated = self.participant(age=24)
        unrelated_job = HousingJob.objects.create(edition=self.edition, participant=unrelated)
        authorized_order = authorized.registration_items.first().order
        with override_settings(DAWANA_WEBSITE_ONLY=False, DIC_AUTOMATION_ACTOR_ID=self.actor.pk):
            self.assertEqual(process_authorized_housing([authorized_order]), 'processed')
        unrelated_job.refresh_from_db()
        self.assertEqual(unrelated_job.state, 'pending')
        self.assertFalse(HouseAllocation.objects.filter(participant=unrelated).exists())

    def test_held_case_is_not_reset_by_portal_requests(self):
        camper = self.participant(age=25)
        order = camper.registration_items.first().order
        job = HousingJob.objects.create(edition=self.edition, participant=camper,
                                        state='held', reason='Guardian review required')
        with override_settings(DAWANA_WEBSITE_ONLY=False, DIC_AUTOMATION_ACTOR_ID=self.actor.pk):
            self.assertEqual(process_authorized_housing([order]), 'awaiting')
        job.refresh_from_db()
        self.assertEqual(job.state, 'held')
        self.assertEqual(job.reason, 'Guardian review required')
        self.assertFalse(HouseAllocation.objects.filter(participant=camper).exists())

    def test_without_actor_portal_still_reports_awaiting(self):
        camper = self.participant(age=20)
        order = camper.registration_items.first().order
        with override_settings(DAWANA_WEBSITE_ONLY=False, DIC_AUTOMATION_ACTOR_ID=0):
            self.assertEqual(process_authorized_housing([order]), 'awaiting')
        self.assertEqual(order.payment_status, 'paid')

    def _set_up_independent_dic2026(self):
        from .models import CampEdition
        from .management.commands.initialize_dic2026_release import initialize
        from .allocation import allocation_configuration_fingerprint
        self.edition = CampEdition.objects.create(
            name='DIC 2026 independent-housing regression', year=2026,
            camp_start_date=date(2026, 12, 23),
            camp_end_date=date(2027, 1, 1),
            housing_age_reference_date=date(2026, 12, 23))
        initialize(self.edition, self.actor)
        self.edition.allocation_strategy = 'balanced'
        self.edition.allocation_strategy_approved_at = timezone.now()
        self.edition.allocation_strategy_approved_by = self.actor
        self.edition.allocation_strategy_approval_note = 'Synthetic approved allocation test.'
        self.edition.save()
        self.edition.allocation_approved_configuration = allocation_configuration_fingerprint(self.edition)
        self.edition.save(update_fields=['allocation_approved_configuration'])

    def test_dic2026_paid_child_assigns_independently_without_guardian(self):
        self._set_up_independent_dic2026()
        child = self.participant(age=3, sex='Male')
        order = child.registration_items.first().order
        with override_settings(DAWANA_WEBSITE_ONLY=False, DIC_AUTOMATION_ACTOR_ID=self.actor.pk):
            self.assertEqual(process_authorized_housing([order]), 'processed')
        allocation = HouseAllocation.objects.get(participant=child, status='allocated')
        self.assertEqual(allocation.house.gender, 'male')
        self.assertEqual(HousingJob.objects.get(participant=child).state, 'completed')
        order.refresh_from_db()
        self.assertEqual(order.payment_status, 'paid')

    def test_dic2026_pending_guardian_relationship_does_not_block_housing(self):
        from .models import GuardianRelationship
        self._set_up_independent_dic2026()
        guardian = self.participant(age=30, sex='Female')
        child = self.participant(age=3, sex='Male')
        relation = GuardianRelationship.objects.create(
            edition=self.edition, child=child, guardian=guardian,
            reason='Unreviewed declaration must not block DIC 2026 housing.')
        order = child.registration_items.first().order
        with override_settings(DAWANA_WEBSITE_ONLY=False, DIC_AUTOMATION_ACTOR_ID=self.actor.pk):
            self.assertEqual(process_authorized_housing([order]), 'processed')
        self.assertEqual(relation.status, 'pending')
        self.assertEqual(HouseAllocation.objects.get(participant=child, status='allocated').house.gender, 'male')
        self.assertFalse(HouseAllocation.objects.filter(participant=guardian).exists())

    def test_dic2026_legacy_guardian_hold_recovers_but_other_holds_stay_held(self):
        self._set_up_independent_dic2026()
        child = self.participant(age=4, sex='Female')
        order = child.registration_items.first().order
        job = HousingJob.objects.create(
            edition=self.edition, participant=child, state='held',
            reason='Dependent child has no approved guardian; hold for supervisor review.')
        other = self.participant(age=25)
        other_job = HousingJob.objects.create(
            edition=self.edition, participant=other, state='held',
            reason='Supervisor release: retained for review.')
        with override_settings(DAWANA_WEBSITE_ONLY=False, DIC_AUTOMATION_ACTOR_ID=self.actor.pk):
            self.assertEqual(process_authorized_housing([order]), 'processed')
        job.refresh_from_db()
        other_job.refresh_from_db()
        self.assertEqual(job.state, 'completed')
        self.assertEqual(other_job.state, 'held')
        self.assertEqual(HouseAllocation.objects.get(participant=child, status='allocated').house.gender, 'female')
        self.assertEqual(order.payment_status, 'paid')

    def test_dic2026_private_adults_share_existing_band_without_moving_allocations(self):
        from .allocation import allocate_participants, assign_participant
        from .models import House
        self._set_up_independent_dic2026()
        houses = list(House.objects.filter(edition=self.edition, gender='male',
                                          status='active').order_by('name', 'pk'))
        self.assertEqual(len(houses), 4)
        existing = self.participant(age=30, sex='Male')
        assign_participant(existing.pk, self.edition.pk, houses[0].pk, self.actor)
        before = list(HouseAllocation.objects.filter(edition=self.edition)
                      .values_list('pk', 'participant_id', 'house_id', 'status'))
        adults = [self.participant(age=30, sex='Male') for _ in range(3)]
        for camper in adults:
            camper.date_of_birth = None
            camper.age_declaration = 'adult'
            camper.adult_declared_on = date(2026, 12, 4)
            camper.save(update_fields=['date_of_birth', 'age_declaration', 'adult_declared_on'])
        allocations = allocate_participants(self.edition.pk, [p.pk for p in adults], self.actor)
        self.assertEqual(len(allocations), 3)
        self.assertEqual({a.house_id for a in allocations}, {h.pk for h in houses[1:]})
        self.assertEqual(list(HouseAllocation.objects.filter(pk__in=[r[0] for r in before])
                             .values_list('pk', 'participant_id', 'house_id', 'status')), before)
        self.assertEqual(allocate_participants(self.edition.pk, [p.pk for p in adults], self.actor), [])
        self.assertEqual(HouseAllocation.objects.filter(edition=self.edition, status='allocated').count(), 4)
        for camper in adults:
            camper.refresh_from_db()
            self.assertIsNone(camper.date_of_birth)
        unpaid = self.participant(age=30, sex='Male', paid=False)
        unpaid.date_of_birth = None
        unpaid.age_declaration = 'adult'
        unpaid.adult_declared_on = date(2026, 12, 4)
        unpaid.save(update_fields=['date_of_birth', 'age_declaration', 'adult_declared_on'])
        from .allocation import AllocationError
        with self.assertRaises(AllocationError):
            allocate_participants(self.edition.pk, [unpaid.pk], self.actor)
        self.assertFalse(HouseAllocation.objects.filter(participant=unpaid).exists())

    def test_dic2026_private_adult_held_job_recovers_automatically(self):
        self._set_up_independent_dic2026()
        camper = self.participant(age=25, sex='Male')
        camper.date_of_birth = None
        camper.age_declaration = 'adult'
        camper.adult_declared_on = date(2026, 12, 4)
        camper.save(update_fields=['date_of_birth', 'age_declaration', 'adult_declared_on'])
        job = HousingJob.objects.create(edition=self.edition, participant=camper,
            state='held', reason='Exact DOB withheld: age-dependent housing/guardian policy requires authorized review.')
        order = camper.registration_items.first().order
        with override_settings(DAWANA_WEBSITE_ONLY=False, DIC_AUTOMATION_ACTOR_ID=self.actor.pk):
            self.assertEqual(process_authorized_housing([order]), 'processed')
        job.refresh_from_db()
        self.assertEqual(job.state, 'completed')
        self.assertEqual(HouseAllocation.objects.filter(participant=camper, status='allocated').count(), 1)

    def test_dic2026_late_private_adult_pending_and_held_jobs_recover(self):
        from .models import AcademicAssignment
        self._set_up_independent_dic2026()
        with patch('dic.housing_policy.timezone.localdate', return_value=date(2026, 12, 24)):
            pending, held, supervisor, unpaid = [
                self.participant(age=25, sex='Female', paid=paid)
                for paid in (True, True, True, False)]
            for camper in (pending, held, supervisor, unpaid):
                camper.date_of_birth = None
                camper.age_declaration = 'adult'
                camper.adult_declared_on = date(2026, 12, 24)
                camper.save(update_fields=['date_of_birth', 'age_declaration', 'adult_declared_on'])
            held_job = HousingJob.objects.create(edition=self.edition, participant=held,
                state='held', reason='Exact DOB withheld: age-dependent housing/guardian policy requires authorized review.')
            unrelated_hold = HousingJob.objects.create(edition=self.edition, participant=supervisor,
                state='held', reason='Supervisor release: retained for review.')
            with override_settings(DAWANA_WEBSITE_ONLY=False, DIC_AUTOMATION_ACTOR_ID=self.actor.pk):
                for camper in (pending, held):
                    order = camper.registration_items.first().order
                    self.assertEqual(process_authorized_housing([order]), 'processed')
                    self.assertEqual(process_authorized_housing([order]), 'awaiting')
                    allocation = HouseAllocation.objects.get(participant=camper, status='allocated')
                    self.assertEqual(allocation.house.gender, 'female')
                    self.assertEqual(AcademicAssignment.objects.get(edition=self.edition,
                        participant=camper).academic_class.name, "Da'wah")
                    camper.refresh_from_db()
                    self.assertIsNone(camper.date_of_birth)
                    order.refresh_from_db()
                    self.assertEqual(order.payment_status, 'paid')
                for camper in (supervisor, unpaid):
                    self.assertEqual(process_authorized_housing([camper.registration_items.first().order]), 'awaiting')
                    self.assertFalse(HouseAllocation.objects.filter(participant=camper).exists())
            held_job.refresh_from_db()
            unrelated_hold.refresh_from_db()
            self.assertEqual(held_job.state, 'completed')
            self.assertEqual(unrelated_hold.state, 'held')

    def test_dic2026_automatic_classes_preserve_manual_and_unpaid(self):
        from .academic_automation import assign_unassigned
        from .models import AcademicAssignment, AcademicClass
        self._set_up_independent_dic2026()
        people = [self.participant(age=age) for age in (4, 5, 9, 10, 15, 16, 30)]
        unpaid = self.participant(age=16, paid=False)
        private = self.participant(age=30)
        private.date_of_birth = None
        private.age_declaration = 'adult'
        private.adult_declared_on = date(2026, 12, 4)
        private.save(update_fields=['date_of_birth', 'age_declaration', 'adult_declared_on'])
        manual = AcademicAssignment.objects.create(edition=self.edition, participant=people[1],
            academic_class=AcademicClass.objects.get(edition=self.edition, name="Da'wah"))
        with override_settings(DAWANA_WEBSITE_ONLY=False, DIC_AUTOMATION_ACTOR_ID=self.actor.pk):
            self.assertEqual(assign_unassigned(self.edition), 7)
            self.assertEqual(assign_unassigned(self.edition), 0)
        manual.refresh_from_db()
        self.assertEqual(manual.academic_class.name, "Da'wah")
        for person, name in zip(people[2:] + [private], ("Ta'lim", "Ta'lim", "Tahdheeb Upper", "Tahdheeb Upper", "Da'wah", "Da'wah")):
            self.assertEqual(AcademicAssignment.objects.get(edition=self.edition, participant=person).academic_class.name, name)
        self.assertEqual(AcademicAssignment.objects.get(participant=people[0], edition=self.edition).academic_class.name, "Ta'lim")
        self.assertFalse(AcademicAssignment.objects.filter(participant=unpaid).exists())

    def test_dic2026_operations_auto_allocation_is_csrf_protected_audited_and_idempotent(self):
        from django.contrib.auth import get_user_model
        from django.contrib.auth.models import Permission
        from django.urls import reverse
        from rest_framework.test import APIClient
        from .models import AcademicAssignment, AcademicClass, DICAdminAuditEvent

        self._set_up_independent_dic2026()
        self.edition.is_active = True
        self.edition.save(update_fields=['is_active'])
        eligible = self.participant(age=10, name='Synthetic eligible camper')
        manual = self.participant(age=16, name='Synthetic manually assigned camper')
        unpaid = self.participant(age=18, name='Synthetic unpaid camper', paid=False)
        original = AcademicAssignment.objects.create(edition=self.edition, participant=manual,
            academic_class=AcademicClass.objects.get(edition=self.edition, name="Ta'lim"))
        actor = get_user_model().objects.create_user(username='synthetic-class-manager', is_staff=True)
        actor.user_permissions.set(Permission.objects.filter(content_type__app_label='dic',
            codename__in=['can_view_dic_operations', 'manage_dic_classes']))
        client = APIClient(enforce_csrf_checks=True)
        url = reverse('dic:operations-class-assignments') + f'?edition={self.edition.pk}'
        self.assertEqual(client.post(url, {'action': 'auto_allocate'}, format='json').status_code, 403)
        client.force_login(actor)
        self.assertEqual(client.post(url, {'action': 'auto_allocate'}, format='json').status_code, 403)
        token = client.get(reverse('dic:operations-csrf')).json()['csrfToken']
        def allocate():
            return client.post(url, {'action': 'auto_allocate'}, format='json', HTTP_X_CSRFTOKEN=token)
        with override_settings(DAWANA_WEBSITE_ONLY=False, DIC_AUTOMATION_ACTOR_ID=0):
            recommendations = {row['id']: row['recommended_class'] for row in client.get(url).json()['results']}
            self.assertEqual(recommendations[str(eligible.pk)], "Ta'lim")
            response = allocate()
            self.assertEqual(response.status_code, 200, response.data)
            self.assertEqual(response.json(), {'assigned_count': 1})
            self.assertEqual(allocate().json(), {'assigned_count': 0})
        assigned = AcademicAssignment.objects.get(participant=eligible, edition=self.edition)
        self.assertEqual(assigned.academic_class.name, "Ta'lim")
        self.assertEqual(AcademicAssignment.objects.get(pk=original.pk).academic_class.name, "Ta'lim")
        self.assertFalse(AcademicAssignment.objects.filter(participant=unpaid).exists())
        event = DICAdminAuditEvent.objects.get(target_type='AcademicAssignment', target_id=str(assigned.pk))
        self.assertEqual(event.actor_id, actor.pk)

    def test_reviewed_class_reconciliation_is_selective_and_stale_safe(self):
        from django.urls import reverse
        from rest_framework.test import APIClient
        from .models import AcademicAssignment, AcademicClass, DICAdminAuditEvent

        self._set_up_independent_dic2026()
        self.edition.is_active = True
        self.edition.save(update_fields=['is_active'])
        first = self.participant(age=12, name='Synthetic transfer')
        second = self.participant(age=15, name='Synthetic manual exception')
        unpaid = self.participant(age=12, paid=False)
        original = AcademicClass.objects.get(edition=self.edition, name="Ta'lim")
        a = AcademicAssignment.objects.create(edition=self.edition, participant=first, academic_class=original)
        b = AcademicAssignment.objects.create(edition=self.edition, participant=second, academic_class=original)
        client = APIClient(enforce_csrf_checks=True)
        url = reverse('dic:operations-class-assignments') + f'?edition={self.edition.pk}'
        self.assertEqual(client.post(url, {'action':'reconcile_preview'}, format='json').status_code, 403)
        client.force_login(self.actor)
        self.assertEqual(client.post(url, {'action':'reconcile_preview'}, format='json').status_code, 403)
        token = client.get(reverse('dic:operations-csrf')).json()['csrfToken']
        def post(payload):
            return client.post(url, payload, format='json', HTTP_X_CSRFTOKEN=token)
        with override_settings(DAWANA_WEBSITE_ONLY=False):
            preview = post({'action':'reconcile_preview'})
            self.assertEqual(preview.status_code, 200, preview.data)
            plan = preview.json()
            self.assertEqual({r['id'] for r in plan['transfers']}, {a.pk,b.pk})
            a.refresh_from_db()
            self.assertEqual(a.academic_class_id, original.pk)
            self.assertEqual(post({'action':'reconcile_apply','plan':plan['plan'],'selected':[a.pk,a.pk]}).status_code,400)
            result = post({'action':'reconcile_apply','plan':plan['plan'],'selected':[a.pk]})
            self.assertEqual(result.status_code,200,result.data)
            self.assertEqual(result.json(), {'transferred_count':1})
            self.assertEqual(post({'action':'reconcile_apply','plan':plan['plan'],'selected':[a.pk]}).status_code,409)
            next_plan = post({'action':'reconcile_preview'}).json()
            self.assertEqual([r['id'] for r in next_plan['transfers']], [b.pk])
        a.refresh_from_db(); b.refresh_from_db()
        self.assertEqual(a.academic_class.name,'Tahdheeb Lower')
        self.assertEqual(b.academic_class_id, original.pk)
        self.assertFalse(AcademicAssignment.objects.filter(participant=unpaid).exists())
        self.assertTrue(DICAdminAuditEvent.objects.filter(target_type='AcademicAssignment',
            target_id=str(a.pk),actor=self.actor).exists())

    def test_dic2026_class_command_previews_and_refuses_stale_expected_count(self):
        from io import StringIO
        from django.core.management import call_command, CommandError
        from django.db import connection
        from .models import AcademicAssignment, AcademicClass

        self._set_up_independent_dic2026()
        self.edition.is_active = True
        self.edition.save(update_fields=['is_active'])
        self.participant(age=9)
        stdout = StringIO()
        options = dict(database_name=connection.settings_dict['NAME'], edition=self.edition.pk,
                       actor=self.actor.pk, stdout=stdout)
        with override_settings(DAWANA_WEBSITE_ONLY=False):
            call_command('backfill_dic_camp_classes', **options)
            self.assertIn('Eligible unassigned campers: 1. No changes made.', stdout.getvalue())
            self.assertFalse(AcademicAssignment.objects.exists())
            with self.assertRaisesMessage(CommandError, 'eligible allocation count changed'):
                call_command('backfill_dic_camp_classes', apply=True, expected_count=2, **options)
            self.assertFalse(AcademicAssignment.objects.exists())
            AcademicClass.objects.filter(edition=self.edition, name="Da'wah").update(active=False)
            with self.assertRaisesMessage(CommandError, 'Configure all four'):
                call_command('backfill_dic_camp_classes', **options)
            AcademicClass.objects.filter(edition=self.edition, name="Da'wah").update(active=True)
            call_command('backfill_dic_camp_classes', apply=True, expected_count=1, **options)
            self.assertEqual(AcademicAssignment.objects.count(), 1)
            call_command('backfill_dic_camp_classes', apply=True, expected_count=0, **options)
            self.assertEqual(AcademicAssignment.objects.count(), 1)
