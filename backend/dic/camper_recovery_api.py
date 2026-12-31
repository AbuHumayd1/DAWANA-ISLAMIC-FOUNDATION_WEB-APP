"""In-person, staff-assisted recovery of existing camper booking accounts only.

Never create accounts, change payment or enrollment eligibility, or expose secrets
through an unauthenticated lookup. The existing email/code recovery remains intact.
"""
import re
import secrets
import uuid

from django.core import signing
from django.db import transaction
from django.db.models import Count, Q
from django.utils import timezone
from django.views.decorators.debug import sensitive_variables
from rest_framework import serializers
from rest_framework.exceptions import NotFound, PermissionDenied, ValidationError
from rest_framework.response import Response

from . import portal_accounts as accounts
from .launch_models import AcademicAssignment
from .models import (
    CampEdition, CampEnrollment, DICAdminAuditEvent, HouseAllocation, PortalAccount,
    PortalAccountBooking, PortalCredentialTransition, ParticipantPortalGrant,
    RegistrationOrder, RegistrationOrderItem,
)
from .operations_api import OperationsBaseView
from .registration_scope import active_orders, active_order_ids
from .security import digest_value

PERMISSION = 'dic.can_recover_dic_camper_accounts'
MAX_RESULTS = 25
SELECTION_SALT = "dic.camper-assisted-recovery.v1"


def can_recover_camper_accounts(user):
    return bool(user and user.is_authenticated and user.is_active and user.is_staff
                and user.has_perm('dic.can_view_dic_operations') and user.has_perm(PERMISSION))


def eligible_orders(queryset):
    # Archived, cancelled or revoked bookings must not be restored through recovery.
    return active_orders(queryset.filter(registration_basis='paid', access_token_revoked_at__isnull=True))


def recoverable(binding):
    return bool(binding and not binding.revoked_at and accounts.usable(binding.account))


class SearchInput(serializers.Serializer):
    query = serializers.CharField(min_length=2, max_length=200, trim_whitespace=True)


class RecoverInput(serializers.Serializer):
    selection = serializers.CharField(max_length=512)
    action = serializers.ChoiceField(choices=('username', 'reset'))
    identity_confirmed = serializers.BooleanField()


class CamperAccountRecoveryBase(OperationsBaseView):
    def initial(self, request, *args, **kwargs):
        super().initial(request, *args, **kwargs)
        if not can_recover_camper_accounts(request.user):
            raise PermissionDenied('Camper account recovery permission is required.')
        accounts.require_accounts()

    def finalize_response(self, request, response, *args, **kwargs):
        response = super().finalize_response(request, response, *args, **kwargs)
        response['Cache-Control'] = 'private, no-store, max-age=0'
        return response


class CamperAccountRecoverySearchView(CamperAccountRecoveryBase):
    def post(self, request):
        payload = SearchInput(data=request.data)
        payload.is_valid(raise_exception=True)
        if set(request.data) != {'query'}:
            raise ValidationError('Submit only a camper search.')
        query = payload.validated_data['query']
        edition = CampEdition.objects.filter(is_active=True).first()
        if not edition:
            return Response({'results': [], 'more': False})
        # Names and IDs are submitted in a request body, not a URL/access log.
        terms = Q()
        for word in query.split():
            terms &= Q(participant__full_name__icontains=word)
        try:
            reference = uuid.UUID(query)
        except ValueError:
            reference = None
        if reference:
            terms |= Q(order__public_id=reference) | Q(participant_id=reference)
        enrollment_ids = list(CampEnrollment.objects.filter(edition=edition,
            participant_number__iexact=query).values_list('participant_id', flat=True))
        if enrollment_ids:
            terms |= Q(participant_id__in=enrollment_ids)
        ticket = re.fullmatch(r'DIC-(\d{4})-(\d{1,10})', query, flags=re.IGNORECASE)
        if ticket and int(ticket[1]) == edition.year and 0 < int(ticket[2]) <= 2147483647:
            terms |= Q(public_ticket_number__edition=edition, public_ticket_number__number=int(ticket[2]))
        # Materialize the lifecycle membership once, not a correlated subquery per participant.
        active = active_order_ids(edition)
        rows = list(RegistrationOrderItem.objects.filter(order_id__in=active,
            order__registration_basis='paid', order__access_token_revoked_at__isnull=True).filter(terms)
            .select_related('participant', 'order__primary_registrant', 'public_ticket_number')
            .order_by('participant__full_name', 'pk')[:MAX_RESULTS + 1])
        more, rows = len(rows) > MAX_RESULTS, rows[:MAX_RESULTS]
        participant_ids = {row.participant_id for row in rows}
        order_ids = {row.order_id for row in rows}
        enrollments = dict(CampEnrollment.objects.filter(edition=edition,
            participant_id__in=participant_ids).values_list('participant_id', 'participant_number'))
        classes = dict(AcademicAssignment.objects.filter(edition=edition,
            participant_id__in=participant_ids).values_list('participant_id', 'academic_class__name'))
        houses = dict(HouseAllocation.objects.filter(edition=edition, status='allocated',
            participant_id__in=participant_ids).values_list('participant_id', 'house__name'))
        bindings = {binding.order_id: binding for binding in PortalAccountBooking.objects.filter(
            order_id__in=order_ids).select_related('account__user')}
        account_ids = {binding.account_id for binding in bindings.values() if recoverable(binding)}
        booking_counts = dict(PortalAccountBooking.objects.filter(account_id__in=account_ids,
            revoked_at__isnull=True).values('account_id').annotate(total=Count('pk')).values_list('account_id', 'total'))
        family_counts = dict(RegistrationOrderItem.objects.filter(order_id__in=order_ids).values('order_id')
            .annotate(total=Count('pk')).values_list('order_id', 'total'))
        results = []
        for row in rows:
            binding = bindings.get(row.order_id)
            available = recoverable(binding)
            ticket_number = getattr(row, 'public_ticket_number', None)
            results.append({
                'item_id': row.pk,
                'name': row.participant.full_name,
                'participant_number': enrollments.get(row.participant_id, ''),
                'registration_reference': str(row.order.public_id),
                'ticket_reference': f'DIC-{edition.year}-{ticket_number.number}' if ticket_number else '',
                'class_name': classes.get(row.participant_id, ''),
                'house': houses.get(row.participant_id, ''),
                'registrant': row.order.primary_registrant.full_name,
                'booking_campers': family_counts.get(row.order_id, 0),
                'linked_bookings': booking_counts.get(binding.account_id, 0) if available else 0,
                'selection': signing.dumps({'staff': request.user.pk, 'session': digest_value(request.session.session_key or ''),
                    'item': row.pk, 'edition': edition.pk,
                    'account': binding.account_id, 'version': binding.account.credential_version}, salt=SELECTION_SALT) if available else None,
            })
        return Response({'results': results, 'more': more})


