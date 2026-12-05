import hashlib
import json
import uuid
from datetime import datetime
from decimal import Decimal
from urllib.parse import urlparse

from django.conf import settings
from django.db import IntegrityError, transaction
from django.utils import timezone
from rest_framework import status
from rest_framework.exceptions import APIException, NotFound, ValidationError
from rest_framework.permissions import AllowAny
from rest_framework.response import Response
from rest_framework.throttling import ScopedRateThrottle
from rest_framework.views import APIView

from .access import require_order_access
from .models import (
    PaymentAttempt,
    PaystackWebhookEvent,
    RegistrationOrder,
)
from .payments import (
    PaystackAPIError,
    PaystackClient,
    PaystackConfigurationError,
    PaystackTransportError,
    verify_webhook_request,
)
from .pricing import (
    PricingConfigurationError,
    current_order_prices,
    create_price_revision,
    lock_order_pricing_configuration,
    revision_matches_current,
    sign_repricing_quote,
    verify_repricing_quote,
)


UNRESOLVED_ATTEMPT_STATUSES = (
    PaymentAttempt.Status.INITIALIZING,
    PaymentAttempt.Status.PENDING,
    PaymentAttempt.Status.INITIALIZATION_UNKNOWN,
    PaymentAttempt.Status.VERIFICATION_PENDING,
    PaymentAttempt.Status.AMOUNT_MISMATCH,
    PaymentAttempt.Status.RECONCILIATION_REQUIRED,
)


class PaymentProviderUnavailable(APIException):
    status_code = status.HTTP_502_BAD_GATEWAY
    default_detail = "Payment provider could not complete the request."
    default_code = "payment_provider_unavailable"

    def __init__(self, reference=None):
        detail = {"detail": self.default_detail}
        if reference:
            detail["payment_reference"] = reference
        super().__init__(detail)


def _order_for_access(request, public_id):
    order = (
        RegistrationOrder.objects.select_related("edition", "primary_registrant")
        .filter(public_id=public_id)
        .first()
    )
    if not order:
        raise NotFound("Order not found.")
    return require_order_access(request, order)


def _attempt_response(attempt, order, *, replayed=False):
    from .payment_followups import status as followup_status
    from .order_lifecycle import metadata
    response = Response(
        {
            "order_id": str(order.public_id),
            "payment_reference": attempt.reference,
            "attempt_status": attempt.status,
            "payment_status": order.payment_status,
            "lifecycle": metadata(order),
            "reconciliation_reason": attempt.failure_code if attempt.status in ('reconcile', 'amount_mismatch') else '',
            "processing": followup_status(order),
            "amount_kobo": attempt.amount_kobo,
            "currency": attempt.currency,
            "authorization_url": attempt.authorization_url or None,
            "idempotent_replay": replayed,
        },
        status=status.HTTP_200_OK,
    )
    response["Cache-Control"] = "no-store"
    response["Pragma"] = "no-cache"
    return response


def _safe_provider_status(value):
    if not isinstance(value, str):
        return ""
    if len(value) > 32 or any(not (c.isalnum() or c in "_-") for c in value):
        return "invalid"
    return value


def _provider_paid_at(value):
    if not isinstance(value, str) or not value or len(value) > 64:
        return None
    try:
        parsed = datetime.fromisoformat(
            value.strip().replace("Z", "+00:00")
        )
    except ValueError:
        return None
    if parsed.tzinfo is None or parsed.utcoffset() is None:
        return None
    return parsed


def _revision_is_valid_at_payment(revision, paid_at):
    if revision is None:
        return False
    lines = list(revision.items.all())
    if not lines:
        return False
    cutoff = revision.early_bird_cutoff_at
    for line in lines:
        if line.price_type == "early_bird":
            if cutoff is None or paid_at >= cutoff:
                return False
        elif line.early_bird_fee_snapshot_ngn is not None:
            if cutoff is None or paid_at < cutoff:
                return False
    return True


def _mark_initialization_failure(attempt_id, failure_code, state):
    with transaction.atomic():
        _, attempt = _lock_order_attempt(attempt_id)
        if attempt.status != PaymentAttempt.Status.INITIALIZING:
            return attempt
        attempt.status = state
        attempt.failure_code = failure_code
        attempt.save(update_fields=("status", "failure_code", "updated_at"))
        return attempt


def _lock_order_attempt(attempt_id):
    """All payment mutations lock the order before any of its attempts."""
    order_id = PaymentAttempt.objects.values_list("order_id", flat=True).get(pk=attempt_id)
    order = RegistrationOrder.objects.select_for_update().get(pk=order_id)
    if order.registration_basis != 'paid':
        raise ValidationError('Payment operations require an ordinary paid registration.')
    attempt = PaymentAttempt.objects.select_for_update().get(pk=attempt_id)
    if attempt.order_id != order.pk:
        raise PaymentAttempt.DoesNotExist
    return order, attempt


