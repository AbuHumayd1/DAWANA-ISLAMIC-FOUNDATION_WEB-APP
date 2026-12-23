"""Read-only campsite foundation. No attendance, ledger, scoring or feedback writes."""
from django.utils import timezone
from django.db.models import Q
from django.db import connection
from rest_framework.exceptions import PermissionDenied
from rest_framework.response import Response
from .operations_api import OperationsBaseView, _edition_from_request
from .models import CampEdition, CampEnrollment, HouseAllocation, DigitalIDIssue, CampCheckIn
from .registration_scope import batch_operational_eligibility


def require_campsite_staff(user):
    if not (user.is_authenticated and user.is_active and user.is_staff
            and user.has_perm('dic.can_view_dic_operations')):
        raise PermissionDenied('Active authorized campsite staff access is required.')


def campsite_registration_snapshot(edition):
    """Distinct active people classified by the existing read-only eligibility guard."""
    eligibility = batch_operational_eligibility(edition)
    enrollments = {row.participant_id: row for row in CampEnrollment.objects.filter(edition=edition)}
    seen, eligible, awaiting_payment, attention, tutors = set(), set(), set(), set(), set()
    for item in eligibility.active_items:
        if item.participant_id in seen:
            continue
        seen.add(item.participant_id)
        enrollment = enrollments.get(item.participant_id)
        # The batch owns the existing active source rows, in source-PK order.
        # Construct the same unsaved enrollment using IDs; no contact/portrait
        # joins or issuance writes are required to classify ordinary campers.
        candidate = enrollment or CampEnrollment(participant_id=item.participant_id,
            edition=edition, source_item_id=item.pk)
        result = eligibility(candidate)
        if item.order.registration_basis == 'tutor':
            tutors.add(item.participant_id)
        if result['eligible']:
            eligible.add(item.participant_id)
        elif result['code'] == 'registration_not_verified_paid' and item.order.status != 'cancelled':
            awaiting_payment.add(item.participant_id)
        else:
            attention.add(item.participant_id)
    return dict(seen=seen, eligible=eligible, awaiting_payment=awaiting_payment,
                attention=attention, tutors=tutors)


def campsite_metrics(edition, arrival_snapshot=None):
    """Use the existing ID eligibility definition without preparing or issuing IDs."""
    registration = campsite_registration_snapshot(edition)
    seen, eligible, awaiting_payment, attention, tutors = (
        registration[key] for key in ('seen', 'eligible', 'awaiting_payment', 'attention', 'tutors'))
    allocated = set(HouseAllocation.objects.filter(edition=edition, status='allocated')
        .values_list('participant_id', flat=True))
    active_ids = DigitalIDIssue.objects.filter(enrollment__edition=edition,
        enrollment__participant_id__in=eligible, revoked_at__isnull=True,
        expires_at__gt=timezone.now(), verification_digest__isnull=False).exclude(
            Q(verification_secret='') | Q(verification_digest='')).values('enrollment_id').distinct().count()
    # Arrival records are distinct from daily attendance; scope to active registrations.
    arrived = None
    if CampCheckIn._meta.db_table in connection.introspection.table_names():
        arrived = set(CampCheckIn.objects.filter(edition=edition, participant_id__in=seen)
                      .values_list('participant_id', flat=True))
    if arrival_snapshot is not None:
        arrival_snapshot.update(seen=seen, eligible=eligible, arrived=arrived)
    from .headcount_api import additional_count
    additional = additional_count(edition)
    return dict(additional_attendees=additional, total_recorded_arrivals=len(arrived)+additional if arrived is not None and additional is not None else None, checked_in=len(arrived) if arrived is not None else None,
        eligible_not_arrived=len(eligible-arrived) if arrived is not None else None,
        registered_participants=len(seen), eligible_participants=len(eligible),
        awaiting_payment_verification=len(awaiting_payment),
        complimentary_tutors=len(tutors),
        assigned_participants=len((seen-tutors) & allocated), awaiting_house_assignment=len(eligible-allocated-tutors),
        active_ids=active_ids, requiring_attention=len(attention), attendance=None)


class CampsiteOverviewView(OperationsBaseView):
    def get(self, request):
        require_campsite_staff(request.user)
        edition = _edition_from_request(request)
        editions = list(CampEdition.objects.order_by('-year', '-pk').values('id', 'name', 'year'))
        snapshot = {}
        metrics = campsite_metrics(edition, arrival_snapshot=snapshot) if edition else None
        arrival = None
        if edition and snapshot.get('arrived') is not None:
            from .models import AcademicAssignment, AcademicClass, House
            seen, eligible, arrived = (snapshot[key] for key in ('seen', 'eligible', 'arrived'))
            def counts(ids):
                ids = set(ids) & seen
                return dict(registered=len(ids & eligible), checked_in=len(ids & arrived),
                    awaiting_check_in=len((ids & eligible)-arrived),
                    needs_registration_review=len(ids-eligible), cleared=len(ids & eligible & arrived))
            classes, houses = [], []
            if request.user.has_perm('dic.manage_dic_classes'):
                members = {}
                for cid, pid in AcademicAssignment.objects.filter(edition=edition).values_list('academic_class_id','participant_id'):
                    members.setdefault(cid,set()).add(pid)
                classes = [dict(name=name, **counts(members.get(cid, set()))) for cid,name in AcademicClass.objects.filter(edition=edition,active=True).values_list('pk','name')]
            if request.user.has_perm('dic.view_houseallocation'):
                members = {}
                for hid,pid in HouseAllocation.objects.filter(edition=edition,status='allocated').values_list('house_id','participant_id'):
                    members.setdefault(hid,set()).add(pid)
                houses = [dict(name=name, **counts(members.get(hid,set()))) for hid,name in House.objects.filter(edition=edition).values_list('pk','name')]
            arrival = dict(totals=counts(seen), classes=classes, houses=houses, generated_at=timezone.now().isoformat())
        return Response(dict(
            arrival=arrival,
            edition=dict(id=edition.pk, name=edition.name, year=edition.year, camp_start_date=edition.camp_start_date.isoformat(), camp_end_date=edition.camp_end_date.isoformat()) if edition else None,
            editions=editions, metrics=metrics,
            definitions=dict(
                registered_participants='Distinct participants with active registration items in this edition; trashed, archived, expired and cancelled bookings are excluded.',
                eligible_participants='Existing ID eligibility: confirmed registration, trusted payment evidence and no unresolved source or identity restriction.',
                awaiting_payment_verification='Non-cancelled participants failing the registration/payment state check. Other evidence problems appear under attention.',
                assigned_participants='Registered participants with an active allocation record in this edition; this is not a housing-policy certification.',
                awaiting_house_assignment='Eligible participants without an active allocation record in this edition.',
                active_ids='Eligible participants with an unrevoked, unexpired QR credential. Does not establish attendance.',
                requiring_attention='Ineligible participants requiring review beyond pending registration/payment state, among active registrations.',
                checked_in='Distinct active registrants with an initial physical arrival record.',
                eligible_not_arrived='Eligible active registrants without an initial arrival record.',
                additional_attendees='Additional name-only arrivals, excluding voided entries.',
                total_recorded_arrivals='Registered check-ins plus additional arrivals; not current physical occupancy.',
                attendance='Daily attendance is separate from initial check-in and is not measured here.')))
