"""Explicit, scoped, best-effort housing processing on the existing Django web service.

Never runs during Paystack verification or the settlement transaction.
A participant POST may attempt at most one job for their authorised paid booking;
all policy holds stay for a supervisor in Operations. No scheduler or daemon.
"""
import logging

from django.conf import settings
from django.contrib.auth import get_user_model
from django.core.exceptions import PermissionDenied, ValidationError
from django.db import DatabaseError, transaction

from .allocation import AllocationError, unallocated_paid_participants
from .housing_service import permitted, require_automation
from .housing_queue import claim_for_participants, process_claim
from .models import CampEdition, HousingJob, DICAdminAuditEvent
from .settlement_evidence import order_has_verified_settlement

logger = logging.getLogger(__name__)


def process_authorized_housing(orders):
    """Process at most one booking-scoped pending job; failures never affect payment or portal."""
    if getattr(settings, 'DAWANA_WEBSITE_ONLY', False):
        return 'awaiting'
    actor_id = getattr(settings, 'DIC_AUTOMATION_ACTOR_ID', 0)
    if type(actor_id) is not int or actor_id <= 0:
        return 'awaiting'
    try:
        actor = get_user_model().objects.get(pk=actor_id, is_active=True, is_staff=True)
        permitted(actor, 'can_process_housing_queue')
        permitted(actor, 'can_allocate_participants')
        # Only authorised booking scope, never unsafely claim jobs for another
        # participant or another edition.
        for order in list(orders)[:10]:
            if (order.registration_basis != 'paid' or order.status != 'confirmed'
                    or order.payment_status != 'paid'
                    or not order_has_verified_settlement(order)):
                continue
            from .academic_automation import assign_order
            assign_order(order)
            edition = CampEdition.objects.get(pk=order.edition_id)
            require_automation(edition)
            ids = list(order.items.values_list('participant_id', flat=True)[:20])
            # Repair missed post-payment handoffs, but never reset a held,
            # failed, released or previously completed allocation.
            eligible_ids = set(unallocated_paid_participants(edition)
                               .filter(pk__in=ids).values_list('pk', flat=True))
            for participant_id in ids:
                if participant_id in eligible_ids:
                    job, created = HousingJob.objects.get_or_create(
                        edition_id=edition.pk, participant_id=participant_id)
                    # One-time compatibility repair for the former 2026 guardian
                    # housing gate. No other held/failed/supervisor cases are
                    # reopened by an authenticated camper request.
                    if edition.year == 2026 and not created:
                        with transaction.atomic():
                            locked = HousingJob.objects.select_for_update().get(pk=job.pk)
                            from .registration_age import asserted_adult
                            from .housing_policy import age_reference
                            adult_hold = (locked.reason == 'Exact DOB withheld: age-dependent housing/guardian policy requires authorized review.'
                                          and asserted_adult(locked.participant, age_reference(edition)))
                            if (locked.state == 'held' and (adult_hold or locked.reason in (
                                'Dependent child has no approved guardian; hold for supervisor review.',
                                'Dependent child requires an approved female guardian; hold for review.',
                                'A guardian relationship awaits approval; hold the entire group.',
                            ))):
                                locked.state = 'pending'
                                locked.reason = ''
                                locked.retry_at = None
                                locked.claimed_at = None
                                locked.save(update_fields=('state', 'reason', 'retry_at', 'claimed_at', 'updated_at'))
                                DICAdminAuditEvent.objects.create(
                                    actor=actor, action='housing_legacy_adult_hold_recovered' if adult_hold else 'housing_legacy_guardian_hold_recovered',
                                    target_type='HousingJob', target_id=str(locked.pk),
                                    details={'policy': 'dic2026_independent_housing'})
            claimed = claim_for_participants(edition.pk, ids, actor)
            if claimed:
                process_claim(*claimed, actor)
                return 'processed'
    except (AllocationError, ValidationError, PermissionDenied, DatabaseError,
            get_user_model().DoesNotExist):
        logger.warning('Housing processing unavailable; booking remains accessible and awaiting allocation.')
    except Exception:
        logger.error('Housing processing failed after independent payment settlement; internal details suppressed.')
    return 'awaiting'


def housing_public_state(participant_id, edition, assigned):
    """Only one public-facing label. Staff reasons never reach camper data."""
    if assigned:
        return {'status': 'assigned', 'message': 'House assigned'}
    # No job is not a payment failure. It may be a freshly settled order,
    # disabled automation, an unapproved configuration, or staff supervision.
    return {'status': 'awaiting', 'message': 'Awaiting house allocation'}