def _record_fee_evidence(attempt, provider_data):
    from .models import DICAdminAuditEvent
    amount = provider_data.get('amount')
    requested = provider_data.get('requested_amount')
    if (type(amount) is int and type(requested) is int
            and amount > requested == attempt.amount_kobo
            and amount == attempt.provider_reported_amount_kobo
            and provider_data.get('status') == 'success'
            and provider_data.get('reference') == attempt.reference
            and provider_data.get('currency') == attempt.currency == 'NGN'
            and provider_data.get('domain') == attempt.provider_mode == settings.PAYSTACK_MODE
            and type(provider_data.get('id')) is int
            and str(provider_data['id']) == attempt.provider_transaction_id
            and _provider_paid_at(provider_data.get('paid_at')) == attempt.provider_paid_at):
        details = {'requested_amount': requested, 'charged_amount': amount,
                   'transaction_id': attempt.provider_transaction_id}
        if not DICAdminAuditEvent.objects.filter(action='paystack_fee_amount_verified',
                target_type='PaymentAttempt', target_id=str(attempt.pk), details=details).exists():
            DICAdminAuditEvent.objects.create(action='paystack_fee_amount_verified',
                target_type='PaymentAttempt', target_id=str(attempt.pk), details=details)


def _apply_verified_transaction(attempt_id, provider_data):
    with transaction.atomic():
        order, attempt = _lock_order_attempt(attempt_id)

        if attempt.status == PaymentAttempt.Status.SUCCESSFUL:
            # Reverify historical fee-inclusive settlements without altering the
            # settled amount or reopening checkout.
            _record_fee_evidence(attempt, provider_data)
            from .settlement_evidence import order_has_verified_settlement
            from .registration_cleanup import is_deleted
            if not is_deleted(order) and order_has_verified_settlement(order):
                from .payment_followups import enqueue_housing
                from .fulfillment import schedule_recovery
                enqueue_housing(order)
                schedule_recovery(order, attempt)
                from .academic_automation import assign_order
                transaction.on_commit(lambda: assign_order(order), robust=True)
            return attempt, order
        if attempt.status == PaymentAttempt.Status.DUPLICATE_SUCCESS:
            return attempt, order

        from .registration_cleanup import is_deleted
        deleted = is_deleted(order)
        provider_status = _safe_provider_status(provider_data.get("status"))
        # Remember the previous observation before recording this response.
        previous_provider_status = attempt.provider_status
        previous_reported_amount = attempt.provider_reported_amount_kobo
        previous_paid_at = attempt.provider_paid_at
        attempt.provider_status = provider_status
        attempt.verified_at = timezone.now()
        provider_paid_at = _provider_paid_at(provider_data.get("paid_at"))
        attempt.provider_paid_at = provider_paid_at
        reference_matches = provider_data.get("reference") == attempt.reference
        amount = provider_data.get("amount")
        requested_amount = provider_data.get("requested_amount")
        # Paystack can add customer-borne fees to the requested checkout amount.
        # Never accept a partial debit or an unexplained amount mismatch.
        # An ongoing payment can already include customer-borne charges.
        # Missing requested_amount is inconclusive until success, never proof
        # of settlement. Explicitly conflicting requested amounts stay blocked.
        ongoing_fee_observation = (
            provider_status in ("ongoing", "pending", "processing")
            and provider_paid_at is None
            and type(amount) is int
            and attempt.amount_kobo < amount <= 9_223_372_036_854_775_807
            and (requested_amount is None or (
                type(requested_amount) is int and requested_amount == attempt.amount_kobo
            ))
        )
        # A provider-confirmed abandoned checkout is not a settlement. Accept
        # its fee-inclusive observation only with matching identity and no paid
        # timestamp. Successful settlement still requires strict fee evidence.
        abandoned_observation = (
            provider_status == "abandoned"
            and provider_data.get("paid_at") in (None, "")
            and type(amount) is int
            and attempt.amount_kobo <= amount <= 9_223_372_036_854_775_807
            and (requested_amount is None or (
                type(requested_amount) is int and requested_amount == attempt.amount_kobo
            ))
        )
        amount_matches = (
            type(amount) is int
            and (
                amount == attempt.amount_kobo
                or ongoing_fee_observation
                or abandoned_observation
                or (
                    provider_status == "success"
                    and attempt.amount_kobo < amount <= 9_223_372_036_854_775_807
                    and type(requested_amount) is int
                    and requested_amount == attempt.amount_kobo
                )
            )
        )
        attempt.provider_reported_amount_kobo = (
            amount
            if (
                isinstance(amount, int)
                and not isinstance(amount, bool)
                and 0 <= amount <= 9_223_372_036_854_775_807
            )
            else None
        )
        currency_matches = provider_data.get("currency") == attempt.currency == "NGN"
        environment_matches = (
            attempt.provider_mode in ('test', 'live')
            and attempt.provider_mode == settings.PAYSTACK_MODE == provider_data.get('domain')
        )
        provider_currency = provider_data.get("currency")
        attempt.provider_reported_currency = (
            provider_currency[:16] if isinstance(provider_currency, str) else ""
        )
        transaction_id = provider_data.get("id")
        transaction_id_value = (
            str(transaction_id)
            if (isinstance(transaction_id, int) and not isinstance(transaction_id, bool)
                and 0 < transaction_id < 10 ** 64)
            else None
        )
        identity_matches = (
            transaction_id_value is not None
            and attempt.provider_transaction_id in (None, "", transaction_id_value)
        )
        reused_transaction_id = (
            transaction_id_value is not None
            and PaymentAttempt.objects.filter(
                provider_transaction_id=transaction_id_value
            )
            .exclude(pk=attempt.pk)
            .exists()
        )

        if (reference_matches and amount_matches and currency_matches
                and environment_matches and identity_matches and not reused_transaction_id):
            # Claim identity before changing order state. The unique constraint,
            # not an exists() check, arbitrates concurrent claims across orders.
            try:
                with transaction.atomic():
                    PaymentAttempt.objects.filter(pk=attempt.pk).update(
                        provider_transaction_id=transaction_id_value
                    )
            except IntegrityError:
                if not PaymentAttempt.objects.filter(
                    provider_transaction_id=transaction_id_value
                ).exclude(pk=attempt.pk).exists():
                    raise
                reused_transaction_id = True

        if (
            not reference_matches
            or not amount_matches
            or not currency_matches
            or not environment_matches
            or not identity_matches
            or reused_transaction_id
        ):
            attempt.status = PaymentAttempt.Status.AMOUNT_MISMATCH
            if reused_transaction_id:
                attempt.failure_code = "provider_transaction_reused"
            elif not environment_matches:
                attempt.failure_code = "provider_environment_mismatch"
            elif not identity_matches:
                attempt.failure_code = "provider_transaction_invalid"
            else:
                attempt.failure_code = "provider_data_mismatch"
        else:
            attempt.provider_transaction_id = transaction_id_value
            if provider_data.get("status") != "success":
                # Recover only the specific premature ongoing-overcharge state.
                # Keep the same attempt unresolved (no checkout replay or new
                # charge); never reopen a final or independently held attempt.
                recoverable_ongoing_mismatch = (
                    attempt.status == PaymentAttempt.Status.AMOUNT_MISMATCH
                    and attempt.failure_code == "provider_data_mismatch"
                    and previous_provider_status in ("ongoing", "pending", "processing")
                    and previous_reported_amount == amount
                    and previous_paid_at is None
                )
                recoverable_abandoned_mismatch = (
                    attempt.status == PaymentAttempt.Status.AMOUNT_MISMATCH
                    and attempt.failure_code == "provider_data_mismatch"
                    and previous_provider_status in ("ongoing", "pending", "processing", "abandoned")
                    and previous_reported_amount == amount
                    and previous_paid_at is None
                )
                if (abandoned_observation and not deleted
                        and order.status == RegistrationOrder.Status.SUBMITTED
                        and order.payment_status in (
                            RegistrationOrder.PaymentStatus.PENDING,
                            RegistrationOrder.PaymentStatus.FAILED,
                        )
                        and (recoverable_abandoned_mismatch or attempt.status in (
                            PaymentAttempt.Status.INITIALIZING,
                            PaymentAttempt.Status.PENDING,
                            PaymentAttempt.Status.INITIALIZATION_UNKNOWN,
                            PaymentAttempt.Status.VERIFICATION_PENDING,
                            PaymentAttempt.Status.FAILED,
                        ))):
                    # Reuse the established failed-attempt retry path; preserve
                    # the provider's actual abandoned status and transaction ID.
                    attempt.status = PaymentAttempt.Status.FAILED
                    attempt.failure_code = ""
                    order.payment_status = RegistrationOrder.PaymentStatus.FAILED
                    order.save(update_fields=("payment_status",))
                elif (ongoing_fee_observation and not deleted
                        and order.status != RegistrationOrder.Status.CANCELLED
                        and order.payment_status == RegistrationOrder.PaymentStatus.PENDING
                        and (recoverable_ongoing_mismatch or attempt.status in (
                            PaymentAttempt.Status.INITIALIZING,
                            PaymentAttempt.Status.PENDING,
                            PaymentAttempt.Status.INITIALIZATION_UNKNOWN,
                            PaymentAttempt.Status.VERIFICATION_PENDING,
                        ))):
                    attempt.status = PaymentAttempt.Status.VERIFICATION_PENDING
                    attempt.failure_code = ""
                elif attempt.status in (
                    PaymentAttempt.Status.SUPERSEDED,
                    PaymentAttempt.Status.AMOUNT_MISMATCH,
                    PaymentAttempt.Status.RECONCILIATION_REQUIRED,
                    PaymentAttempt.Status.FAILED,
                ):
                    pass  # Stale non-success evidence cannot reopen review/closed states.
                elif provider_data.get("status") == "failed":
                    attempt.failure_code = ""
                    attempt.status = PaymentAttempt.Status.FAILED
                    if order.payment_status != RegistrationOrder.PaymentStatus.PAID:
                        order.payment_status = RegistrationOrder.PaymentStatus.FAILED
                        order.save(update_fields=("payment_status",))
                else:
                    attempt.failure_code = ""
                    attempt.status = PaymentAttempt.Status.PENDING
                    if order.payment_status != RegistrationOrder.PaymentStatus.PAID:
                        order.payment_status = RegistrationOrder.PaymentStatus.PENDING
                        order.save(update_fields=("payment_status",))
            elif deleted:
                attempt.status = PaymentAttempt.Status.RECONCILIATION_REQUIRED
                attempt.failure_code = 'deleted_registration_payment'
            elif (
                order.status == RegistrationOrder.Status.CANCELLED
                or order.payment_status == RegistrationOrder.PaymentStatus.REFUNDED
            ):
                attempt.status = PaymentAttempt.Status.AMOUNT_MISMATCH
                attempt.failure_code = "order_not_payable"
            elif order.payment_status == RegistrationOrder.PaymentStatus.PAID:
                attempt.status = PaymentAttempt.Status.DUPLICATE_SUCCESS
                attempt.failure_code = "duplicate_successful_charge"
            else:
                paid_at = provider_paid_at
                revision = attempt.price_revision
                valid_at_payment = (
                    paid_at is not None
                    and _revision_is_valid_at_payment(revision, paid_at)
                )
                early_cutoff_payment = (
                    paid_at is not None
                    and revision is not None
                    and any(
                        line.price_type == "early_bird"
                        for line in revision.items.all()
                    )
                    and revision.early_bird_cutoff_at is not None
                    and paid_at < revision.early_bird_cutoff_at
                )
                superseded = attempt.status == PaymentAttempt.Status.SUPERSEDED
                from .order_lifecycle import activation, deadline
                expiry_enabled = activation()
                if paid_at is None or (expiry_enabled and (paid_at < order.created_at or paid_at > timezone.now())):
                    attempt.status = PaymentAttempt.Status.RECONCILIATION_REQUIRED
                    attempt.failure_code = "provider_paid_at_missing_or_invalid"
                elif expiry_enabled and paid_at >= deadline(order):
                    attempt.status = PaymentAttempt.Status.RECONCILIATION_REQUIRED
                    attempt.failure_code = 'order_expired'
                elif not valid_at_payment or (superseded and not early_cutoff_payment):
                    attempt.status = PaymentAttempt.Status.RECONCILIATION_REQUIRED
                    attempt.failure_code = (
                        "superseded_quote_paid"
                        if superseded
                        else "payment_outside_accepted_price_window"
                    )
                else:
                    if superseded:
                        order.current_price_revision = revision
                        order.save(update_fields=("current_price_revision",))
                    attempt.status = PaymentAttempt.Status.SUCCESSFUL
                    attempt.failure_code = ""
                    order.payment_status = RegistrationOrder.PaymentStatus.PAID
                    order.status = RegistrationOrder.Status.CONFIRMED
                    order.save(update_fields=("payment_status", "status"))
                    PaymentAttempt.objects.select_for_update().filter(
                        order=order,
                        status__in=(
                            PaymentAttempt.Status.INITIALIZING,
                            PaymentAttempt.Status.PENDING,
                            PaymentAttempt.Status.INITIALIZATION_UNKNOWN,
                            PaymentAttempt.Status.VERIFICATION_PENDING,
                        ),
                    ).exclude(pk=attempt.pk).update(
                        status=PaymentAttempt.Status.SUPERSEDED,
                        failure_code="order_paid_by_another_attempt",
                        updated_at=timezone.now(),
                    )

        if attempt.status in UNRESOLVED_ATTEMPT_STATUSES:
            # Late evidence on a superseded quote may need review while a newer
            # checkout is pending. Freeze that checkout rather than violate the
            # one-unresolved-attempt constraint or silently discard the evidence.
            PaymentAttempt.objects.filter(
                order=order, status__in=UNRESOLVED_ATTEMPT_STATUSES
            ).exclude(pk=attempt.pk).update(
                status=PaymentAttempt.Status.SUPERSEDED,
                failure_code="another_attempt_requires_review",
                updated_at=timezone.now(),
            )
        if deleted:
            from .models import DICAdminAuditEvent
            DICAdminAuditEvent.objects.create(action='deleted_registration_payment_observed',
                target_type='RegistrationOrder', target_id=str(order.pk),
                details={'reference': str(order.public_id), 'transaction_reference': attempt.reference,
                    'provider_status': attempt.provider_status, 'verification_failure': attempt.failure_code,
                    'outcome': 'reconciliation_required'})
            attempt.status = PaymentAttempt.Status.RECONCILIATION_REQUIRED
            attempt.failure_code = 'deleted_registration_payment'
        attempt.save(
            update_fields=(
                "provider_status",
                "verified_at",
                "status",
                "failure_code",
                "provider_transaction_id",
                "provider_reported_amount_kobo",
                "provider_reported_currency",
                "provider_paid_at",
                "updated_at",
            )
        )
        if attempt.status == PaymentAttempt.Status.SUCCESSFUL:
            _record_fee_evidence(attempt, provider_data)
            # Persist the existing queue job with settlement. Allocation happens
            # later, outside payment locks; duplicate notifications cannot reset it.
            from .payment_followups import enqueue_housing
            # Housing is a best-effort follow-up. Savepoint isolation means
            # failed housing queue writes never reverse an already verified
            # Paystack settlement. Portal/Operations can recover missing jobs.
            try:
                with transaction.atomic():
                    enqueue_housing(order)
            except Exception:
                import logging
                logging.getLogger(__name__).warning(
                    'Housing enqueue failed; payment evidence is unaffected.')
            from .fulfillment import schedule_recovery
            schedule_recovery(order, attempt)
            from .academic_automation import assign_order
            transaction.on_commit(lambda: assign_order(order), robust=True)
        return attempt, order


