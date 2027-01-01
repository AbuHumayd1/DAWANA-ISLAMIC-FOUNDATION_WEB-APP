"""Credentials authenticate Django users; explicit bindings authorize bookings."""
import re
from django.db.models import Q, Value
from django.db.models.functions import Replace, Lower
import unicodedata
import secrets
from datetime import timedelta
from types import SimpleNamespace
from django.conf import settings
from django.contrib.auth import get_user_model
from django.db import transaction, IntegrityError, connection
from django.utils import timezone
from django.views.decorators.debug import sensitive_variables
from rest_framework.exceptions import APIException, AuthenticationFailed, PermissionDenied, ValidationError
from .models import (PortalAccount, PortalAccountBooking, PortalAccountSession, PortalGoogleLink, PortalOAuthAttempt,
    ParticipantPortalGrant, ParticipantPortalScope, CampEnrollment, DICAdminAuditEvent, PortalCredentialTransition)
from .security import digest_value
from .portal_phase3 import session_seconds

INVALID = 'Use your existing account username and password. If you cannot sign in, recover your booking or contact DIC support to verify account access.'
RESERVED_USERNAMES = {'admin', 'administrator', 'staff', 'supervisor', 'superuser', 'root',
    'support', 'system', 'dic', 'dif', 'dawana', 'api', 'tutor', 'operations'}


APOSTROPHES = str.maketrans({'’': "'", '‘': "'"})
USERNAME_TAKEN = 'This username is already registered. Sign in using its password or choose a different username for a new account.'


def username_alias(value):
    # Do not collapse internal spaces or remove punctuation: legacy identities
    # can contain both. Only the two iOS smart quote variants are equivalent.
    return value.strip().lower().translate(APOSTROPHES)


def normalize_username(value):
    if not isinstance(value, str):
        raise ValidationError('Choose a valid username.')
    # Reject control characters even at the edges, but accept ordinary padding.
    if any(unicodedata.category(char).startswith('C') for char in value):
        raise ValidationError('Username cannot contain control or invisible characters.')
    value = username_alias(value)
    if not 1 <= len(value) <= 40:
        raise ValidationError('Username must contain 1–40 characters.')
    def letter_or_number(char):
        return char.isalpha() or char.isdecimal()
    if (not letter_or_number(value[0])
            or any(not (letter_or_number(char) or char in "_. -'" or unicodedata.category(char).startswith('M')) for char in value)
            or '  ' in value):
        raise ValidationError('Start with a letter or number; use letters, numbers, single spaces, apostrophes, dots, hyphens or underscores.')
    if (value in RESERVED_USERNAMES or value.startswith('dic_')
            or re.match(r"^(admin(?:istrator)?|staff|dawana|operations)[ ._'-]", value)):
        raise ValidationError('This username is reserved for official use.')
    return value


def equivalent_usernames(queryset, field, value):
    """Find exact or smart-quote equivalents without rewriting stored identities."""
    return queryset.annotate(_username_alias=Replace(Replace(Lower(field),
        Value('’'), Value("'")), Value('‘'), Value("'"))).filter(_username_alias=username_alias(value))


def username_taken(username, exclude_user=None):
    users = get_user_model().objects.all()
    portals = PortalAccount.objects.all()
    if exclude_user is not None:
        users = users.exclude(pk=exclude_user)
        portals = portals.exclude(user_id=exclude_user)
    return (equivalent_usernames(users, 'username', username).exists()
        or equivalent_usernames(portals, 'username_key', username).exists())


def login_account(identifier):
    query = PortalAccount.objects.select_related('user')
    if '@' in identifier:
        return query.filter(login_email=identifier.strip().lower()).first()
    # Prefer the spelling actually stored. In the unlikely event that a legacy
    # pair differs only in apostrophe style, each exact spelling still works;
    # an ambiguous third spelling never selects either account arbitrarily.
    exact = query.filter(username_key__iexact=identifier.strip()).first()
    if exact:
        return exact
    matches = list(equivalent_usernames(query, 'username_key', identifier)[:2])
    return matches[0] if len(matches) == 1 else None


ACCOUNT_TOKEN_PREFIX = 'pa1.'  # Dot cannot occur in existing token_urlsafe OTP credentials.


def enabled():
    return bool(getattr(settings, 'DIC_PORTAL_ACCOUNTS_ENABLED', False))


