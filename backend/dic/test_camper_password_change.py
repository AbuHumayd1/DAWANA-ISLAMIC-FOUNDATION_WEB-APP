"""Self-service password change, using real participant sessions and synthetic bookings."""
from django.contrib.auth import get_user_model
from django.core.cache import cache
from django.test import Client, TestCase, override_settings
from django.urls import reverse
from .models import DICAdminAuditEvent, PortalAccount, PortalAccountBooking, ParticipantPortalGrant
from .participant_api import COOKIE
from .security import digest_value
from .test_participant_portal import PortalFixtures, TEST_DELIVERY


@override_settings(DIC_PORTAL_ACCOUNTS_ENABLED=True, **TEST_DELIVERY)
class CamperPasswordChangeTests(PortalFixtures, TestCase):
    def setUp(self):
        super().setUp()
        cache.clear()
        self.user = get_user_model().objects.create_user(username='camper-password-test', password='initial-test-password')
        self.account = PortalAccount.objects.create(
            user=self.user, username_key=self.user.username,
            contact_channel='identity', contact_digest=digest_value('synthetic-password-change'),
        )
        PortalAccountBooking.objects.create(account=self.account, order=self.paid_order)

    def sign_in(self, password='initial-test-password'):
        browser = Client(enforce_csrf_checks=True)
        response = self.post(browser, 'portal-password-login', {
            'identifier': self.user.username, 'password': password,
        })
        self.assertEqual(response.status_code, 200, response.content)
        return browser, response

    def change(self, browser, current, new, confirm=None, **extra):
        return self.post(browser, 'portal-password-change', {
            'current_password': current, 'new_password': new,
            'confirm_password': new if confirm is None else confirm, **extra,
        })

    def test_numeric_password_rotates_current_session_and_revokes_old_devices(self):
        browser, signed_in = self.sign_in()
        other, _ = self.sign_in()
        old_cookie = browser.cookies[COOKIE].value
        old_scope = browser.get(reverse('dic:participant-enrollments')).json()['orders']
        response = self.change(browser, 'initial-test-password', '0000')
        self.assertEqual(response.status_code, 200, response.content)
        self.assertEqual(response.json()['expires_at'], signed_in.json()['expires_at'])
        self.assertNotEqual(browser.cookies[COOKIE].value, old_cookie)
        self.assertTrue(response.cookies[COOKIE]['httponly'])
        self.assertEqual(response['Cache-Control'], 'no-store')
        self.assertEqual(browser.get(reverse('dic:participant-enrollments')).json()['orders'], old_scope)
        self.assertIn(other.get(reverse('dic:participant-enrollments')).status_code, (401, 403))
        self.assertIsNotNone(ParticipantPortalGrant.objects.get(credential_digest=digest_value(old_cookie)).revoked_at)
        self.user.refresh_from_db()
        self.account.refresh_from_db()
        self.assertEqual(self.account.credential_version, 2)
        self.assertTrue(self.user.check_password('0000'))
        self.assertFalse(self.user.check_password('initial-test-password'))
        self.assertEqual(self.account.bookings.count(), 1)
        self.assertFalse(self.user.is_staff)
        audit = DICAdminAuditEvent.objects.get(action='portal_account_password_changed')
        self.assertEqual(audit.actor, self.user)
        self.assertEqual(audit.details, {'method': 'self_service'})
        self.sign_in('0000')

    def test_no_complexity_rules_and_exact_whitespace_unicode(self):
        browser, _ = self.sign_in()
        current = 'initial-test-password'
        for new in ('x', ' ', '  Arabic ع ☀!  ', 'A' * 128):
            response = self.change(browser, current, new)
            self.assertEqual(response.status_code, 200, response.content)
            self.user.refresh_from_db()
            self.assertTrue(self.user.check_password(new))
            current = new
        self.sign_in(current)

    def test_wrong_current_confirmation_empty_and_foreign_target_rejected(self):
        browser, _ = self.sign_in()
        for current, new, confirm, extra in (
            ('incorrect', 'new', 'new', {}), ('initial-test-password', 'new', 'different', {}),
            ('initial-test-password', '', '', {}), ('initial-test-password', 'a'*129, 'a'*129, {}),
            ('initial-test-password', 'new', 'new', {'account_id': str(self.account.pk+1)}),
        ):
            response = self.change(browser, current, new, confirm, **extra)
            self.assertEqual(response.status_code, 400, response.content)
        self.user.refresh_from_db()
        self.assertTrue(self.user.check_password('initial-test-password'))
        self.assertFalse(DICAdminAuditEvent.objects.filter(action='portal_account_password_changed').exists())

    def test_anonymous_otp_only_and_missing_csrf_denied(self):
        browser = Client(enforce_csrf_checks=True)
        self.assertIn(self.change(browser, 'initial-test-password', 'new').status_code, (401, 403))
        otp, _ = self.login()
        self.assertIn(self.change(otp, 'initial-test-password', 'new').status_code, (401, 403))
        signed, _ = self.sign_in()
        response = signed.post(reverse('dic:portal-password-change'), {
            'current_password': 'initial-test-password', 'new_password': 'new', 'confirm_password': 'new',
        }, content_type='application/json')
        self.assertEqual(response.status_code, 403)
        self.user.refresh_from_db()
        self.assertTrue(self.user.check_password('initial-test-password'))

    def test_wrong_current_password_rate_limit_does_not_block_portal_reads(self):
        browser, _ = self.sign_in()
        for _ in range(10):
            self.assertEqual(self.change(browser, 'wrong', 'new').status_code, 400)
        self.assertEqual(self.change(browser, 'wrong', 'new').status_code, 429)
        self.assertEqual(browser.get(reverse('dic:participant-enrollments')).status_code, 200)