def _verify_attempt(attempt, client):
    if attempt.provider_mode != settings.PAYSTACK_MODE:
        raise ValidationError('Payment environment mismatch. Authorized reconciliation is required.')
    try:
        provider_data = client.verify_transaction(attempt.reference)
    except (PaystackTransportError, PaystackAPIError) as exc:
        with transaction.atomic():
            _, locked = _lock_order_attempt(attempt.pk)
            if locked.status in (
                PaymentAttempt.Status.INITIALIZING,
                PaymentAttempt.Status.PENDING,
                PaymentAttempt.Status.INITIALIZATION_UNKNOWN,
                PaymentAttempt.Status.VERIFICATION_PENDING,
            ):
                locked.status = PaymentAttempt.Status.VERIFICATION_PENDING
                locked.failure_code = (
                    "provider_rejected_verification"
                    if isinstance(exc, PaystackAPIError) and exc.definitive
                    else "verification_unavailable"
                )
                locked.save(
                    update_fields=("status", "failure_code", "updated_at")
                )
        raise PaymentProviderUnavailable(attempt.reference) from None
    return _apply_verified_transaction(attempt.pk, provider_data)


class PaymentInitializeView(APIView):
    authentication_classes = []
    permission_classes = [AllowAny]
    throttle_classes = [ScopedRateThrottle]
    throttle_scope = "dic_payment_initiate"

    def handle_exception(self, exc):
        response = super().handle_exception(exc)
        order_id = getattr(self, '_authorized_order_id', None)
        if order_id and isinstance(response.data, dict):
            from django.db import DatabaseError
            try:
                with transaction.atomic():
                    order = RegistrationOrder.objects.select_for_update().get(pk=order_id)
                    if order.payment_status in ('pending', 'failed') and not order.payment_attempts.exists():
                        response.data['payment_not_initiated'] = True
            except (DatabaseError, RegistrationOrder.DoesNotExist):
                pass  # Uncertainty never becomes permission to discard payment state.
        return response

    def post(self, request, public_id):
        order = _order_for_access(request, public_id)
        self._authorized_order_id = order.pk
        with transaction.atomic():
            order = RegistrationOrder.objects.select_for_update().get(pk=order.pk)
            from .order_lifecycle import require_payable
            require_payable(order)
            if order.registration_basis != 'paid':
                raise ValidationError('Complimentary tutor registration requires no payment.')
            if order.status == RegistrationOrder.Status.CANCELLED:
                raise ValidationError("Cancelled orders cannot be paid.")
            if order.payment_status == RegistrationOrder.PaymentStatus.PAID:
                raise ValidationError("This order has already been paid.")
            if order.payment_status == RegistrationOrder.PaymentStatus.REFUNDED:
                raise ValidationError("Refunded orders cannot be paid.")

            lock_order_pricing_configuration(order)
            try:
                prices = current_order_prices(order)
            except PricingConfigurationError as exc:
                raise ValidationError({"pricing": str(exc)}) from exc
            if not revision_matches_current(order.current_price_revision, prices):
                return Response(
                    {
                        "repricing_required": True,
                        "payment_not_initiated": not order.payment_attempts.exists(),
                        "detail": (
                            "The quoted price is no longer current. Review and accept "
                            "the updated amount before starting payment."
                        ),
                        "quote": sign_repricing_quote(order, prices),
                        "total_amount_ngn": str(
                            sum((price["fee_ngn"] for price in prices), Decimal("0.00"))
                        ),
                        "items": [
                            {
                                "category_name": price["category_name"],
                                "fee_ngn": str(price["fee_ngn"]),
                                "price_type": price["price_type"],
                            }
                            for price in prices
                        ],
                    },
                    status=status.HTTP_409_CONFLICT,
                )

            if PaymentAttempt.objects.filter(
                order=order,
                status__in=(
                    PaymentAttempt.Status.AMOUNT_MISMATCH,
                    PaymentAttempt.Status.RECONCILIATION_REQUIRED,
                ),
            ).exists():
                raise ValidationError(
                    "A previous payment attempt requires reconciliation before "
                    "another charge can be initiated."
                )

            unresolved = (
                PaymentAttempt.objects.select_for_update()
                .filter(order=order, status__in=UNRESOLVED_ATTEMPT_STATUSES)
                .first()
            )
            if unresolved:
                if unresolved.provider_mode != settings.PAYSTACK_MODE:
                    raise ValidationError('An existing payment belongs to another environment. Authorized reconciliation is required.')
                if (
                    unresolved.status == PaymentAttempt.Status.PENDING
                    and unresolved.authorization_url
                ):
                    return _attempt_response(unresolved, order, replayed=True)
                raise ValidationError(
                    {
                        "payment_reference": unresolved.reference,
                        "detail": (
                            "An existing payment attempt must be verified before "
                            "another can be started."
                        ),
                    }
                )

            try:
                client = PaystackClient()
            except PaystackConfigurationError:
                return Response(
                    {
                        'payment_not_initiated': not order.payment_attempts.exists(),
                        "detail": (
                            "Paystack credentials are not configured correctly."
                        )
                    },
                    status=status.HTTP_503_SERVICE_UNAVAILABLE,
                )

            total = Decimal(order.total_amount_ngn)
            amount_kobo_decimal = total * 100
            if total <= 0 or amount_kobo_decimal != amount_kobo_decimal.to_integral_value():
                raise ValidationError("The order does not have a payable NGN total.")
            amount_kobo = int(amount_kobo_decimal)
            first_item = (
                order.items.select_related("participant").order_by("id").first()
            )
            email = order.primary_registrant.email or (
                first_item.participant.email if first_item else ""
            )
            if not email:
                raise ValidationError(
                    "A registrant email address is required to initiate payment."
                )
            attempt = PaymentAttempt.objects.create(
                order=order,
                reference=f"DIC{uuid.uuid4().hex}",
                provider_mode=settings.PAYSTACK_MODE,
                amount_kobo=amount_kobo,
                currency="NGN",
                price_revision=order.current_price_revision,
            )

        try:
            provider_data = client.initialize_transaction(
                email=email,
                amount_kobo=attempt.amount_kobo,
                reference=attempt.reference,
                callback_url=settings.PAYSTACK_CALLBACK_URL,
                metadata={
                    "order_id": str(order.public_id),
                    "payment_attempt_id": str(attempt.pk),
                },
            )
            authorization_url = provider_data.get("authorization_url")
            provider_reference = provider_data.get("reference")
            try:
                parsed_url = (
                    urlparse(authorization_url)
                    if isinstance(authorization_url, str)
                    else None
                )
                checkout_port = parsed_url.port if parsed_url else None
            except ValueError:
                parsed_url = None
                checkout_port = None
            is_checkout_url = (
                parsed_url is not None
                and parsed_url.scheme == "https"
                and parsed_url.hostname == "checkout.paystack.com"
                and not parsed_url.username
                and not parsed_url.password
                and checkout_port in (None, 443)
            )
            if not is_checkout_url or provider_reference != attempt.reference:
                _mark_initialization_failure(
                    attempt.pk,
                    "invalid_provider_initialization",
                    PaymentAttempt.Status.INITIALIZATION_UNKNOWN,
                )
                raise PaymentProviderUnavailable(attempt.reference)
        except PaystackTransportError:
            attempt = _mark_initialization_failure(
                attempt.pk,
                "initialization_unavailable",
                PaymentAttempt.Status.INITIALIZATION_UNKNOWN,
            )
            raise PaymentProviderUnavailable(attempt.reference) from None
        except PaystackAPIError as exc:
            state = (
                PaymentAttempt.Status.FAILED
                if exc.definitive
                else PaymentAttempt.Status.INITIALIZATION_UNKNOWN
            )
            attempt = _mark_initialization_failure(
                attempt.pk,
                "provider_rejected_initialization"
                if exc.definitive
                else "initialization_unavailable",
                state,
            )
            raise PaymentProviderUnavailable(attempt.reference) from None

        with transaction.atomic():
            order, attempt = _lock_order_attempt(attempt.pk)
            if attempt.status == PaymentAttempt.Status.INITIALIZING:
                attempt.status = PaymentAttempt.Status.PENDING
                attempt.authorization_url = authorization_url
                attempt.save(
                    update_fields=("status", "authorization_url", "updated_at")
                )
        return _attempt_response(attempt, order)


