import csv
import io
from datetime import date, timedelta
from decimal import Decimal

from django.conf import settings
from django.contrib.auth import authenticate, login, logout
from django.contrib.auth import get_user_model
from django.core.paginator import EmptyPage, Paginator
from django.db.models import Count, Q, OuterRef, Subquery, Exists, Prefetch
from django.db.models import CharField
from django.db.models.functions import TruncDate, Cast
from django.http import HttpResponse, JsonResponse
from django.middleware.csrf import get_token
from django.utils import timezone
from django.utils.cache import patch_cache_control
from django.utils.decorators import method_decorator
from django.views.decorators.csrf import csrf_protect, ensure_csrf_cookie
from django.views.decorators.http import require_GET
from rest_framework import status
from rest_framework.exceptions import APIException, PermissionDenied, ValidationError, NotFound
from rest_framework.authentication import SessionAuthentication
from rest_framework.permissions import AllowAny, IsAuthenticated
from rest_framework.response import Response
from rest_framework.throttling import ScopedRateThrottle
from rest_framework.views import APIView
from rest_framework.negotiation import DefaultContentNegotiation

from .allocation import paid_participants, unallocated_paid_participants
from .registration_scope import active_orders, lifecycle_state, LABELS
from .models import (
    CampEdition,
    DICAdminAuditEvent,
    House,
    HouseAllocation,
    Participant,
    PaymentAttempt,
    RegistrationCategory,
    RegistrationOrder,
    RegistrationOrderItem,
)
from .pricing import (
    PricingConfigurationError,
    current_order_prices,
    revision_matches_current,
)
from .operations_exports import (
    create_word_report,
    registration_export_rows,
    spreadsheet_safe,
)


def _can(user, codename):
    return user.is_superuser or user.has_perm(f"dic.{codename}")


def _verified_order_queryset(queryset):
    return queryset.filter(
        status=RegistrationOrder.Status.CONFIRMED,
        payment_status=RegistrationOrder.PaymentStatus.PAID,
        payment_attempts__status=PaymentAttempt.Status.SUCCESSFUL,
    ).distinct()


def _order_needs_repricing(order):
    if order.registration_basis == 'tutor':
        return False
    if order.payment_status == RegistrationOrder.PaymentStatus.PAID:
        return False
    try:
        if 'items' in getattr(order, '_prefetched_objects_cache', {}):
            prices = current_order_prices(order, items=order.items.all())
            revision = order.current_price_revision
            return not revision_matches_current(revision, prices, edition=order.edition,
                                                lines=revision.items.all() if revision else None)
        prices = current_order_prices(order)
    except PricingConfigurationError:
        return True
    return not revision_matches_current(order.current_price_revision, prices)


def _edition_from_request(request):
    edition_id = request.query_params.get("edition")
    editions = CampEdition.objects.all()
    if edition_id:
        try:
            return editions.get(pk=int(edition_id))
        except (ValueError, CampEdition.DoesNotExist) as exc:
            raise ValidationError({"edition": "Select a valid camp edition."}) from exc
    active = editions.filter(is_active=True).first()
    return active or editions.order_by("-year").first()


def _base_orders(edition, include_deleted=False):
    queryset = RegistrationOrder.objects.select_related(
        "edition",
        "primary_registrant",
        "current_price_revision",
    ).prefetch_related(
        "items__participant",
        "items__category__edition",
        "items__participant__house_allocations__house",
        "items__participant__house_allocations__edition",
        "payment_attempts",
        "price_revisions__items",
        "current_price_revision__items",
        "recovery_challenges__grants",
    )
    if not include_deleted:
        from .registration_cleanup import deleted_orders
        queryset = queryset.exclude(pk__in=deleted_orders().values('pk'))
    return queryset.filter(edition=edition) if edition else queryset.none()


def _apply_order_filters(queryset, params, user, export_limit=None):
    from .order_lifecycle import archive_query
    view = params.get('archive', 'active')
    if view not in ('active', 'expired', 'all', 'trash', 'archived'):
        raise ValidationError({'archive': 'Choose active, expired, all, archived or trash.'})
    from .registration_cleanup import deleted_orders, disposable_permission
    if view == 'trash':
        if not disposable_permission(user):
            raise PermissionDenied('Trash access requires registration management and deletion permissions.')
        queryset = queryset.filter(pk__in=deleted_orders().values('pk'))
    else:
        queryset = queryset.exclude(pk__in=deleted_orders().values('pk'))
    archived = archive_query()
    if view == 'active':
        queryset = active_orders(queryset)
    elif view == 'archived':
        from .registration_cleanup import archived_test_orders
        queryset = queryset.filter(pk__in=archived_test_orders().values('pk'))
    elif view == 'expired':
        queryset = queryset.filter(archived)
    for parameter, field in (
        ("status", "status"),
        ("payment_status", "payment_status"),
    ):
        value = params.get(parameter)
        if value:
            if value not in dict(
                RegistrationOrder._meta.get_field(field).choices
            ):
                raise ValidationError({parameter: "Select a valid filter value."})
            queryset = queryset.filter(**{field: value})
    category = params.get("category")
    if category:
        try:
            queryset = queryset.filter(items__category_id=int(category))
        except ValueError as exc:
            raise ValidationError({"category": "Select a valid category."}) from exc
    house = params.get("house")
    if house:
        try:
            house = int(house)
        except (TypeError, ValueError) as exc:
            raise ValidationError({"house": "Select a valid house."}) from exc
        queryset = queryset.filter(
            items__participant__house_allocations__house_id=house,
            items__participant__house_allocations__status=HouseAllocation.Status.ALLOCATED,
        )
    for parameter, lookup in (("date_from", "gte"), ("date_to", "lte")):
        value = params.get(parameter)
        if value:
            try:
                parsed = date.fromisoformat(value)
            except (TypeError, ValueError) as exc:
                raise ValidationError(
                    {parameter: "Use an ISO date in YYYY-MM-DD format."}
                ) from exc
            queryset = queryset.filter(**{f"created_at__date__{lookup}": parsed})
    query = params.get("q", "").strip()
    if query:
        clauses = Q(public_id__icontains=query) | Q(
            items__participant__full_name__icontains=query
        )
        if _can(user, "can_view_dic_contact_information"):
            clauses |= (
                Q(primary_registrant__full_name__icontains=query)
                | Q(primary_registrant__email__icontains=query)
                | Q(primary_registrant__phone__icontains=query)
                | Q(items__participant__email__icontains=query)
                | Q(items__participant__phone__icontains=query)
            )
        queryset = queryset.filter(clauses)
    if params.get("requiring_repricing") == "true":
        if export_limit and queryset.distinct().count() > export_limit:
            raise ValidationError({"detail": "Limit exports to 5,000 candidate records using filters."})
        queryset = [
            order
            for order in queryset.distinct()
            if _order_needs_repricing(order)
        ]
        return queryset
    return queryset.distinct()


def _verified_payment(order):
    return (
        order.status == RegistrationOrder.Status.CONFIRMED
        and order.payment_status == RegistrationOrder.PaymentStatus.PAID
        and any(
            attempt.status == PaymentAttempt.Status.SUCCESSFUL
            for attempt in order.payment_attempts.all()
        )
    )


def _operation_read_metadata(orders):
    from .models import OrderExpiry
    # Use the same latest successful audit events as is_deleted/archived_test_orders.
    audit = DICAdminAuditEvent.objects.filter(target_type='RegistrationOrder',
        target_id=Cast(OuterRef('pk'), CharField()))
    deletion = audit.filter(action__in=('registration_trashed', 'registration_restored')).order_by('-pk')
    archive = audit.filter(action__in=('registration_test_archived', 'registration_unarchived',
                                    'registration_restored')).order_by('-pk')
    return orders.annotate(
        _ops_delete_state=Subquery(deletion.values('action')[:1]),
        _ops_delete_at=Subquery(deletion.values('created_at')[:1]),
        _ops_archive_state=Subquery(archive.values('action')[:1]),
        _ops_expiry_recorded=Exists(OrderExpiry.objects.filter(order_id=OuterRef('pk'))))