def require_accounts():
    if not enabled() or not {PortalAccount._meta.db_table, PortalAccountBooking._meta.db_table,
            PortalAccountSession._meta.db_table, PortalGoogleLink._meta.db_table, PortalOAuthAttempt._meta.db_table,
            PortalCredentialTransition._meta.db_table}.issubset(connection.introspection.table_names()):
        error = APIException('Account sign-in awaits approved setup. Contact authorized DIC staff.')
        error.status_code = 503
        raise error


def usable(account):
    return bool(account and account.user.is_active and not account.user.is_staff and not account.user.is_superuser)


def audit(account, action, **details):
    DICAdminAuditEvent.objects.create(actor=account.user, action='portal_account_' + action,
        target_type='PortalAccount', target_id=str(account.pk), details=details)


class PasswordSignInRateLimited(APIException):
    status_code = 429
    default_detail = 'Too many sign-in attempts. Ask a camp official to verify your details or try again later.'
    default_code = 'portal_sign_in_rate_limited'


def rate_limit(request, identifier, operation):
    from .recovery_views import RecoveryRateLimited, _consume_rate_limit, _rate_key
    # Durable limits commit before authentication errors; never store raw identifiers.
    # A verified credential recovery may start a fresh
    # account-specific budget, but it must never reset the shared network limit.
    now = timezone.now()
    key = _rate_key('portal-'+operation, username_alias(str(identifier)).casefold())
    try:
        with transaction.atomic():
            try:
                _consume_rate_limit(key, 10, now)
            except RecoveryRateLimited:
                if operation != 'password':
                    raise
                account = login_account(str(identifier))
                if not usable(account):
                    raise
                # Lazy renewal also repairs legacy buckets that were exhausted
                # before an already-completed, authorised password recovery.
                # Only a server-created event for this immutable account counts.
                verified_at = DICAdminAuditEvent.objects.filter(
                    target_type='PortalAccount', target_id=str(account.pk),
                    action__in=('camper_assisted_password_reset', 'portal_account_password_reset', 'portal_account_password_changed'),
                ).order_by('-created_at').values_list('created_at', flat=True).first()
                if verified_at is None:
                    raise
                _consume_rate_limit(key, 10, now, reset_after=verified_at)
            _consume_rate_limit(_rate_key('portal-'+operation+'-ip', request.META.get('REMOTE_ADDR', 'unknown')), 50, now)
    except RecoveryRateLimited:
        if operation == 'password':
            raise PasswordSignInRateLimited()
        raise


def booking_eligible(order):
    from .participant_services import eligibility
    if order.status != 'confirmed':
        return False
    items = list(order.items.all())
    if not items:
        return False
    for item in items:
        enrollment = CampEnrollment.objects.filter(participant_id=item.participant_id,
            edition_id=order.edition_id, source_item_id=item.pk).first()
        candidate = enrollment or SimpleNamespace(source_item_id=item.pk, participant_id=item.participant_id,
            edition_id=order.edition_id, restriction_reason='', source_review_fingerprint='')
        if not eligibility(candidate)['eligible']:
            return False
    return True


def fresh_otp(request):
    from .participant_api import authorized_grant, scoped_orders
    # Proof is reusable briefly, not consumed. Avoid grant/account lock inversion.
    grant = authorized_grant(request)
    if (grant.created_at < timezone.now()-timedelta(minutes=10)
            or PortalAccountSession.objects.filter(grant=grant).exists()):
        raise PermissionDenied('Verify your booking contact again before changing sign-in methods.')
    orders = scoped_orders(grant)
    if not orders or not all(booking_eligible(order) for order in orders):
        raise PermissionDenied('Verified paid or authorized tutor registration is required.')
    return grant, orders


def proof_channels(channel):
    # A fresh email OTP may recover a username account bound to that same
    # contact snapshot. The account's channel remains unverified username.
    return ('email', 'username') if channel == 'email' else (channel,)


