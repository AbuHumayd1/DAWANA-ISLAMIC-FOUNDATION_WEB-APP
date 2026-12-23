from datetime import date

from django.contrib.auth import get_user_model
from django.contrib.auth.models import Permission
from django.test import TestCase
from django.utils import timezone
from rest_framework.test import APIClient

from .checkin_services import checkin_directory
from .headcount_api import checked_in_campers
from .models import CampCheckIn, CampEdition
from .test_allocation import AllocationFixtures


class HeadcountNamesTests(TestCase):
    def test_names_need_check_in_permission(self):
        edition, _ = CampEdition.objects.get_or_create(year=2026, defaults=dict(
            name='Test Camp', is_active=True,
            camp_start_date=date(2026, 12, 23), camp_end_date=date(2027, 1, 1)))
        user = get_user_model().objects.create_user(username='gate', password='unused-here', is_staff=True)
        user.user_permissions.add(Permission.objects.get(codename='can_view_dic_operations'))
        client = APIClient()
        client.force_login(user)
        url = '/api/v1/dic/operations/headcount/'
        self.assertEqual(client.get(url, {'edition': edition.pk}).status_code, 403)
        user.user_permissions.add(Permission.objects.get(codename='can_check_in_dic_participants'))
        client.force_login(get_user_model().objects.get(pk=user.pk))
        response = client.get(url, {'edition': edition.pk})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data['campers'], [])
        self.assertEqual(response.data['registered'], 0)
        self.assertNotIn('campers', client.get(url, {'edition': edition.pk, 'summary': '1'}).data)


class GateListTests(AllocationFixtures, TestCase):
    def test_only_verified_or_arrived_people_are_listed(self):
        edition = self.make_edition()
        verified = self.make_participant(edition, name='Same Name')
        self.make_participant(edition, name='Same Name', paid=False)
        arrived = self.make_participant(edition, name='Arrived Unverified', paid=False)
        actor = get_user_model().objects.create_user(username='officer', password='unused-here', is_staff=True)
        CampCheckIn.objects.create(edition=edition, participant=arrived, checked_in_at=timezone.now(), checked_in_by=actor)

        rows, totals = checkin_directory(edition, eligible_only=True)
        self.assertEqual({row['participant_id'] for row in rows}, {str(verified.pk), str(arrived.pk)})
        self.assertEqual(totals, dict(registered=2, checked_in=1, not_yet_arrived=1, needs_attention=2))
        self.assertEqual(len(checkin_directory(edition)[0]), 3)

        campers = checked_in_campers(edition)
        self.assertEqual([row['name'] for row in campers], ['Arrived Unverified'])