class OrderRepricingAcceptView(APIView):
    authentication_classes = []
    permission_classes = [AllowAny]
    throttle_classes = [ScopedRateThrottle]
    throttle_scope = "dic_payment_initiate"

    def post(self, request, public_id):
        order = _order_for_access(request, public_id)
        quote = request.data.get("quote")
        if not isinstance(quote, str) or not quote:
            raise ValidationError({"quote": "A current pricing quote is required."})

        with transaction.atomic():
            order = RegistrationOrder.objects.select_for_update().get(pk=order.pk)
            from .order_lifecycle import require_payable
            require_payable(order)
            if (
                order.status == RegistrationOrder.Status.CANCELLED
                or order.payment_status
                in (
                    RegistrationOrder.PaymentStatus.PAID,
                    RegistrationOrder.PaymentStatus.REFUNDED,
                )
            ):
                raise ValidationError("This order cannot be repriced.")
            lock_order_pricing_configuration(order)
            try:
                prices = current_order_prices(order)
            except PricingConfigurationError as exc:
                raise ValidationError({"pricing": str(exc)}) from exc
            if not verify_repricing_quote(quote, order, prices):
                return Response(
                    {
                        "repricing_required": True,
                        "detail": (
                            "The pricing offer changed or expired. Review the current "
                            "amount and confirm it again."
                        ),
                        "quote": sign_repricing_quote(order, prices),
                        "total_amount_ngn": str(
                            sum((price["fee_ngn"] for price in prices), Decimal("0.00"))
                        ),
                        "items": [
                            {
                                "category_name": price["category_name"],
                                "fee_ngn": str(price["fee_ngn"]),
                                "price_type": price["price_type"],
                            }
                            for price in prices
                        ],
                    },
                    status=status.HTTP_409_CONFLICT,
                )

            if revision_matches_current(order.current_price_revision, prices):
                return Response(
                    {
                        "accepted": True,
                        "idempotent_replay": True,
                        "total_amount_ngn": str(order.total_amount_ngn),
                    }
                )

            if PaymentAttempt.objects.filter(
                order=order,
                status__in=(
                    PaymentAttempt.Status.AMOUNT_MISMATCH,
                    PaymentAttempt.Status.RECONCILIATION_REQUIRED,
                ),
            ).exists():
                raise ValidationError(
                    "A previous payment attempt requires reconciliation before "
                    "the order can be repriced."
                )

            PaymentAttempt.objects.select_for_update().filter(
                order=order,
                status__in=(
                    PaymentAttempt.Status.INITIALIZING,
                    PaymentAttempt.Status.PENDING,
                    PaymentAttempt.Status.INITIALIZATION_UNKNOWN,
                    PaymentAttempt.Status.VERIFICATION_PENDING,
                ),
            ).update(
                status=PaymentAttempt.Status.SUPERSEDED,
                failure_code="quote_superseded_by_accepted_repricing",
                updated_at=timezone.now(),
            )
            revision = create_price_revision(
                order,
                prices,
                accepted_at=timezone.now(),
            )
            return Response(
                {
                    "accepted": True,
                    "idempotent_replay": False,
                    "revision": revision.revision_number,
                    "total_amount_ngn": str(revision.total_amount_ngn),
                    "currency": "NGN",
                }
            )