def owned_account(grant, orders, allow_pending=False):
    ids = PortalAccountBooking.objects.filter(order__in=orders, revoked_at__isnull=True).values('account_id')
    # Verified recovery remains limited to explicitly scoped booking bindings.
    candidates = PortalAccount.objects.select_for_update().select_related('user').filter(pk__in=ids).filter(
        Q(contact_channel__in=proof_channels(grant.channel), contact_digest=grant.contact_digest)
        | Q(contact_channel='identity'))
    candidates = list(candidates[:2])
    if len(candidates) != 1:
        raise PermissionDenied(INVALID)
    account = candidates[0]
    pending = False
    if allow_pending and account and grant.channel == 'email' and not account.user.is_active:
        from .registration_accounts import pending_registration
        pending = pending_registration(account)
    if not usable(account) and not pending:
        raise PermissionDenied(INVALID)
    return account


def password_policy(password, user):
    # Owner-approved participant policy. Staff validators remain unchanged.
    if not isinstance(password, str) or not password or len(password) > 128:
        raise ValidationError('Enter a nonempty password of at most 128 characters.')


@sensitive_variables()
@transaction.atomic
def activate(request, username, password, email=''):
    require_accounts()
    grant, orders = fresh_otp(request)
    username = normalize_username(username)
    from .recovery import normalize_email
    from .recovery_views import _contact_digest
    email = normalize_email(email)
    if not email or grant.channel != 'email':
        raise PermissionDenied('Verify your booking email before creating an account.')
    if email and (grant.channel != 'email' or not secrets.compare_digest(grant.contact_digest, _contact_digest('email', email))):
        raise PermissionDenied('Verify this email through your booking before using it for sign-in.')
    if username_taken(username):
        raise ValidationError({'username': USERNAME_TAKEN})
    user = get_user_model()(username=username, email=email, is_staff=False, is_superuser=False, is_active=True)
    if password:
        password_policy(password, user)
        user.set_password(password)
    else:
        raise ValidationError('Set a password to create your portal account.')
    try:
        with transaction.atomic():
            user.save()
            account = PortalAccount.objects.create(user=user, username_key=username, login_email=email or None,
                contact_channel=grant.channel, contact_digest=grant.contact_digest)
            for order in orders:
                PortalAccountBooking.objects.create(account=account, order=order)
    except IntegrityError:
        raise ValidationError('Account setup could not be completed. Use verified recovery or a different username.')
    audit(account, 'activated', orders=[str(order.public_id) for order in orders])
    return account


@sensitive_variables()
def password_account(identifier, password):
    account = login_account(identifier)
    if not account:
        get_user_model()().set_password(password)  # Same password-hash cost; no account enumeration shortcut.
        raise AuthenticationFailed(INVALID)
    checked = account.user.check_password(password)
    if checked and not account.user.is_active:
        from .registration_accounts import pending_registration
        if pending_registration(account):
            raise AuthenticationFailed('This account still needs verification. Recover your existing booking or contact DIC support to complete verification; do not create another booking or pay again.')
    if not checked or not usable(account): raise AuthenticationFailed(INVALID)
    return account


def linked_orders(account):
    bindings = PortalAccountBooking.objects.filter(account=account, revoked_at__isnull=True,
        order__access_token_revoked_at__isnull=True).select_related('order__primary_registrant')
    # Credentials and explicit bindings establish ownership; receipt addresses do not.
    return [binding.order for binding in bindings if booking_eligible(binding.order)]


@transaction.atomic
def issue_session(account, request, method, remember=False):
    from .participant_api import COOKIE
    authenticated_version = account.credential_version
    account = PortalAccount.objects.select_for_update().select_related('user').get(pk=account.pk)
    if not usable(account) or account.credential_version != authenticated_version:
        raise AuthenticationFailed(INVALID)
    orders = linked_orders(account)
    if not orders: raise AuthenticationFailed(INVALID)
    if method == 'google' and not PortalGoogleLink.objects.filter(account=account, revoked_at__isnull=True).exists():
        raise AuthenticationFailed(INVALID)
    token, now = ACCOUNT_TOKEN_PREFIX + secrets.token_urlsafe(32), timezone.now()
    duration = session_seconds(remember)
    ParticipantPortalGrant.objects.filter(credential_digest=digest_value(request.COOKIES.get(COOKIE, '')),
        revoked_at__isnull=True).update(revoked_at=now)
    grant = ParticipantPortalGrant.objects.create(credential_digest=digest_value(token), channel=account.contact_channel,
        contact_digest=account.contact_digest, expires_at=now+timedelta(seconds=duration))
    ParticipantPortalScope.objects.bulk_create([ParticipantPortalScope(grant=grant, order=order) for order in orders])
    PortalAccountSession.objects.create(account=account, grant=grant, credential_version=account.credential_version, method=method)
    audit(account, 'signed_in', method=method, grant=str(grant.pk))
    return grant, token, duration


