from datetime import date
from unittest.mock import patch

from django.contrib.auth import get_user_model
from django.contrib.auth.models import Permission
from django.test import TestCase
from django.utils import timezone
from rest_framework.test import APIClient

from .checkin_services import checkin_directory
from .headcount_api import checked_in_campers
from .models import CampCheckIn, CampEdition, RegistrationOrderItem
from .participant_services import ensure_enrollment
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

        # Even if the separate count query is stale during a concurrent arrival,
        # the full response must describe precisely the materialized name list.
        with patch('dic.headcount_api.registered_arrivals', return_value=7) as count:
            full = client.get(url, {'edition': edition.pk})
            self.assertEqual(full.status_code, 200)
            self.assertEqual(full.data['registered'], len(full.data['campers']))
            self.assertEqual(full.data['total'], full.data['registered'] + full.data['additional'])
            count.assert_not_called()
            summary = client.get(url, {'edition': edition.pk, 'summary': '1'})
            self.assertEqual(summary.data['registered'], 7)
            self.assertNotIn('campers', summary.data)
            count.assert_called_once()


class GateListTests(AllocationFixtures, TestCase):
    def test_only_verified_or_arrived_people_are_listed(self):
        edition = self.make_edition()
        verified = self.make_participant(edition, name='Same Name')
        second_verified = self.make_participant(edition, name='Same Name')
        unverified = self.make_participant(edition, name='Same Name', paid=False)
        arrived = self.make_participant(edition, name='Arrived Unverified', paid=False)
        actor = get_user_model().objects.create_user(username='officer', password='unused-here', is_staff=True)
        CampCheckIn.objects.create(edition=edition, participant=arrived, checked_in_at=timezone.now(), checked_in_by=actor)

        rows, totals = checkin_directory(edition, eligible_only=True)
        self.assertEqual({row['participant_id'] for row in rows},
                         {str(verified.pk), str(second_verified.pk), str(arrived.pk)})
        self.assertEqual(totals, dict(registered=3, checked_in=1, not_yet_arrived=2, needs_attention=2))
        self.assertEqual(len(checkin_directory(edition)[0]), 4)

        campers = checked_in_campers(edition)
        self.assertEqual([row['name'] for row in campers], ['Arrived Unverified'])

        # A real gate account sees and can check in verified namesakes
        # separately. It cannot check in an unpaid person, print, or inspect
        # administrative history without the existing individual permissions.
        actor.user_permissions.set(Permission.objects.filter(content_type__app_label='dic',
            codename__in=['can_view_dic_operations', 'can_check_in_dic_participants']))
        client = APIClient()
        client.force_login(actor)
        url = '/api/v1/dic/operations/check-in/'
        params = {'edition': edition.pk, 'search': 'Same Name'}
        result = client.get(url, params)
        self.assertEqual(result.status_code, 200)
        self.assertIn('no-store', result['Cache-Control'])
        self.assertEqual({r['participant_id'] for r in result.data['results']},
                         {str(verified.pk), str(second_verified.pk)})
        self.assertEqual(client.get(url, {'edition': edition.pk, 'view': 'history'}).status_code, 403)
        self.assertEqual(client.get(url, {'edition': edition.pk, 'print': 1}).status_code, 403)
        for person in (verified, second_verified):
            item = RegistrationOrderItem.objects.get(participant=person)
            ensure_enrollment(item.pk)
            self.assertEqual(client.post(url + f'?edition={edition.pk}',
                {'participant_id': str(person.pk)}, format='json').status_code, 201)
        self.assertEqual(client.post(url + f'?edition={edition.pk}',
            {'participant_id': str(unverified.pk)}, format='json').status_code, 400)
        self.assertEqual(CampCheckIn.objects.filter(edition=edition).count(), 3)
        self.assertEqual(RegistrationOrderItem.objects.filter(order__edition=edition).count(), 4)
        result = client.get('/api/v1/dic/operations/headcount/', {'edition': edition.pk})
        self.assertEqual(result.status_code, 200)
        self.assertEqual(result.data['registered'], 3)
        namesakes = [r for r in result.data['campers'] if r['name'] == 'Same Name']
        self.assertEqual({r['participant_id'] for r in namesakes},
                         {str(verified.pk), str(second_verified.pk)})
        self.assertEqual(len({r['participant_number'] for r in namesakes}), 2)