class PaymentVerifyView(APIView):
    authentication_classes = []
    permission_classes = [AllowAny]
    throttle_classes = [ScopedRateThrottle]
    throttle_scope = "dic_payment_verify"

    def post(self, request, public_id, reference):
        order = _order_for_access(request, public_id)
        attempt = PaymentAttempt.objects.filter(
            order=order,
            reference=reference,
        ).first()
        if not attempt:
            raise NotFound("Payment attempt not found.")
        if attempt.status in (
            PaymentAttempt.Status.SUCCESSFUL,
            PaymentAttempt.Status.DUPLICATE_SUCCESS,
        ):
            return _attempt_response(attempt, order, replayed=True)

        try:
            client = PaystackClient()
        except PaystackConfigurationError:
            return Response(
                {"detail": "Paystack credentials are not configured correctly."},
                status=status.HTTP_503_SERVICE_UNAVAILABLE,
            )
        attempt, order = _verify_attempt(attempt, client)
        return _attempt_response(attempt, order)


class PaystackWebhookView(APIView):
    authentication_classes = []
    permission_classes = [AllowAny]
    throttle_classes = [ScopedRateThrottle]
    throttle_scope = "dic_paystack_webhook"

    def post(self, request):
        if len(request.body) > 1_048_576:
            return Response(
                {"detail": "Webhook payload is too large."},
                status=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
            )
        try:
            client = PaystackClient()
        except PaystackConfigurationError:
            return Response(
                {"detail": "Paystack credentials are not configured correctly."},
                status=status.HTTP_503_SERVICE_UNAVAILABLE,
            )
        if not verify_webhook_request(request.body, request.headers, client.secret_key):
            return Response(
                {"detail": "Invalid webhook signature."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        try:
            payload = json.loads(request.body)
        except (json.JSONDecodeError, UnicodeDecodeError):
            return Response(
                {"detail": "Invalid webhook payload."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        if not isinstance(payload, dict) or not isinstance(payload.get("data"), dict):
            return Response(
                {"detail": "Invalid webhook payload."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        event_type = payload.get("event")
        data = payload["data"]
        reference = data.get("reference")
        if not isinstance(event_type, str) or not isinstance(reference, str):
            return Response(
                {"detail": "Invalid webhook payload."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        payload_digest = hashlib.sha256(request.body).hexdigest()
        try:
            event, created = PaystackWebhookEvent.objects.get_or_create(
                payload_digest=payload_digest,
                defaults={
                    "event_type": event_type[:80],
                    "reference": reference[:80],
                },
            )
        except IntegrityError:
            event = PaystackWebhookEvent.objects.get(
                payload_digest=payload_digest
            )
            created = False

        if not created and event.processing_status in (
            PaystackWebhookEvent.ProcessingStatus.PROCESSED,
            PaystackWebhookEvent.ProcessingStatus.IGNORED,
        ):
            return Response({"received": True, "duplicate": True})

        attempt = PaymentAttempt.objects.filter(reference=reference).first()
        event.payment_attempt = attempt
        if event_type != "charge.success" or not attempt:
            event.processing_status = PaystackWebhookEvent.ProcessingStatus.IGNORED
            event.processed_at = timezone.now()
            event.save(update_fields=("payment_attempt", "processing_status", "processed_at"))
            return Response({"received": True})

        try:
            attempt, _ = _verify_attempt(attempt, client)
        except PaymentProviderUnavailable:
            event.processing_status = PaystackWebhookEvent.ProcessingStatus.RETRY
            event.save(update_fields=("payment_attempt", "processing_status"))
            return Response(
                {"detail": "Payment verification is temporarily unavailable."},
                status=status.HTTP_503_SERVICE_UNAVAILABLE,
            )

        # A signed success notification can precede provider verification
        # consistency. Do not acknowledge it as processed while still unpaid.
        if attempt.status not in (
                PaymentAttempt.Status.SUCCESSFUL, PaymentAttempt.Status.DUPLICATE_SUCCESS,
                PaymentAttempt.Status.RECONCILIATION_REQUIRED, PaymentAttempt.Status.AMOUNT_MISMATCH):
            event.payment_attempt = attempt
            event.processing_status = PaystackWebhookEvent.ProcessingStatus.RETRY
            event.save(update_fields=("payment_attempt", "processing_status"))
            return Response({"detail": "Payment verification is not final."},
                            status=status.HTTP_503_SERVICE_UNAVAILABLE)
        event.payment_attempt = attempt
        event.processing_status = PaystackWebhookEvent.ProcessingStatus.PROCESSED
        event.processed_at = timezone.now()
        event.save(
            update_fields=("payment_attempt", "processing_status", "processed_at")
        )
        return Response({"received": True})