def account_session(grant):
    if not enabled(): return None
    mapping = PortalAccountSession.objects.select_related('account__user').filter(grant=grant).first()
    if mapping and (not usable(mapping.account) or mapping.credential_version != mapping.account.credential_version
            or (mapping.method == 'google' and not PortalGoogleLink.objects.filter(account=mapping.account, revoked_at__isnull=True).exists())):
        raise AuthenticationFailed('Your participant session has expired. Please verify again.')
    return mapping


@sensitive_variables()
@transaction.atomic
def change_password(request, account_id, current_password, new_password):
    """Rotate an authenticated account's own password and session, never its scope."""
    from .participant_api import authorized_grant
    # Follow the same account-first lock order as issue_session/reset_password.
    account = PortalAccount.objects.select_for_update().select_related('user').get(pk=account_id)
    grant = authorized_grant(request)
    mapping = account_session(grant)
    if not mapping or mapping.account_id != account.pk or not usable(account):
        raise PermissionDenied('Sign in with your camper account to change your password.')
    if not account.user.check_password(current_password):
        raise ValidationError({'current_password': 'Current password is incorrect.'})
    password_policy(new_password, account.user)
    orders = grant.authorized_orders
    now = timezone.now()
    remaining = int((grant.expires_at - now).total_seconds())
    if remaining <= 0:
        raise AuthenticationFailed('Your participant session has expired. Please verify again.')
    account.user.set_password(new_password)
    account.user.save(update_fields=['password'])
    account.credential_version += 1
    account.save(update_fields=['credential_version'])
    ParticipantPortalGrant.objects.filter(
        portalaccountsession__account=account, revoked_at__isnull=True,
    ).update(revoked_at=now)
    token = ACCOUNT_TOKEN_PREFIX + secrets.token_urlsafe(32)
    replacement = ParticipantPortalGrant.objects.create(
        credential_digest=digest_value(token), channel=grant.channel,
        contact_digest=grant.contact_digest, expires_at=grant.expires_at,
    )
    ParticipantPortalScope.objects.bulk_create([
        ParticipantPortalScope(grant=replacement, order=order) for order in orders
    ])
    PortalAccountSession.objects.create(
        account=account, grant=replacement, credential_version=account.credential_version, method='password',
    )
    audit(account, 'password_changed', method='self_service')
    return replacement, token, remaining


@sensitive_variables()
@transaction.atomic
def reset_password(request, password):
    require_accounts()
    grant, orders = fresh_otp(request)
    account = owned_account(grant, orders, allow_pending=True)
    password_policy(password, account.user)
    account.user.set_password(password)
    # Fresh booking email OTP is sufficient one-time email proof for recovery.
    if grant.channel == 'email': account.user.is_active = True
    account.user.save(update_fields=['password', 'is_active'])
    account.credential_version += 1
    account.save(update_fields=['credential_version'])
    ParticipantPortalGrant.objects.filter(portalaccountsession__account=account).update(revoked_at=timezone.now())
    audit(account, 'password_reset')
    return account


@sensitive_variables()
@transaction.atomic
def link_booking(request, identifier, password):
    require_accounts()
    grant, orders = fresh_otp(request)
    account = password_account(identifier, password)
    authenticated_version = account.credential_version
    account = PortalAccount.objects.select_for_update().select_related('user').get(pk=account.pk)
    if not usable(account) or account.credential_version != authenticated_version:
        raise AuthenticationFailed(INVALID)
    if account.contact_channel != 'identity' and (account.contact_channel not in proof_channels(grant.channel) or not secrets.compare_digest(account.contact_digest, grant.contact_digest)):
        raise PermissionDenied(INVALID)
    try:
        with transaction.atomic():
            for order in orders:
                binding, _ = PortalAccountBooking.objects.get_or_create(order=order, defaults={'account': account})
                if binding.account_id != account.pk or binding.revoked_at:
                    raise PermissionDenied(INVALID)
    except IntegrityError:
        raise PermissionDenied(INVALID)
    audit(account, 'booking_linked', orders=[str(order.public_id) for order in orders])
    return account