def _read_order_expiry(order, expiry_active):
    from .order_lifecycle import deadline, metadata
    if expiry_active is None or not hasattr(order, '_ops_expiry_recorded'):
        return metadata(order)
    protected = (order.registration_basis != 'paid' or order.payment_status in ('paid', 'refunded')
                 or any(a.status == 'successful' for a in order.payment_attempts.all()))
    expires = deadline(order)
    enforced = expiry_active and not protected
    return dict(enforced=enforced, expires_at=expires.isoformat(),
        expired=enforced and timezone.now() >= expires, expiry_recorded=order._ops_expiry_recorded)


def _order_data(order, user, include_detail=False, expiry_active=None):
    from .tutor_registration import authorization_state
    has_contacts = _can(user, "can_view_dic_contact_information")
    successful = _verified_payment(order)
    tutor_status = authorization_state(order)
    participants = []
    for item in order.items.all():
        participant = item.participant
        allocations = [
            {
                "edition_year": allocation.edition.year,
                "house": allocation.house.name,
                "status": allocation.status,
            }
            for allocation in participant.house_allocations.all()
            if allocation.status == HouseAllocation.Status.ALLOCATED
        ]
        row = {
            "id": str(participant.pk),
            "name": participant.full_name,
            "category": item.category_name_snapshot,
            "category_id": item.category_id,
            "quoted_fee_ngn": str(item.fee_snapshot_ngn),
            "verified_paid": successful,
            "registration_basis": order.registration_basis,
            "tutor_authorization_status": tutor_status,
            "allocations": allocations,
        }
        if has_contacts:
            row.update(
                {
                    "email": participant.email,
                    "phone": participant.phone,
                    "address": participant.address,
                }
            )
        participants.append(row)

    has_finance = _can(user, "can_view_dic_finance")
    data = {
        'lifecycle': _read_order_expiry(order, expiry_active),
        "id": str(order.public_id),
        "edition": {"id": order.edition_id, "name": order.edition.name, "year": order.edition.year},
        "status": order.status,
        "payment_status": order.payment_status,
        "registration_basis": order.registration_basis,
        "tutor_authorization_status": tutor_status,
        "verified_paid": successful,
        "created_at": order.created_at.isoformat(),
        "submitted_at": order.submitted_at.isoformat(),
        "participant_count": len(participants),
        "participants": participants,
        "categories": sorted({item.category_name_snapshot for item in order.items.all()}),
        "quoted_total_ngn": str(order.current_price_revision.total_amount_ngn if order.current_price_revision_id else (sum((item.fee_snapshot_ngn for item in order.items.all()), Decimal(0)) or 0)),
        "requires_repricing": _order_needs_repricing(order),
        "recovery_status": _recovery_status(order),
    }
    if has_contacts:
        data["registrant"] = {
            "name": order.primary_registrant.full_name,
            "email": order.primary_registrant.email,
            "phone": order.primary_registrant.phone,
        }
    from .registration_cleanup import disposable_permission, disposal_blocker, is_deleted, deletion_event
    if disposable_permission(user):
        snapshot = hasattr(order, '_ops_delete_state')
        deleted = order._ops_delete_state == 'registration_trashed' if snapshot else is_deleted(order)
        reason = disposal_blocker(order)
        deleted_at = order._ops_delete_at if snapshot and deleted else None
        if not snapshot and deleted:
            event = deletion_event(order)
            deleted_at = event.created_at if event else None
        data['record_state'] = 'deleted' if deleted else 'normal'
        data['deleted_at'] = deleted_at.isoformat() if deleted_at else None
        data['deletion'] = {'eligible': not deleted and not bool(reason), 'reason': 'Already in Trash.' if deleted else reason, 'reversible': True}
        data['restore'] = {'eligible': deleted and not bool(reason), 'reason': reason if deleted else 'Not in Trash.'}
        from .registration_cleanup import archive_blocker, archived_test_orders, payment_cleanup_state
        archived = (order._ops_archive_state == 'registration_test_archived' if snapshot
                    else archived_test_orders().filter(pk=order.pk).exists())
        # archive_blocker currently returns only the deletion-related blocker;
        # use the shared predicate for detail callers without a list snapshot.
        archive_reason = ('Restore this registration from Trash before archiving it.' if deleted else '') if snapshot else archive_blocker(order)
        data['test_cleanup'] = {'payment_state': payment_cleanup_state(order),
            'archived': archived, 'can_archive': not deleted, 'can_unarchive': not deleted and archived,
            'archive_reason': archive_reason, 'can_recheck': user.has_perm('dic.can_view_dic_finance')}
        if not deleted and data['test_cleanup']['archived']:
            data['record_state'] = 'archived'
    if include_detail and user.has_perm('dic.change_registrationorder') and user.has_perm('dic.can_manage_registration_access'):
        from django.urls import reverse
        data['management_url'] = reverse('admin:dic_registration_cleanup', args=[order.pk])
    if has_finance and include_detail:
        data["pricing_revisions"] = [
            {
                "revision": revision.revision_number,
                "total_ngn": str(revision.total_amount_ngn),
                "created_at": revision.created_at.isoformat(),
                "accepted_at": revision.accepted_at.isoformat() if revision.accepted_at else None,
                "items": [
                    {
                        "category": item.category_name_snapshot,
                        "price_type": item.price_type,
                        "fee_ngn": str(item.fee_snapshot_ngn),
                    }
                    for item in revision.items.all()
                ],
            }
            for revision in order.price_revisions.all()
        ]
        data["payment_attempts"] = [
            {
                "reference": attempt.reference,
                "resolution_count": attempt.resolutions.count(),
                "status": attempt.status,
                "expected_amount_ngn": str(Decimal(attempt.amount_kobo) / 100),
                "provider_amount_ngn": (
                    str(Decimal(attempt.provider_reported_amount_kobo) / 100)
                    if attempt.provider_reported_amount_kobo is not None
                    else None
                ),
                "currency": attempt.currency,
                "registration_lifecycle": lifecycle_state(attempt.order),
                "registration_state": LABELS[lifecycle_state(attempt.order)],
                "provider_currency": attempt.provider_reported_currency or None,
                "provider_status": attempt.provider_status,
                "provider_paid_at": attempt.provider_paid_at.isoformat()
                if attempt.provider_paid_at
                else None,
                "reconciliation_reason": attempt.failure_code or None,
                "webhook_events": [
                    {
                        "event_type": event.event_type,
                        "status": event.processing_status,
                        "created_at": event.created_at.isoformat(),
                    }
                    for event in attempt.webhook_events.all()
                ],
            }
            for attempt in order.payment_attempts.all()
        ]
        data["audit_history"] = [
            {
                "actor": event.actor.get_username() if event.actor else "System",
                "action": event.action,
                "created_at": event.created_at.isoformat(),
                "details": event.details,
            }
            for event in DICAdminAuditEvent.objects.filter(
                Q(target_id=str(order.pk))
                | Q(target_id=str(order.public_id))
            ).select_related("actor")[:50]
        ] if _can(user, "can_view_dic_audit") else []
    return data


def _recovery_status(order):
    prefetched = 'recovery_challenges' in getattr(order, '_prefetched_objects_cache', {})
    latest = (max(order.recovery_challenges.all(), key=lambda row: row.created_at, default=None)
              if prefetched else order.recovery_challenges.order_by("-created_at").first())
    if latest is None:
        return "No recovery activity"
    now = timezone.now()
    active = (any(row.revoked_at is None and row.expires_at > now for row in latest.grants.all())
              if 'grants' in getattr(latest, '_prefetched_objects_cache', {})
              else latest.grants.filter(revoked_at__isnull=True, expires_at__gt=now).exists())
    if active:
        return "Recovery access issued"
    return latest.get_delivery_status_display()


def _participant_queryset(edition):
    # Resolve active order membership once for the participant page and its
    # related item fetch. Both queries use the same scoped read snapshot.
    order_ids = list(active_orders().filter(edition=edition).order_by().values_list("pk", flat=True))
    items = RegistrationOrderItem.objects.filter(order_id__in=order_ids).select_related(
        "order__edition", "category").prefetch_related("order__payment_attempts").order_by("-created_at")
    allocations = HouseAllocation.objects.filter(edition=edition, status=HouseAllocation.Status.ALLOCATED).select_related("house", "edition")
    queryset = Participant.objects.prefetch_related(
        Prefetch("registration_items", queryset=items, to_attr="_ops_active_items"),
        Prefetch("house_allocations", queryset=allocations, to_attr="_ops_allocations"),
    )
    # Membership is enough; a reverse JOIN plus DISTINCT forces PostgreSQL to
    # materialise duplicate participant rows before paginating.
    return queryset.filter(pk__in=items.values("participant_id"))


