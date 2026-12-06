"""Best-effort rechecks; never initialize a charge or grant access."""
import logging
from datetime import timedelta
from django.conf import settings
from django.core.cache import cache
from django.db.models import Q, F
from django.utils import timezone
from rest_framework.exceptions import ValidationError
from .models import PaymentAttempt, PortalAccountBooking
from .payments import PaystackClient, PaystackConfigurationError
from .payment_views import _verify_attempt, PaymentProviderUnavailable

logger = logging.getLogger(__name__)
RECOVERABLE = ('pending', 'init_unknown', 'verify_pending', 'failed', 'amount_mismatch', 'superseded')


def candidates():
    return PaymentAttempt.objects.filter(
        provider_mode=settings.PAYSTACK_MODE, status__in=RECOVERABLE,
        order__registration_basis='paid',
    ).filter(Q(verified_at__isnull=True) | Q(verified_at__lte=timezone.now()-timedelta(minutes=2))
    ).exclude(failure_code='provider_rejected_initialization')


def recover_attempts(query, limit=1, timeout=4, *, require_configuration=False):
    """Bound provider traffic; cache lease also throttles unavailable responses."""
    counts = dict(checked=0, settled=0, unavailable=0)
    try:
        client = PaystackClient()
    except PaystackConfigurationError:
        if require_configuration:
            raise
        return counts
    client.timeout = min(client.timeout, timeout)
    # A leased first item must not prevent the next due item being considered.
    # Cap both the database scan and actual provider calls.
    for attempt in query.order_by(F('verified_at').asc(nulls_first=True), 'pk')[:5 * limit]:
        if counts['checked'] >= limit:
            break
        key = f'dic-payment-recovery:{attempt.pk}'
        if not cache.add(key, 1, timeout=120):
            continue
        counts['checked'] += 1
        try:
            updated, _ = _verify_attempt(attempt, client)
            if updated.status == PaymentAttempt.Status.SUCCESSFUL:
                counts['settled'] += 1
        except (PaymentProviderUnavailable, ValidationError):
            counts['unavailable'] += 1
    return counts


def recover_account(account):
    """Call only after successful credential authentication, outside locks."""
    if getattr(settings, 'DAWANA_WEBSITE_ONLY', False):
        return
    from .registration_scope import active_orders
    orders = active_orders().filter(registration_basis='paid', status='submitted',
        payment_status__in=('pending', 'failed'), access_token_revoked_at__isnull=True)
    bound = PortalAccountBooking.objects.filter(account=account, revoked_at__isnull=True,
        account__credential_version=account.credential_version,
        account__user__is_active=True, account__user__is_staff=False,
        account__user__is_superuser=False, order__in=orders).values('order_id')
    try:
        recover_attempts(candidates().filter(order_id__in=bound), limit=1)
    except Exception:
        # An unavailable provider or recovery fault must not deny an existing paid session.
        logger.warning('Account payment recovery unavailable; existing eligibility checks retained.')
