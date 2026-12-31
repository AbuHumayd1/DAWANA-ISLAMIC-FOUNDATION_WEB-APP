"""Synthetic account recovery through actual Operations and camper API boundaries."""
import copy
import secrets
import uuid
from datetime import timedelta

from django.contrib.auth import get_user_model
from django.contrib.auth.models import Permission
from django.test import override_settings
from django.urls import reverse
from django.utils import timezone
from rest_framework.test import APIClient, APITestCase

from . import tests as fixtures
from . import portal_accounts as accounts
from .camper_recovery_api import PERMISSION
from .models import (CampEnrollment, DICAdminAuditEvent, ParticipantPortalGrant,
    ParticipantPortalScope, PortalAccount, PortalAccountBooking, PortalCredentialTransition,
    RegistrationOrder, RegistrationOrderItem, RegistrationTicketNumber, PaymentAttempt)
from .security import digest_value

PASSWORD = 'River-Cedar!Sparrow-84'


@override_settings(DIC_PORTAL_ACCOUNTS_ENABLED=True, PAYSTACK_MODE='test', PAYSTACK_SECRET_KEY='sk_test_unit_mock')
class CamperAssistedRecoveryTests(APITestCase):
    setUp = fixtures.PaymentApiTests.setUp
    create_pending_attempt = fixtures.PaymentApiTests.create_pending_attempt
    provider_result = fixtures.PaymentApiTests.provider_result

    def account(self):
        return PortalAccountBooking.objects.select_related('account__user').get(order=self.order).account

    def official(self, permission=True, staff=True, operations=True):
        user = get_user_model().objects.create_user(username='official-'+uuid.uuid4().hex,
            password='synthetic-official-only', is_staff=staff)
        names = ([PERMISSION.split('.')[1]] if permission else []) + (['can_view_dic_operations'] if operations else [])
        user.user_permissions.add(*Permission.objects.filter(content_type__app_label='dic', codename__in=names))
        return user

    def signed_in(self, actor=None, csrf=True):
        client = APIClient(enforce_csrf_checks=csrf)
        client.force_login(actor or self.official())
        if csrf:
            self.csrf = client.get(reverse('dic:operations-csrf')).json()['csrfToken']
        return client

    def search(self, client, query='Test Participant'):
        return client.post(reverse('dic:operations-camper-recovery-search'), {'query': query}, format='json',
                           HTTP_X_CSRFTOKEN=getattr(self, 'csrf', ''))

    def recover(self, client, row, action='username', confirmed=True):
        return client.post(reverse('dic:operations-camper-recovery'),
            {'selection': row['selection'], 'action': action, 'identity_confirmed': confirmed},
            format='json', HTTP_X_CSRFTOKEN=getattr(self, 'csrf', ''))

    def settle(self):
        from .payment_views import _apply_verified_transaction
        attempt = self.create_pending_attempt()
        _apply_verified_transaction(attempt.pk, self.provider_result(attempt.reference))

    def camper_login(self, client, password, identifier='synthetic-registrant'):
        csrf = client.get(reverse('dic:participant-csrf')).json()['csrfToken']
        return client.post(reverse('dic:portal-password-login'), {'identifier': identifier, 'password': password},
                           HTTP_X_CSRFTOKEN=csrf, format='json')

    def test_username_lookup_requires_physically_confirmed_owner_and_returns_only_username(self):
        actor = self.official()
        client = self.signed_in(actor)
        profile = client.get(reverse('dic:operations-me')).json()
        self.assertTrue(profile['permissions']['camper_account_recovery'])
        response = self.search(client)
        self.assertEqual(response.status_code, 200, response.data)
        self.assertIn('private', response['Cache-Control']); self.assertIn('no-store', response['Cache-Control'])
        row = response.data['results'][0]
        self.assertNotIn('username', row); self.assertNotIn('password', str(response.data))
        self.assertNotIn('email', row); self.assertNotIn('phone', row)
        self.assertEqual(row['name'], 'Test Participant')
        self.assertEqual(row['registrant'], 'Primary Registrant')
        before = self.account().user.password
        self.assertEqual(self.recover(client, row, confirmed=False).status_code, 400)
        result = self.recover(client, row)
        self.assertEqual(result.status_code, 200, result.data)
        self.assertEqual(result.data, {'username': 'synthetic-registrant'})
        self.assertEqual(self.account().user.password, before)
        event = DICAdminAuditEvent.objects.get(action='camper_assisted_username_retrieved')
        self.assertEqual(event.actor_id, actor.pk)
        self.assertTrue(event.details['identity_confirmed'])

    def test_reset_returns_new_password_once_invalidates_sessions_and_preserves_records(self):
        self.settle()
        actor = self.official(); client = self.signed_in(actor)
        old_browser = APIClient(enforce_csrf_checks=True)
        self.assertEqual(self.camper_login(old_browser, PASSWORD).status_code, 200)
        self.assertEqual(old_browser.get(reverse('dic:participant-me')).status_code, 200)
        grant = ParticipantPortalGrant.objects.create(credential_digest=digest_value(secrets.token_urlsafe(32)),
            contact_digest='synthetic-contact', channel='email', expires_at=timezone.now()+timedelta(minutes=15))
        ParticipantPortalScope.objects.create(grant=grant, order=self.order)
        owner = get_user_model().objects.create_superuser(username='synthetic-owner', password='owner-only')
        from .credential_transition import issue
        issue(owner, self.order.public_id, 'Verified booking owner', 'owner-only')
        order_before = RegistrationOrder.objects.filter(pk=self.order.pk).values().get()
        attempts_before = list(PaymentAttempt.objects.filter(order=self.order).values())
        items_before = list(RegistrationOrderItem.objects.filter(order=self.order).values())
        enrollments_before = list(CampEnrollment.objects.values())
        account_before = self.account()
        users_before = get_user_model().objects.count()
        row = self.search(client).data['results'][0]
        response = self.recover(client, row, 'reset')
        self.assertEqual(response.status_code, 200, response.data)
        self.assertIn('private', response['Cache-Control']); self.assertIn('no-store', response['Cache-Control'])
        self.assertEqual(response.data['username'], account_before.username_key)
        secret = response.data['temporary_password']
        self.assertRegex(secret, r'^[A-HJ-NP-Z2-9]{4}(?:-[A-HJ-NP-Z2-9]{4}){2}$')
        self.assertNotEqual(secret, PASSWORD)
        account = self.account(); self.assertEqual(account.pk, account_before.pk)
        self.assertEqual(account.user_id, account_before.user_id)
        self.assertEqual(account.username_key, account_before.username_key)
        self.assertEqual(account.credential_version, account_before.credential_version+1)
        self.assertTrue(account.user.check_password(secret)); self.assertFalse(account.user.check_password(PASSWORD))
        self.assertNotEqual(account.user.password, secret)
        self.assertEqual(old_browser.get(reverse('dic:participant-me')).status_code, 403)
        grant.refresh_from_db(); self.assertIsNotNone(grant.revoked_at)
        self.assertFalse(PortalCredentialTransition.objects.filter(account=account, consumed_at__isnull=True).exists())
        self.assertEqual(self.camper_login(APIClient(enforce_csrf_checks=True), PASSWORD).status_code, 403)
        new_browser = APIClient(enforce_csrf_checks=True)
        self.assertEqual(self.camper_login(new_browser, secret).status_code, 200)
        self.assertEqual(new_browser.get(reverse('dic:participant-enrollments')).status_code, 200)
        self.assertEqual(self.recover(client, row, 'reset').status_code, 400)  # stale/replayed selection
        updated_row = self.search(client).data['results'][0]
        self.assertEqual(self.recover(client, updated_row).data, {'username': account.username_key})
        event = DICAdminAuditEvent.objects.get(action='camper_assisted_password_reset')
        self.assertEqual(event.actor_id, actor.pk); self.assertNotIn(secret, str(event.details))
        self.assertEqual(RegistrationOrder.objects.filter(pk=self.order.pk).values().get(), order_before)
        self.assertEqual(list(PaymentAttempt.objects.filter(order=self.order).values()), attempts_before)
        self.assertEqual(list(RegistrationOrderItem.objects.filter(order=self.order).values()), items_before)
        self.assertEqual(list(CampEnrollment.objects.values()), enrollments_before)
        self.assertEqual(get_user_model().objects.count(), users_before)

    def test_verified_reset_releases_only_the_account_lockout(self):
        from .recovery_views import _rate_key
        from .models import RegistrationRecoveryRateLimit
        self.settle()
        now = timezone.now()
        identifier = self.account().username_key
        key = _rate_key('portal-password', identifier)
        network = _rate_key('portal-password-ip', '127.0.0.1')
        unrelated = _rate_key('portal-password', 'other-camper')
        for digest, count in ((key, 10), (network, 9), (unrelated, 10)):
            RegistrationRecoveryRateLimit.objects.create(
                key_digest=digest, window_started_at=now-timedelta(minutes=5), request_count=count)
        browser = APIClient(enforce_csrf_checks=True)
        blocked = self.camper_login(browser, PASSWORD)
        self.assertEqual(blocked.status_code, 429, blocked.data)
        self.assertIn('sign-in attempts', blocked.data['detail'])
        official = self.signed_in()
        row = self.search(official).data['results'][0]
        self.assertEqual(self.recover(official, row, 'username').status_code, 200)
        self.assertEqual(self.camper_login(browser, PASSWORD).status_code, 429)
        secret = self.recover(official, row, 'reset').data['temporary_password']
        self.assertEqual(self.camper_login(browser, secret).status_code, 200)
        self.assertEqual(browser.get(reverse('dic:participant-enrollments')).status_code, 200)
        self.assertEqual(RegistrationRecoveryRateLimit.objects.get(key_digest=key).request_count, 1)
        self.assertEqual(RegistrationRecoveryRateLimit.objects.get(key_digest=network).request_count, 10)
        self.assertEqual(RegistrationRecoveryRateLimit.objects.get(key_digest=unrelated).request_count, 10)
        # One renewal only; an audit event from an earlier budget cannot bypass
        # a newly exhausted budget or the network limit.
        RegistrationRecoveryRateLimit.objects.filter(key_digest=key).update(
            request_count=10, window_started_at=timezone.now())
        self.assertEqual(self.camper_login(APIClient(enforce_csrf_checks=True), 'wrong').status_code, 429)
        RegistrationRecoveryRateLimit.objects.filter(key_digest=network).update(request_count=50)
        row = self.search(official).data['results'][0]
        secret2 = self.recover(official, row, 'reset').data['temporary_password']
        self.assertEqual(self.camper_login(APIClient(enforce_csrf_checks=True), secret2).status_code, 429)
        self.assertEqual(RegistrationRecoveryRateLimit.objects.get(key_digest=network).request_count, 50)

    def test_search_distinguishes_same_name_and_accepts_uuid_ticket_and_participant_number(self):
        first = self.order.items.get()
        payload = copy.deepcopy(self.order_payload)
        payload['portal_account']['username'] = 'second-synthetic-owner'
        payload['primary_registrant']['full_name'] = 'Another booking owner'
        response = self.client.post(reverse('dic:order-create'), payload, format='json', HTTP_IDEMPOTENCY_KEY=str(uuid.uuid4()))
        self.assertEqual(response.status_code, 201, response.data)
        other = RegistrationOrder.objects.get(public_id=response.data['order_id'])
        self.assertNotEqual(other.pk, self.order.pk)
        self.assertNotEqual(other.items.get().participant_id, first.participant_id)
        enrollment = CampEnrollment.objects.get(edition=self.edition, participant=first.participant, source_item=first)
        ticket, _ = RegistrationTicketNumber.objects.get_or_create(edition=self.edition, item=first, defaults={'number':123})
        client = self.signed_in()
        rows = self.search(client).data['results']
        self.assertEqual(len(rows), 2)
        self.assertEqual({row['registrant'] for row in rows}, {'Primary Registrant','Another booking owner'})
        by_registration = {row['registration_reference']: row for row in rows}
        self.assertEqual(self.recover(client, by_registration[str(other.public_id)]).data['username'], 'second-synthetic-owner')
        from django.db import connection
        from django.test.utils import CaptureQueriesContext
        with CaptureQueriesContext(connection) as broad_queries:
            broad = self.search(client, 'Participant Test')
        with CaptureQueriesContext(connection) as exact_queries:
            exact = self.search(client, str(self.order.public_id))
        self.assertEqual(len(broad.data['results']), 2)
        self.assertEqual(len(exact.data['results']), 1)
        self.assertLessEqual(len(broad_queries), len(exact_queries)+1)
        for query in (str(self.order.public_id), str(first.participant_id), enrollment.participant_number.lower(),
                      f'DIC-{self.edition.year}-{ticket.number}'):
            result = self.search(client, query)
            self.assertEqual(result.status_code, 200, result.data)
            self.assertEqual([row['item_id'] for row in result.data['results']], [first.pk])

    def test_no_permission_staff_boundary_csrf_and_cross_official_selection(self):
        original_actor = self.official()
        authorized = self.signed_in(original_actor)
        row = self.search(authorized).data['results'][0]
        for actor in (self.official(permission=False), self.official(staff=False), self.official(operations=False)):
            denied = self.signed_in(actor)
            self.assertEqual(self.search(denied).status_code, 403)
            self.assertEqual(self.recover(denied, row, 'reset').status_code, 403)
        anonymous = APIClient()
        self.assertEqual(self.search(anonymous).status_code, 403)
        self.assertEqual(self.recover(anonymous, row, 'reset').status_code, 403)
        cross = self.signed_in()
        self.assertEqual(self.recover(cross, row, 'reset').status_code, 403)
        new_session = self.signed_in(original_actor)
        self.assertEqual(self.recover(new_session, row, 'reset').status_code, 403)
        # A request from the originally authorized actor without CSRF fails.
        self.assertEqual(authorized.post(reverse('dic:operations-camper-recovery'),
            {'selection': row['selection'], 'action':'reset', 'identity_confirmed':True}, format='json').status_code, 403)
        self.assertTrue(self.account().user.check_password(PASSWORD))
        self.assertFalse(DICAdminAuditEvent.objects.filter(action='camper_assisted_password_reset').exists())

    def test_direct_targeting_staff_revoked_and_stale_bindings_is_denied(self):
        client = self.signed_in()
        row = self.search(client).data['results'][0]
        account = self.account()
        account.user.is_staff = True; account.user.save(update_fields=['is_staff'])
        self.assertEqual(self.recover(client, row, 'reset').status_code, 404)
        self.assertIsNone(self.search(client).data['results'][0]['selection'])
        account.user.is_staff = False; account.user.is_superuser = True; account.user.save(update_fields=['is_staff','is_superuser'])
        self.assertEqual(self.recover(client, row, 'reset').status_code, 404)
        account.user.is_superuser = False; account.user.is_active = False; account.user.save(update_fields=['is_superuser','is_active'])
        self.assertEqual(self.recover(client, row, 'reset').status_code, 404)
        account.user.is_active = True; account.user.save(update_fields=['is_active'])
        PortalAccountBooking.objects.filter(order=self.order).update(revoked_at=timezone.now())
        self.assertEqual(self.recover(client, row, 'reset').status_code, 404)
        self.assertIsNone(self.search(client).data['results'][0]['selection'])
        RegistrationOrder.objects.filter(pk=self.order.pk).update(access_token_revoked_at=timezone.now())
        self.assertEqual(self.search(client).data['results'], [])
        self.assertTrue(self.account().user.check_password(PASSWORD))
        self.assertEqual(PortalAccount.objects.count(),1)
        self.assertFalse(DICAdminAuditEvent.objects.filter(action='camper_assisted_password_reset').exists())

    def test_no_credentials_in_search_and_no_unbound_account_creation(self):
        client = self.signed_in()
        binding = PortalAccountBooking.objects.get(order=self.order)
        binding.delete()
        row = self.search(client).data['results'][0]
        self.assertIsNone(row['selection'])
        response = client.post(reverse('dic:operations-camper-recovery'),
            {'selection':'forged','action':'reset','identity_confirmed':True}, format='json', HTTP_X_CSRFTOKEN=self.csrf)
        self.assertEqual(response.status_code, 400)
        self.assertEqual(PortalAccount.objects.count(),1)
        self.assertFalse(PortalAccountBooking.objects.filter(order=self.order).exists())