class CamperAccountRecoveryView(CamperAccountRecoveryBase):
    @transaction.atomic
    @sensitive_variables()
    def post(self, request):
        payload = RecoverInput(data=request.data)
        payload.is_valid(raise_exception=True)
        if set(request.data) != {'selection', 'action', 'identity_confirmed'}:
            raise ValidationError('Submit only the approved recovery fields.')
        data = payload.validated_data
        if not data['identity_confirmed']:
            raise ValidationError('Confirm the camper and account owner in person first.')
        edition = CampEdition.objects.filter(is_active=True).first()
        try:
            selection = signing.loads(data['selection'], salt=SELECTION_SALT, max_age=300)
        except signing.BadSignature:
            raise ValidationError('This selection expired or is invalid. Search again.') from None
        if (not edition or selection.get('staff') != request.user.pk or selection.get('edition') != edition.pk
                or not secrets.compare_digest(selection.get('session', ''), digest_value(request.session.session_key or ''))):
            raise PermissionDenied('This camper selection is not available in your session.')
        item = RegistrationOrderItem.objects.filter(pk=selection['item'], order__edition=edition).first()
        if not item:
            raise NotFound('Camper account unavailable for this edition.')
        # Match the established order -> account lock order for credential transitions.
        order = RegistrationOrder.objects.select_for_update().get(pk=item.order_id)
        if not eligible_orders(RegistrationOrder.objects.filter(pk=order.pk)).exists():
            raise NotFound('Camper account unavailable.')
        binding = PortalAccountBooking.objects.filter(order=order, revoked_at__isnull=True).first()
        if not binding or binding.account_id != selection['account']:
            raise NotFound('An existing camper account is unavailable. Ask a system administrator to review this booking.')
        account = PortalAccount.objects.select_for_update().select_related('user').get(pk=binding.account_id)
        if (not accounts.usable(account) or not PortalAccountBooking.objects.filter(pk=binding.pk,
                account=account, order=order, revoked_at__isnull=True).exists()):
            raise NotFound('Camper account unavailable.')
        if account.credential_version != selection['version']:
            raise ValidationError('This account changed since your search. Search again and confirm identity.')
        result = {'username': account.username_key}
        reset = data['action'] == 'reset'
        if reset:
            # Three readable groups of four independent characters (~59 bits).
            # No similar-looking I/O/0/1 or mixed-case transcription mistakes.
            # The separators are part of the password. Existing passwords stay unchanged.
            alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
            password = '-'.join(''.join(secrets.choice(alphabet) for _ in range(4)) for _ in range(3))
            accounts.password_policy(password, account.user)
            account.user.set_password(password)
            account.user.save(update_fields=['password'])
            account.credential_version += 1
            account.save(update_fields=['credential_version'])
            now = timezone.now()
            # Account sessions and pre-existing OTP booking grants are all
            # signed out. No other account's unrelated grants are touched.
            order_ids = PortalAccountBooking.objects.filter(account=account, revoked_at__isnull=True).values('order_id')
            ParticipantPortalGrant.objects.filter(revoked_at__isnull=True).filter(
                Q(portalaccountsession__account=account) | Q(scopes__order_id__in=order_ids)
            ).update(revoked_at=now)
            PortalCredentialTransition.objects.filter(account=account,
                consumed_at__isnull=True).update(consumed_at=now)
            # Never put password in audit, URLs, persistent state or later lookup.
            result['temporary_password'] = password
        DICAdminAuditEvent.objects.create(actor=request.user,
            action='camper_assisted_password_reset' if reset else 'camper_assisted_username_retrieved',
            target_type='PortalAccount', target_id=str(account.pk), details={
                'participant_id': str(item.participant_id), 'registration': str(order.public_id),
                'identity_confirmed': True, 'credential_version': account.credential_version})
        return Response(result)
