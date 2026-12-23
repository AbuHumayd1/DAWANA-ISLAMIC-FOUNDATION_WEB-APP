"""Real Django permissions for non-superuser officials created from the camp groups."""
from datetime import date
from io import StringIO

from django.contrib.auth import get_user_model
from django.contrib.auth.models import Group
from django.core.management import call_command
from django.test import TestCase, override_settings
from rest_framework.test import APIClient

from .models import CampEdition

BASE = '/api/v1/dic/operations/'


@override_settings(DIC_COMPETITIONS_ENABLED=True)
class CampOfficialAccessTests(TestCase):
    def setUp(self):
        call_command('setup_dic_camp_officials', apply=True, stdout=StringIO())
        self.edition, _ = CampEdition.objects.get_or_create(year=2026, defaults=dict(
            name='Test Camp', is_active=True,
            camp_start_date=date(2026, 12, 23), camp_end_date=date(2027, 1, 1)))

    def client_for(self, *groups, staff=True):
        user = get_user_model().objects.create_user(username='official-%d' % get_user_model().objects.count(),
            password='not-used-in-tests', is_staff=staff)
        user.groups.set(Group.objects.filter(name__in=groups))
        client = APIClient()
        client.force_login(user)
        return client

    def status(self, client, path):
        return client.get(f'{BASE}{path}', {'edition': self.edition.pk}).status_code

    def test_camp_official_reads_every_assigned_module(self):
        client = self.client_for('DIC Camp Officials')
        for path in ('dashboard/', 'filters/', 'campsite/', 'registrations/', 'participants/', 'houses/',
                     'check-in/', 'headcount/', 'classes/', 'camp-management/options/', 'announcements/',
                     'timetables/'):
            with self.subTest(path=path):
                self.assertEqual(self.status(client, path), 200)

    def test_camp_official_has_no_sensitive_access(self):
        client = self.client_for('DIC Camp Officials')
        for path in ('payments/', 'finance/', 'activity/', 'scoring/', 'reporting/'):
            with self.subTest(path=path):
                self.assertIn(self.status(client, path), (403, 404))
        permissions = client.get(f'{BASE}auth/me/').data['permissions']
        for key in ('finance', 'audit', 'contact_information', 'export_reports', 'export_contacts',
                    'registration_cleanup', 'manage_order_lifecycle', 'correct_scores', 'manage_ids',
                    'authorize_departure', 'publish_announcements'):
            with self.subTest(key=key):
                self.assertFalse(permissions[key])
        self.assertFalse(any(permissions['finance_actions'].values()))

    def test_scoring_official_reads_scoring_but_cannot_reverse(self):
        client = self.client_for('DIC Scoring Officials')
        for path in ('scoring/', 'scoring/activities/'):
            with self.subTest(path=path):
                self.assertNotEqual(self.status(client, path), 403)
        self.assertEqual(client.post(f'{BASE}scoring/1/reverse/', {}, format='json').status_code, 403)
        permissions = client.get(f'{BASE}auth/me/').data['permissions']
        self.assertTrue(permissions['scores'] and permissions['record_scores'])
        self.assertFalse(permissions['correct_scores'])

    def test_competition_host_group(self):
        permissions = self.client_for('DIC Competition Hosts').get(f'{BASE}auth/me/').data['permissions']
        self.assertTrue(permissions['competitions'] and permissions['competition_host'])

    def test_non_staff_member_of_a_group_gets_no_campsite_access(self):
        client = self.client_for('DIC Camp Officials', staff=False)
        self.assertEqual(self.status(client, 'check-in/'), 403)

    def test_preview_changes_nothing(self):
        Group.objects.all().delete()
        call_command('setup_dic_camp_officials', stdout=StringIO())
        self.assertFalse(Group.objects.exists())