def _apply_participant_filters(queryset, params, user, edition=None):
    query = params.get("q", "").strip()
    if query:
        condition = Q(full_name__icontains=query)
        if _can(user, "can_view_dic_contact_information"):
            condition |= Q(email__icontains=query) | Q(phone__icontains=query)
        queryset = queryset.filter(condition)
    items = RegistrationOrderItem.objects.filter(order__in=active_orders().filter(edition=edition))
    for parameter in ("category", "house"):
        value = params.get(parameter)
        if value:
            try:
                value = int(value)
            except (TypeError, ValueError) as exc:
                raise ValidationError(
                    {parameter: "Select a valid filter value."}
                ) from exc
            if parameter == "category":
                items = items.filter(category_id=value)
            else:
                queryset = queryset.filter(pk__in=HouseAllocation.objects.filter(
                    edition=edition, house_id=value, status=HouseAllocation.Status.ALLOCATED,
                ).values("participant_id"))
    payment_status = params.get("payment_status")
    if payment_status:
        if payment_status not in dict(RegistrationOrder.PaymentStatus.choices):
            raise ValidationError(
                {"payment_status": "Select a valid payment status."}
            )
        items = items.filter(order__payment_status=payment_status)
    for parameter, lookup in (("date_from", "gte"), ("date_to", "lte")):
        value = params.get(parameter)
        if value:
            try:
                parsed = date.fromisoformat(value)
            except (TypeError, ValueError) as exc:
                raise ValidationError(
                    {parameter: "Use an ISO date in YYYY-MM-DD format."}
                ) from exc
            items = items.filter(**{f"order__created_at__date__{lookup}": parsed})
    if any(params.get(key) for key in ("category", "payment_status", "date_from", "date_to")):
        queryset = queryset.filter(pk__in=items.values("participant_id"))
    return queryset


def _participant_data(participant, user, edition=None):
    from .tutor_registration import authorization_state
    if hasattr(participant, '_ops_active_items'):
        item = next(iter(participant._ops_active_items), None)
        allocation = next(iter(participant._ops_allocations), None)
    else:
        item_query = participant.registration_items.filter(order__in=active_orders()).select_related(
            "order", "category", "order__edition").order_by("-created_at")
        allocation_query = participant.house_allocations.filter(status=HouseAllocation.Status.ALLOCATED).select_related("house", "edition")
        if edition:
            item_query = item_query.filter(order__edition=edition)
            allocation_query = allocation_query.filter(edition=edition)
        item = item_query.first()
        allocation = allocation_query.first()
    verified = False
    if item:
        verified = _verified_payment(item.order)
    data = {
        "id": str(participant.pk),
        "name": participant.full_name,
        "registration_reference": str(item.order.public_id) if item else None,
        "registration_order_id": str(item.order.public_id) if item else None,
        "registration_date": item.order.created_at.isoformat() if item else None,
        "category": item.category_name_snapshot if item else None,
        "payment_status": item.order.payment_status if item else None,
        "registration_basis": item.order.registration_basis if item else None,
        "tutor_authorization_status": authorization_state(item.order) if item else None,
        "verified_paid": verified,
        "house": allocation.house.name if allocation else None,
        "sex": participant.sex,
        "academic_status": participant.academic_status,
        "occupation": participant.occupation,
        "marital_status": participant.marital_status,
    }
    if user.is_superuser or user.has_perm("dic.can_view_dic_contact_information"):
        data.update(
            {
                "email": participant.email,
                "phone": participant.phone,
                "address": participant.address,
                "date_of_birth": participant.date_of_birth.isoformat() if participant.date_of_birth else None,
                "age_declaration": participant.age_declaration,
                "adult_declared_on": participant.adult_declared_on.isoformat() if participant.adult_declared_on else None,
                "height_cm": str(participant.height_cm) if participant.height_cm is not None else None,
                "weight_kg": str(participant.weight_kg) if participant.weight_kg is not None else None,
            }
        )
    return data


def _paginate(queryset, request, serializer):
    try:
        page_number = max(1, int(request.query_params.get("page", "1")))
        page_size = min(100, max(1, int(request.query_params.get("page_size", "25"))))
    except ValueError as exc:
        raise ValidationError({"page": "Page and page_size must be integers."}) from exc
    paginator = Paginator(queryset, page_size)
    try:
        page = paginator.page(page_number)
    except EmptyPage:
        page = paginator.page(paginator.num_pages or 1)
    return {
        "count": paginator.count,
        "page": page.number,
        "page_size": page_size,
        "pages": paginator.num_pages,
        "results": [serializer(row) for row in page.object_list],
    }


class OperationsSessionPermission:
    def has_permission(self, request, view):
        return (
            request.user.is_authenticated
            and _can(request.user, "can_view_dic_operations")
        )


@ensure_csrf_cookie
@require_GET
def operations_csrf(request):
    response = JsonResponse({"csrfToken": get_token(request)})
    response["Cache-Control"] = "no-store"
    return response


class OperationsLoginView(APIView):
    authentication_classes = ()
    permission_classes = (AllowAny,)
    throttle_classes = (ScopedRateThrottle,)
    throttle_scope = "dic_ops_login"

    @method_decorator(csrf_protect)
    def dispatch(self, request, *args, **kwargs):
        return super().dispatch(request, *args, **kwargs)

    def allows_account(self, user):
        return _can(user, "can_view_dic_operations")

    def account_response(self, user):
        return _user_data(user)

    def post(self, request, **kwargs):
        username = request.data.get("username", "")
        password = request.data.get("password", "")
        if (
            not isinstance(username, str)
            or not isinstance(password, str)
            or len(username) > 150
            or len(password) > 1024
        ):
            return Response(
                {"detail": "Invalid username or password."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        user = authenticate(request=request, username=username, password=password)
        if user is None and "@" in username:
            matches = get_user_model().objects.filter(email__iexact=username, is_active=True)
            if matches.count() == 1:
                user = authenticate(
                    request=request,
                    username=matches.get().get_username(),
                    password=password,
                )
        if (
            user is None
            or not user.is_active
            or not self.allows_account(user)
        ):
            return Response(
                {"detail": "Invalid username or password."},
                status=status.HTTP_401_UNAUTHORIZED,
            )
        login(request, user)
        request.session.set_expiry(settings.SESSION_COOKIE_AGE)
        response = Response(self.account_response(user))
        response["Cache-Control"] = "no-store"
        return response


def _user_data(user):
    from .camper_recovery_api import can_recover_camper_accounts
    return {
        "id": user.pk,
        "username": user.get_username(),
        "display_name": user.get_full_name() or user.get_username(),
        "role": "System Administrator" if user.is_superuser else "DIC Operator",
        "can_access_campsite": bool(user.is_active and user.is_staff and _can(user, 'can_view_dic_operations')),
        "can_access_django_admin": bool(
            user.is_staff and (user.is_superuser or user.has_module_perms("dic"))
        ),
        "permissions": {
            "media": any(user.has_perm('dic.'+p) for p in ('view_campphotograph','view_campvideo','view_lecturerecording')),
            "registration_cleanup": bool(user.is_active and user.is_staff and user.has_perm('dic.delete_registrationorder') and user.has_perm('dic.can_manage_registration_access')),
            "manage_order_lifecycle": bool(user.is_active and user.is_staff and _can(user, 'manage_dic_order_lifecycle') and _can(user, 'can_view_dic_finance')),
            "competitions": bool(getattr(settings, 'DIC_COMPETITIONS_ENABLED', False) and any(
                user.has_perm('dic_competitions.' + permission) for permission in ('host_event', 'judge_event', 'manage_bank', 'approve_bank'))),
            "competition_host": user.has_perm('dic_competitions.host_event'),
            "competition_judge": user.has_perm('dic_competitions.judge_event'),
            "competition_bank": user.has_perm('dic_competitions.manage_bank'),
            "competition_review": user.has_perm('dic_competitions.approve_bank'),
            "exam_roster": bool(user.is_superuser),
            "classes": user.has_perm('dic.manage_dic_classes'),
            "announcements": any(user.has_perm('dic.' + p) for p in ('manage_dic_announcements', 'publish_dic_announcements')),
            "edit_announcements": user.has_perm('dic.manage_dic_announcements'),
            "publish_announcements": user.has_perm('dic.publish_dic_announcements'),
            "timetables": any(user.has_perm('dic.' + p) for p in ('view_timetableentry', 'manage_dic_timetables', 'publish_dic_timetables')),
            "operations": _can(user, "can_view_dic_operations"),
            "camper_account_recovery": can_recover_camper_accounts(user),
            "gratitude": __import__("dic_gratitude.access", fromlist=["is_owner"]).is_owner(user),
            "check_in": _can(user, "can_check_in_dic_participants"),
            "movement_view": user.has_perm('dic_movement.can_view_movements'),
            "movement_record": user.has_perm('dic_movement.can_record_movements'),
            "authorize_departure": user.has_perm('dic_movement.can_authorize_departure'),
            "scores": _can(user, "can_view_dic_scores"),
            "record_scores": _can(user, "can_record_dic_scores"),
            "correct_scores": _can(user, "can_correct_dic_scores"),
            "feedback": _can(user,'can_view_dic_feedback'),
            "feedback_details": _can(user,'can_read_dic_feedback_details'),
            "staff_feedback": _can(user,'can_submit_dic_staff_feedback'),
            "lecturer_feedback": _can(user,'can_submit_dic_lecturer_feedback'),
            "submit_welfare": _can(user,'can_submit_dic_welfare'),
            "welfare": _can(user,'can_view_dic_welfare'),
            "manage_welfare": _can(user,'can_manage_dic_welfare'),
            "feedback_entry": any(_can(user,permission) for permission in ('can_submit_dic_staff_feedback','can_submit_dic_lecturer_feedback')),
            "finance": _can(user, "can_view_dic_finance"),
            "finance_actions": {key: user.has_perm(f'dic_finance.can_{key}_finance') for key in
                ('view_details', 'record_income', 'submit_expense', 'approve', 'confirm_payment', 'manage_budget', 'reconcile', 'export')},
            "audit": _can(user, "can_view_dic_audit"),
            "contact_information": _can(user, "can_view_dic_contact_information"),
            "export_reports": _can(user, "can_export_dic_reports"),
            "export_contacts": _can(user, "can_export_dic_contact_information"),
            "ids": _can(user, "can_view_dic_ids"),
            "manage_ids": _can(user, "can_manage_dic_ids"),
            "review_id_sources": _can(user, "can_review_dic_enrollment_sources"),
        },
    }


class OperationsBaseView(APIView):
    authentication_classes = (SessionAuthentication,)
    permission_classes = (IsAuthenticated, OperationsSessionPermission)

    def initial(self, request, *args, **kwargs):
        super().initial(request, *args, **kwargs)
        # General Operations access is not participant/booking record authority.
        permission = {
            'OperationsDashboardView': 'view_registrationorder',
            'OperationsParticipantListView': 'view_participant',
            'OperationsParticipantDetailView': 'view_participant',
            'OperationsRegistrationListView': 'view_registrationorder',
            'OperationsRegistrationDetailView': 'view_registrationorder',
            'OperationsHouseView': 'view_houseallocation',
        }.get(type(self).__name__)
        if permission and not request.user.has_perm('dic.' + permission):
            raise PermissionDenied('Explicit record-view permission is required.')

    def finalize_response(self, request, response, *args, **kwargs):
        response = super().finalize_response(request, response, *args, **kwargs)
        # Keep endpoint-specific privacy directives while enforcing no storage.
        patch_cache_control(response, no_store=True)
        response["Pragma"] = "no-cache"
        return response


class OperationsLogoutView(OperationsBaseView):
    def post(self, request):
        logout(request)
        return Response(status=status.HTTP_204_NO_CONTENT)


class OperationsMeView(OperationsBaseView):
    def get(self, request):
        profile = _user_data(request.user)
        # Direct check-in visits normally pay two authenticated round trips.
        # Bootstrap only this opt-in list using the same permission-checked
        # read as its regular GET and the exact same authenticated principal.
        if request.query_params.get("bootstrap") == "check-in" and profile["can_access_campsite"]:
            from .checkin_api import CampCheckInView
            try:
                profile["check_in_bootstrap"] = CampCheckInView.read_list(request, allow_print=False).data
            except APIException:
                # Keep the authenticated workspace reachable when the list
                # is unavailable. Its normal GET provides the exact error.
                pass
        return Response(profile)


class OperationsFiltersView(OperationsBaseView):
    def get(self, request):
        edition = _edition_from_request(request)
        return Response(
            {
                "edition": {
                    "id": edition.pk,
                    "name": edition.name,
                    "year": edition.year,
                }
                if edition
                else None,
                "categories": list(
                    RegistrationCategory.objects.filter(
                        edition=edition,
                        is_active=True,
                    )
                    .order_by("name")
                    .values("id", "name")
                )
                if edition
                else [],
                "houses": list(
                    House.objects.filter(edition=edition)
                    .order_by("name")
                    .values("id", "name")
                )
                if edition
                else [],
            }
        )


def _registration_dashboard_version(edition, orders):
    """Opaque fingerprint for the registration totals, not a second eligibility definition."""
    from django.db.models import CharField, Max
    from django.db.models.functions import Cast
    from django.utils.crypto import salted_hmac

    # No item names, references or amounts are selected. Group actual order
    # state rather than relying on an updated_at field orders do not have.
    profile = list(orders.values('status', 'payment_status', 'registration_basis')
                   .annotate(count=Count('pk'), latest=Max(Cast('pk', CharField()))).order_by(
                       'status', 'payment_status', 'registration_basis'))
    items = RegistrationOrderItem.objects.filter(order_id__in=orders.values('pk')).aggregate(
        count=Count('pk'), latest=Max(Cast('pk', CharField())), participants=Count('participant_id', distinct=True))
    payments = PaymentAttempt.objects.filter(order_id__in=orders.values('pk')).aggregate(
        count=Count('pk'), latest=Max(Cast('pk', CharField())), updated=Max('updated_at'))
    return salted_hmac('dic-registration-overview-v1', str((getattr(edition, 'pk', None),
        getattr(edition, 'registration_status', None), profile, items, payments)), algorithm='sha256').hexdigest()


class OperationsDashboardView(OperationsBaseView):
    def get(self, request):
        try:
            days = int(request.query_params.get("days", "14"))
        except (TypeError, ValueError) as exc:
            raise ValidationError({"days": "Choose 7, 14 or 30 days."}) from exc
        if days not in (7, 14, 30):
            raise ValidationError({"days": "Choose 7, 14 or 30 days."})
        edition = _edition_from_request(request)
        # Resolve the operational membership once per request. Repeating
        # lifecycle/audit subqueries inside every dashboard aggregate made
        # PostgreSQL repeatedly evaluate the same active-booking population.
        active_ids = list(active_orders(RegistrationOrder.objects.filter(edition=edition))
                          .order_by().values_list("pk", flat=True)) if edition else []
        orders = _base_orders(edition, include_deleted=True).filter(pk__in=active_ids)
        registration_version = _registration_dashboard_version(edition, orders)
        if request.query_params.get('summary') == '1':
            return Response({'registration_version': registration_version})

        items = RegistrationOrderItem.objects.filter(order__in=orders)
        # Materialize active person IDs once. Use precisely this membership
        # for the registered total and the house/unallocated read aggregates.
        registered_people = set(items.order_by().values_list('participant_id', flat=True))
        # Preserve the existing confirmed/paid/successful-attempt predicate,
        # but resolve it once so the participant count does not join the
        # registration table twice inside a nested membership query.
        verified_order_ids = list(_verified_order_queryset(orders).order_by().values_list('pk', flat=True))
        unpaid_orders = orders.filter(
            payment_status__in=(
                RegistrationOrder.PaymentStatus.PENDING,
                RegistrationOrder.PaymentStatus.FAILED,
            )
        ).exclude(status=RegistrationOrder.Status.CANCELLED)

        attention = []
        repricing_ids = []
        # Only pricing evidence is needed for the unpaid attention scan. Avoid
        # prefetching participant contact/house and past recovery objects for
        # every unpaid booking, including those not present in the response.
        pricing_orders = unpaid_orders.prefetch_related(None).prefetch_related(
            "items__category__edition", "current_price_revision__items")
        for order in pricing_orders:
            if _order_needs_repricing(order):
                repricing_ids.append(order.pk)
                attention.append(
                    {
                        "type": "repricing",
                        "order_id": str(order.public_id),
                        "reference": str(order.public_id),
                        "message": "Pending order requires acceptance of the current price.",
                    }
                )

        reconciliation_count = None
        if _can(request.user, "can_view_dic_finance"):
            reconciliation_count = PaymentAttempt.objects.filter(
                order__in=orders,
                status__in=(
                    PaymentAttempt.Status.AMOUNT_MISMATCH,
                    PaymentAttempt.Status.RECONCILIATION_REQUIRED,
                ),
            ).count()
            unverified_paid = orders.filter(
                payment_status=RegistrationOrder.PaymentStatus.PAID,
            ).exclude(
                payment_attempts__status=PaymentAttempt.Status.SUCCESSFUL,
            ).values_list('public_id', flat=True)[:10]
            for public_id in unverified_paid:
                attention.append(
                    {
                        "type": "payment_review",
                        "order_id": str(public_id),
                        "reference": str(public_id),
                        "message": "Paid status has no successful verified attempt.",
                    }
                )
            for attempt in PaymentAttempt.objects.filter(
                order__in=orders,
                status__in=(
                    PaymentAttempt.Status.AMOUNT_MISMATCH,
                    PaymentAttempt.Status.RECONCILIATION_REQUIRED,
                ),
            ).select_related("order")[:10]:
                attention.append(
                    {
                        "type": "reconciliation",
                        "order_id": str(attempt.order.public_id),
                        "reference": str(attempt.order.public_id),
                        "message": "Payment attempt needs finance reconciliation.",
                    }
                )

        active_allocations = HouseAllocation.objects.filter(
            edition=edition,
            participant_id__in=registered_people,
            status=HouseAllocation.Status.ALLOCATED,
        )
        house_counts = list(
            House.objects.filter(edition=edition)
            .annotate(
                allocated_count=Count(
                    "allocations",
                    filter=Q(allocations__status=HouseAllocation.Status.ALLOCATED,
                        allocations__participant_id__in=registered_people),
                    distinct=True,
                )
            )
            .values("id", "name", "allocated_count", "capacity", "status")
            .order_by("name")
        ) if edition else []
        category_counts = list(
            items.values("category_name_snapshot")
            .annotate(participants=Count("participant_id", distinct=True))
            .order_by("category_name_snapshot")
        )
        distribution = list(
            orders.values("payment_status")
            .annotate(orders=Count("pk", distinct=True))
            .order_by("payment_status")
        )
        activity = list(
            orders.filter(created_at__date__gte=timezone.localdate() - timedelta(days=days - 1))
            .annotate(day=TruncDate("created_at"))
            .values("day")
            .annotate(orders=Count("pk", distinct=True), participants=Count("items", distinct=True))
            .order_by("day")
        )
        registered_participants = len(registered_people)
        # A submitted/unpaid form is an attempt, never a confirmed camper.
        # Reuse the established entitlement guard so verified payment evidence,
        # authorized complimentary tutors, and source restrictions stay intact.
        from .campsite_api import campsite_registration_snapshot
        confirmed_participants = len(campsite_registration_snapshot(edition)['eligible']) if edition else 0
        active_allocated_participants = active_allocations.values("participant_id").distinct().count()
        eligible_unallocated = (
            unallocated_paid_participants(edition, read_snapshot=True).filter(pk__in=registered_people).count() if edition else 0
        )
        # Recent rows need only order/category snapshots and payment statuses.
        # Avoid the registration detail graph (contacts, housing, recovery).
        recent = list(orders.select_related(None).prefetch_related(None).prefetch_related(
            'items', 'payment_attempts').order_by("-created_at", "-pk")[:8])
        for order in recent:
            if order.payment_status == RegistrationOrder.PaymentStatus.PAID and not _verified_payment(order):
                attention.append(
                    {
                        "type": "payment_review",
                        "order_id": str(order.public_id),
                        "reference": str(order.public_id),
                        "message": "Payment status needs verification review.",
                    }
                )
        return Response(
            {
                "registration_version": registration_version,
                "edition": {
                    "id": edition.pk,
                    "name": edition.name,
                    "year": edition.year,
                    "registration_status": edition.registration_status,
                    "camp_start_date": edition.camp_start_date.isoformat(),
                    "camp_end_date": edition.camp_end_date.isoformat(),
                    "venue": edition.venue_name,
                }
                if edition
                else None,
                "metrics": {
                    "orders": orders.count(),
                    "participants": registered_participants,
                    "confirmed_participants": confirmed_participants,
                    "verified_paid_orders": len(verified_order_ids),
                    "verified_paid_participants": RegistrationOrderItem.objects.filter(
                        order_id__in=verified_order_ids
                    ).values("participant_id").distinct().count(),
                    "pending_unpaid_orders": len(pricing_orders),
                    "complimentary_tutor_orders": orders.filter(registration_basis='tutor').count(),
                    "requiring_repricing": len(repricing_ids),
                    "reconciliation_cases": reconciliation_count,
                    "eligible_unallocated_participants": eligible_unallocated,
                    "allocated_participants": active_allocated_participants,
                },
                "category_distribution": category_counts,
                "payment_distribution": distribution,
                "house_distribution": house_counts,
                "registration_activity": [
                    {
                        "date": row["day"].isoformat(),
                        "orders": row["orders"],
                        "participants": row["participants"],
                    }
                    for row in activity
                ],
                "recent_registrations": [
                    {
                        "reference": str(order.public_id),
                        "created_at": order.created_at.isoformat(),
                        "status": order.status,
                        "payment_status": order.payment_status,
        "registration_basis": order.registration_basis,
                        "participants": order.items.count(),
                        "verified_paid": _verified_payment(order),
                        "categories": list(dict.fromkeys(item.category_name_snapshot for item in order.items.all())),
                    }
                    for order in recent[:3]
                ],
                "attention": attention[:20],
                "can_view_finance": _can(request.user, "can_view_dic_finance"),
                "can_view_audit": _can(request.user, "can_view_dic_audit"),
            }
        )


class OperationsRegistrationListView(OperationsBaseView):
    def get(self, request):
        edition = _edition_from_request(request)
        orders = _apply_order_filters(
            _operation_read_metadata(_base_orders(edition, include_deleted=request.query_params.get('archive') == 'trash')),
            request.query_params,
            request.user,
        )
        from .order_lifecycle import activation
        expiry_active = bool(activation())
        return Response(
            _paginate(orders, request, lambda order: _order_data(order, request.user, expiry_active=expiry_active))
        )


class OperationsRegistrationDetailView(OperationsBaseView):
    def get(self, request, public_id):
        edition = _edition_from_request(request)
        from .registration_cleanup import disposable_permission, is_deleted
        candidate = _base_orders(edition, include_deleted=True).filter(public_id=public_id).first()
        if candidate and is_deleted(candidate):
            if not disposable_permission(request.user):
                raise PermissionDenied('Trash access requires registration management permissions.')
            return Response(_order_data(candidate, request.user, include_detail=True))
        order = _apply_order_filters(
            _base_orders(edition).filter(public_id=public_id),
            {**request.query_params.dict(), 'archive': request.query_params.get('archive', 'all')},
            request.user,
        ).first()
        if order is None:
            return Response({"detail": "Registration not found."}, status=404)
        return Response(_order_data(order, request.user, include_detail=True))


class OperationsRegistrationDeleteView(OperationsBaseView):
    def post(self, request, public_id):
        from django.db import IntegrityError
        from django.db.models.deletion import ProtectedError
        from .registration_cleanup import delete_disposable_registration
        try:
            reference = delete_disposable_registration(public_id, request.user,
                request.data.get('confirmation'), request.data.get('reason', ''))
        except RegistrationOrder.DoesNotExist:
            return Response({'detail': 'Registration not found or already removed.'}, status=404)
        except (ProtectedError, IntegrityError):
            raise ValidationError('Protected records changed or still depend on this registration. Nothing was deleted.')
        return Response({'deleted': True, 'reversible': True, 'reference': reference})


class OperationsRegistrationRestoreView(OperationsBaseView):
    def post(self, request, public_id):
        from .registration_cleanup import restore_deleted_registration
        try:
            reference = restore_deleted_registration(public_id, request.user, request.data.get('confirmation'), request.data.get('reason', ''))
        except RegistrationOrder.DoesNotExist:
            return Response({'detail': 'Registration not found.'}, status=404)
        return Response({'restored': True, 'reference': reference})


class OperationsRegistrationArchiveView(OperationsBaseView):
    def post(self, request, public_id):
        from .registration_cleanup import archive_test_registration
        try:
            reference = archive_test_registration(public_id, request.user, request.data.get('confirmation'), request.data.get('reason', ''))
        except RegistrationOrder.DoesNotExist:
            return Response({'detail': 'Registration not found.'}, status=404)
        return Response({'archived': True, 'reference': reference})


class OperationsRegistrationUnarchiveView(OperationsBaseView):
    def post(self, request, public_id):
        from .registration_cleanup import archive_test_registration
        try:
            reference = archive_test_registration(public_id, request.user, request.data.get('confirmation'), request.data.get('reason', ''), unarchive=True)
        except RegistrationOrder.DoesNotExist:
            return Response({'detail': 'Registration not found.'}, status=404)
        return Response({'unarchived': True, 'reference': reference})


class OperationsRegistrationRecheckView(OperationsBaseView):
    def post(self, request, public_id):
        from .registration_cleanup import disposable_permission
        from .payment_views import _verify_attempt
        from .payments import PaystackClient
        if not disposable_permission(request.user) or not request.user.has_perm('dic.can_view_dic_finance'):
            raise PermissionDenied('Finance and registration management permissions are required.')
        order = RegistrationOrder.objects.filter(public_id=public_id).first()
        if order is None:
            return Response({'detail': 'Registration not found.'}, status=404)
        provider = PaystackClient()
        for attempt in order.payment_attempts.exclude(status='duplicate_success').order_by('-created_at')[:10]:
            _verify_attempt(attempt, provider)
        order.refresh_from_db()
        # Reuse the approved workerless processor outside settlement locks.
        from .housing_self_service import process_authorized_housing
        from .settlement_evidence import order_has_verified_settlement
        from .registration_cleanup import is_deleted
        if not is_deleted(order) and order_has_verified_settlement(order):
            for _ in range(min(order.items.count(), 20)):
                if process_authorized_housing([order]) != 'processed':
                    break
        # An explicit staff recheck may prepare first IDs only when the same
        # actor already holds the dedicated ID-management permission.
        # Preserve existing, revoked and expired credentials; replacements
        # remain a separate reviewed action.
        from .participant_services import ensure_enrollment, id_command
        from .registration_scope import operational_eligibility
        from .models import DigitalIDIssue
        from django.db import transaction
        from django.core.exceptions import ValidationError as DjangoValidationError
        if (request.user.has_perm('dic.can_manage_dic_ids')
                and not is_deleted(order) and order_has_verified_settlement(order)):
            for item in order.items.order_by('pk')[:20]:
                try:
                    with transaction.atomic():
                        enrollment = ensure_enrollment(item.pk)
                        if (operational_eligibility(enrollment)['eligible']
                                and not DigitalIDIssue.objects.filter(enrollment=enrollment).exists()):
                            id_command(enrollment.pk, 'issue', actor=request.user,
                                       reason='First issuance during authorised payment recovery.')
                except (DjangoValidationError, ValidationError):
                    continue
        return Response({'checked': True})


class OperationsParticipantListView(OperationsBaseView):
    def get(self, request):
        edition = _edition_from_request(request)
        participants = _apply_participant_filters(
            _participant_queryset(edition),
            request.query_params,
            request.user,
            edition,
        )
        ordering = request.query_params.get("ordering", "name")
        ordering_map = {
            "name": "full_name",
            "-name": "-full_name",
            "date": "active_registration_date",
            "-date": "-active_registration_date",
        }
        if ordering not in ordering_map:
            raise ValidationError({"ordering": "Choose a supported sort order."})
        # Sorting through the reverse relation can duplicate a participant and
        # pull dates from hidden registrations. Use one active date per person.
        if ordering in ("date", "-date"):
            participants = participants.annotate(active_registration_date=Subquery(
                RegistrationOrderItem.objects.filter(participant_id=OuterRef('pk'),
                    order__in=active_orders().filter(edition=edition))
                .order_by('-created_at').values('order__created_at')[:1]))
        return Response(
            _paginate(
                participants.order_by(ordering_map[ordering], "pk"),
                request,
                lambda row: _participant_data(row, request.user, edition),
            )
        )


class OperationsParticipantDetailView(OperationsBaseView):
    def get(self, request, participant_id):
        edition = _edition_from_request(request)
        participant = _participant_queryset(edition).filter(pk=participant_id).first()
        if participant is None:
            return Response({"detail": "Participant not found."}, status=404)
        data = _participant_data(participant, request.user, edition)
        data["registrations"] = [
            _order_data(item.order, request.user)
            for item in participant.registration_items.select_related(
                "order__edition",
                "order__primary_registrant",
                "order__current_price_revision",
            )
            .filter(order__in=active_orders().filter(edition=edition))
            .order_by("-created_at")
        ]
        return Response(data)


class OperationsPaymentListView(OperationsBaseView):
    def get(self, request):
        if not _can(request.user, "can_view_dic_finance"):
            raise PermissionDenied
        edition = _edition_from_request(request)
        from .registration_scope import lifecycle_orders
        order_snapshot = lifecycle_orders(RegistrationOrder.objects.select_related("edition", "primary_registrant")).prefetch_related("payment_attempts")
        attempts = PaymentAttempt.objects.prefetch_related(
            Prefetch("order", queryset=order_snapshot), "webhook_events", "resolutions")
        if edition:
            attempts = attempts.filter(order__edition=edition)
        state = request.query_params.get("status")
        if state:
            if state not in dict(PaymentAttempt.Status.choices):
                raise ValidationError({"status": "Select a valid payment status."})
            attempts = attempts.filter(status=state)
        query = request.query_params.get("q", "").strip()
        if query:
            attempts = attempts.filter(
                Q(order__public_id__icontains=query)
                | Q(reference__icontains=query)
                | Q(provider_transaction_id__icontains=query)
            )
        if request.query_params.get("category"):
            try:
                category_id = int(request.query_params["category"])
            except ValueError as exc:
                raise ValidationError(
                    {"category": "Select a valid category."}
                ) from exc
            attempts = attempts.filter(order__items__category_id=category_id)
        if request.query_params.get("house"):
            try:
                house_id = int(request.query_params["house"])
            except ValueError as exc:
                raise ValidationError({"house": "Select a valid house."}) from exc
            attempts = attempts.filter(
                order__items__participant__house_allocations__house_id=house_id,
                order__items__participant__house_allocations__status=HouseAllocation.Status.ALLOCATED,
            )
        for parameter, lookup in (("date_from", "gte"), ("date_to", "lte")):
            value = request.query_params.get(parameter)
            if value:
                try:
                    parsed = date.fromisoformat(value)
                except (TypeError, ValueError) as exc:
                    raise ValidationError(
                        {parameter: "Use an ISO date in YYYY-MM-DD format."}
                    ) from exc
                attempts = attempts.filter(**{f"created_at__date__{lookup}": parsed})

        def serialize(attempt):
            return {
                "reference": attempt.reference,
                "resolution_count": attempt.resolutions.count(),
                "order_reference": str(attempt.order.public_id),
                "registration_lifecycle": lifecycle_state(attempt.order),
                "registration_state": LABELS[lifecycle_state(attempt.order)],
                "status": attempt.status,
                "verified_paid": _verified_payment(attempt.order),
                "expected_amount_ngn": str(Decimal(attempt.amount_kobo) / 100),
                "provider_amount_ngn": (
                    str(Decimal(attempt.provider_reported_amount_kobo) / 100)
                    if attempt.provider_reported_amount_kobo is not None
                    else None
                ),
                "currency": attempt.currency,
                "provider_currency": attempt.provider_reported_currency or None,
                "provider_status": attempt.provider_status or None,
                "provider_paid_at": attempt.provider_paid_at.isoformat()
                if attempt.provider_paid_at
                else None,
                "reconciliation_reason": attempt.failure_code or None,
                "created_at": attempt.created_at.isoformat(),
                "verified_at": attempt.verified_at.isoformat()
                if attempt.verified_at
                else None,
                "webhook_events": [
                    {
                        "event_type": event.event_type,
                        "status": event.processing_status,
                        "created_at": event.created_at.isoformat(),
                    }
                    for event in attempt.webhook_events.all()
                ],
            }

        return Response(_paginate(attempts, request, serialize))


class OperationsHouseView(OperationsBaseView):
    def get(self, request):
        edition = _edition_from_request(request)
        if edition is None:
            return Response({"edition": None, "houses": [], "allocations": [], "eligible_unallocated": 0})
        # Compute the operational membership once, not inside housing's
        # settlement and allocation joins. The authoritative paid eligibility
        # checks remain unchanged.
        from .registration_scope import active_order_ids
        active_people = list(RegistrationOrderItem.objects.filter(
            order_id__in=active_order_ids(edition)).order_by().values_list(
                "participant_id", flat=True).distinct())
        houses = House.objects.filter(edition=edition).annotate(
            allocated_count=Count(
                "allocations",
                filter=Q(allocations__status=HouseAllocation.Status.ALLOCATED,
                    allocations__participant_id__in=active_people),
                distinct=True,
            )
        ).order_by("name")
        paid = paid_participants(edition, read_snapshot=True)
        allocations = HouseAllocation.objects.filter(edition=edition).annotate(
            _ops_paid=Exists(paid.filter(pk=OuterRef("participant_id")))).select_related(
            "participant",
            "house",
            "allocated_by",
            "previous_allocation",
        )
        search = request.query_params.get("q", "").strip()[:200]
        if request.query_params.get("compact") == "1":
            allocations = allocations.filter(status=HouseAllocation.Status.ALLOCATED, participant_id__in=active_people, participant__full_name__icontains=search) if search else allocations.none()
        return Response(
            {
                "edition": {"id": edition.pk, "name": edition.name, "year": edition.year},
                "eligible_unallocated": paid.exclude(pk__in=HouseAllocation.objects.filter(edition=edition,
                    status=HouseAllocation.Status.ALLOCATED).values("participant_id")).filter(pk__in=active_people).count(),
                "houses": [
                    {
                        "id": house.pk,
                        "name": house.name,
                        "gender": house.gender,
                        "purpose": house.purpose,
                        "capacity": house.capacity,
                        "badge_colour": house.badge_colour,
                        "status": house.status,
                        "allocated_count": house.allocated_count,
                    }
                    for house in houses
                ],
                "allocations": _paginate(
                    allocations,
                    request,
                    lambda allocation: {
                        "participant": allocation.participant.full_name,
                        "participant_id": str(allocation.participant_id),
                        "house": allocation.house.name,
                        "status": allocation.status,
                        "allocated_at": allocation.allocated_at.isoformat(),
                        "allocated_by": allocation.allocated_by.get_username()
                        if allocation.allocated_by
                        else None,
                        "reason": allocation.change_reason or allocation.resolution_reason or None,
                        "verified_eligible": allocation._ops_paid,
                    },
                ),
            }
        )




class OperationsHousingJobsView(OperationsBaseView):
    """Housing holds in Operations, no participant access to internal reasons."""

    def get(self, request):
        if not _can(request.user, 'view_houseallocation'):
            raise PermissionDenied('Housing records permission required.')
        from .models import HousingJob
        edition = _edition_from_request(request)
        if not edition:
            return Response({'jobs': [], 'can_retry': False})
        jobs = (HousingJob.objects.filter(edition=edition, state__in=['held', 'failed'])
                .select_related('participant').order_by('created_at', 'pk')[:100])
        return Response({'can_retry': _can(request.user, 'can_process_housing_queue'),
                         'jobs': [{'id': job.pk, 'participant': job.participant.full_name,
                                   'state': job.state, 'reason': job.reason,
                                   'attempts': job.attempts}
                                  for job in jobs]})


class OperationsHousingRetryView(OperationsBaseView):
    """Explicit staff-approved retry: a held case is never silently reset."""

    def post(self, request, job_id):
        from .models import HousingJob
        from .housing_queue import retry
        from .allocation import AllocationError
        from .housing_service import permitted
        permitted(request.user, 'can_process_housing_queue')
        edition = _edition_from_request(request)
        if not edition or not HousingJob.objects.filter(pk=job_id, edition=edition).exists():
            raise NotFound('Housing review case not found.')
        reason = request.data.get('reason')
        if not isinstance(reason, str) or not 5 <= len(reason.strip()) <= 500:
            raise ValidationError({'reason': 'Enter a review reason (5–500 characters).'})
        try:
            retry(job_id, request.user, reason.strip())
        except AllocationError as exc:
            raise ValidationError({'housing': str(exc)}) from exc
        # No paid worker needed: Operations can process the supervised retry
        # immediately, outside settlement and after the retry is committed.
        state = 'pending'
        try:
            from .housing_service import require_automation
            from .housing_queue import claim_for_participants, process_claim
            require_automation(edition)
            participant_id = HousingJob.objects.values_list('participant_id', flat=True).get(pk=job_id)
            claimed = claim_for_participants(edition.pk, [participant_id], request.user)
            if claimed:
                state = process_claim(*claimed, request.user)
        except Exception:
            # A housing failure must not disturb staff login or financial data.
            state = 'pending'
        return Response({'state': state,
                         'message': 'Housing assigned.' if state == 'completed'
                         else 'Housing remains awaiting allocation; review the case if needed.'})


class OperationsActivityView(OperationsBaseView):
    def get(self, request):
        if not _can(request.user, "can_view_dic_audit"):
            raise PermissionDenied
        queryset = DICAdminAuditEvent.objects.select_related("actor").all()
        if not request.user.has_perm('dic_movement.can_view_movements'):
            queryset = queryset.exclude(action__in=['camper_departure', 'camper_return'])
        return Response(
            _paginate(
                queryset,
                request,
                lambda event: {
                    "id": event.pk,
                    "actor": event.actor.get_username() if event.actor else "System",
                    "action": event.action,
                    "target_type": event.target_type,
                    "target_id": event.target_id,
                    "details": event.details,
                    "created_at": event.created_at.isoformat(),
                },
            )
        )


def _report_rows(report_type, queryset, user, edition=None):
    include_contacts = _can(user, "can_export_dic_contact_information")
    include_finance = _can(user, "can_view_dic_finance")
    if report_type == "registrations":
        return registration_export_rows(queryset, include_contacts)
    if report_type == "participants":
        headers = ["Participant ID", "Name", "Registration reference", "Category", "Payment status", "Verified paid", "House", "Registration date"]
        if include_contacts:
            headers.extend(("Email", "Phone", "Address"))
        rows = []
        for participant in queryset:
            item = min(participant._ops_active_items, key=lambda row: row.pk, default=None)
            allocation = next(iter(participant._ops_allocations), None)
            row = [
                str(participant.pk),
                participant.full_name,
                str(item.order.public_id) if item else "",
                item.category_name_snapshot if item else "",
                item.order.payment_status if item else "",
                "Yes" if item and _verified_payment(item.order) else "No",
                allocation.house.name if allocation else "",
                item.order.created_at.isoformat() if item else "",
            ]
            if include_contacts:
                row.extend((participant.email, participant.phone, participant.address))
            rows.append(row)
        return headers, rows
    if report_type == "payments":
        if not include_finance:
            raise PermissionDenied
        headers = ["Registration reference", "Payment reference", "Expected amount (NGN)", "Provider amount (NGN)", "Currency", "Provider currency", "Attempt status", "Verified paid", "Provider completion time", "Reconciliation reason", "Registration lifecycle"]
        rows = [
            [
                str(attempt.order.public_id),
                attempt.reference,
                str(Decimal(attempt.amount_kobo) / 100),
                str(Decimal(attempt.provider_reported_amount_kobo) / 100) if attempt.provider_reported_amount_kobo is not None else "",
                attempt.currency,
                attempt.provider_reported_currency,
                attempt.status,
                "Yes" if _verified_payment(attempt.order) else "No",
                attempt.provider_paid_at.isoformat() if attempt.provider_paid_at else "",
                attempt.failure_code,
                LABELS[lifecycle_state(attempt.order)],
            ]
            for attempt in queryset
        ]
        return headers, rows
    if report_type == "categories":
        return (
            ["Edition", "Category", "Active", "Regular fee (NGN)", "Early-bird fee (NGN)"],
            [
                [
                    category.edition.name,
                    category.name,
                    "Yes" if category.is_active else "No",
                    str(category.fee_ngn) if category.fee_ngn is not None else "",
                    str(category.early_bird_fee_ngn) if category.early_bird_fee_ngn is not None else "",
                ]
                for category in queryset
            ],
        )
    if report_type == "houses":
        return (
            ["Edition", "House", "Status", "Capacity", "Allocated participants"],
            [
                [
                    house.edition.name,
                    house.name,
                    house.status,
                    house.capacity if house.capacity is not None else "",
                    house.allocated_count,
                ]
                for house in queryset
            ],
        )
    if report_type == "attention":
        return (
            ["Registration reference", "Payment status", "Issue"],
            [
                [
                    str(order.public_id),
                    order.payment_status,
                    "Repricing required"
                    if _order_needs_repricing(order)
                    else "Payment status requires review",
                ]
                for order in queryset
            ],
        )
    raise ValidationError({"report": "Choose a supported report type."})


class ReportContentNegotiation(DefaultContentNegotiation):
    def filter_renderers(self, renderers, format):
        # The report endpoint owns these download formats; errors remain JSON.
        if format in ("csv", "docx"):
            return renderers
        return super().filter_renderers(renderers, format)


class OperationsReportView(OperationsBaseView):
    content_negotiation_class = ReportContentNegotiation
    def get(self, request):
        if not _can(request.user, "can_export_dic_reports"):
            raise PermissionDenied
        edition = _edition_from_request(request)
        report_type = request.query_params.get("report", "registrations")
        record_permission = {'registrations':'view_registrationorder','participants':'view_participant',
            'houses':'view_houseallocation'}.get(report_type)
        if record_permission and not request.user.has_perm('dic.' + record_permission):
            raise PermissionDenied('Explicit record-view permission is required for this export.')
        export_format = request.query_params.get("format", "csv").lower()
        if export_format not in ("csv", "docx"):
            raise ValidationError({"format": "Choose csv or docx."})
        params = request.query_params.copy()
        for key in ("format", "report"):
            params.pop(key, None)
        order_params = params.copy()
        if report_type == "payments":
            order_params.pop("status", None)
        orders = _apply_order_filters(
            _base_orders(edition),
            order_params,
            request.user,
            export_limit=5000,
        )
        if report_type == "registrations":
            queryset = orders
        elif report_type == "participants":
            queryset = _apply_participant_filters(
                _participant_queryset(edition),
                params,
                request.user,
                edition,
            )
        elif report_type == "payments":
            if not _can(request.user, "can_view_dic_finance"):
                raise PermissionDenied
            from .registration_scope import lifecycle_orders
            queryset = PaymentAttempt.objects.filter(order__edition=edition).prefetch_related(
                Prefetch("order", queryset=lifecycle_orders(
                    RegistrationOrder.objects.select_related("edition")).prefetch_related("payment_attempts")))
            for parameter, lookup in (("category", "order__items__category_id"), ("house", "order__items__participant__house_allocations__house_id")):
                if params.get(parameter):
                    try:
                        value = int(params[parameter])
                    except (TypeError, ValueError) as exc:
                        raise ValidationError({parameter: "Select a valid filter."}) from exc
                    queryset = queryset.filter(**{lookup: value})
            if params.get("house"):
                queryset = queryset.filter(order__items__participant__house_allocations__edition=edition, order__items__participant__house_allocations__status=HouseAllocation.Status.ALLOCATED)
            if params.get("payment_status"):
                queryset = queryset.filter(order__payment_status=params["payment_status"])
            queryset = queryset.distinct()
            if params.get("status"):
                if params["status"] not in dict(PaymentAttempt.Status.choices):
                    raise ValidationError({"status": "Select a valid payment status."})
                queryset = queryset.filter(status=params["status"])
            if params.get("q"):
                query = params["q"].strip()
                queryset = queryset.filter(
                    Q(order__public_id__icontains=query)
                    | Q(reference__icontains=query)
                    | Q(provider_transaction_id__icontains=query)
                )
            for parameter, lookup in (("date_from", "gte"), ("date_to", "lte")):
                value = params.get(parameter)
                if value:
                    try:
                        parsed = date.fromisoformat(value)
                    except (TypeError, ValueError) as exc:
                        raise ValidationError(
                            {parameter: "Use an ISO date in YYYY-MM-DD format."}
                        ) from exc
                    queryset = queryset.filter(
                        **{f"created_at__date__{lookup}": parsed}
                    )
        elif report_type == "categories":
            queryset = RegistrationCategory.objects.filter(edition=edition).select_related("edition")
        elif report_type == "houses":
            queryset = House.objects.filter(edition=edition).annotate(
                allocated_count=Count(
                    "allocations",
                    filter=Q(allocations__status=HouseAllocation.Status.ALLOCATED,
                        allocations__participant_id__in=RegistrationOrderItem.objects.filter(order__in=active_orders().filter(edition=edition)).values("participant_id")),
                    distinct=True,
                )
            ).select_related("edition")
        elif report_type == "attention":
            if isinstance(orders, list):
                orders = RegistrationOrder.objects.filter(pk__in=[order.pk for order in orders])
            queryset = orders.filter(
                Q(payment_status=RegistrationOrder.PaymentStatus.PAID)
                | Q(payment_status__in=(RegistrationOrder.PaymentStatus.PENDING, RegistrationOrder.PaymentStatus.FAILED))
            )
            if queryset.count() > 5000:
                raise ValidationError({"detail": "Limit exports to 5,000 candidate records using filters."})
            queryset = [order for order in queryset if _order_needs_repricing(order) or (order.payment_status == RegistrationOrder.PaymentStatus.PAID and not _verified_payment(order))]
        else:
            raise ValidationError({"report": "Choose a supported report type."})

        if not isinstance(queryset, list) and queryset.count() > 5000:
            raise ValidationError({"detail": "Limit exports to 5,000 records using filters."})
        queryset = list(queryset[:5001])
        if len(queryset) > 5000:
            raise ValidationError({"detail": "Limit exports to 5,000 records using filters."})
        headers, rows = _report_rows(report_type, queryset, request.user, edition)
        if report_type == "attention":
            for row, order in zip(rows, queryset):
                if _order_needs_repricing(order):
                    row[2] = "Repricing required"
                else:
                    row[2] = "Payment status requires review"
        safe_rows = [[spreadsheet_safe(value) for value in row] for row in rows]
        filter_values = {
            key: request.query_params.get(key)
            for key in ("edition", "status", "payment_status", "category", "house", "date_from", "date_to", "q")
            if request.query_params.get(key)
        }
        details = {
            "report_type": report_type,
            "format": export_format,
            "filters": filter_values,
            "record_count": len(safe_rows),
            "edition_id": edition.pk if edition else None,
            "contact_information_included": _can(request.user, "can_export_dic_contact_information") and report_type in ("registrations", "participants"),
        }
        timestamp = timezone.localtime().strftime("%Y%m%d-%H%M")
        filename = f"dic-{report_type}-{timestamp}"
        if export_format == "csv":
            buffer = io.StringIO(newline="")
            writer = csv.writer(buffer)
            writer.writerow(headers)
            writer.writerows(safe_rows)
            response = HttpResponse(
                "\ufeff" + buffer.getvalue(),
                content_type="text/csv; charset=utf-8",
            )
            extension = "csv"
        else:
            content = create_word_report(
                f"DIC {report_type.replace('_', ' ').title()} Report",
                edition.name if edition else None,
                filter_values,
                headers,
                safe_rows,
            )
            response = HttpResponse(
                content,
                content_type="application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            )
            extension = "docx"
        DICAdminAuditEvent.objects.create(
            actor=request.user,
            action="operations_report_export",
            target_type=report_type,
            target_id="",
            details=details,
        )
        response["Content-Disposition"] = f'attachment; filename="{filename}.{extension}"'
        response["Cache-Control"] = "no-store"
        return response

