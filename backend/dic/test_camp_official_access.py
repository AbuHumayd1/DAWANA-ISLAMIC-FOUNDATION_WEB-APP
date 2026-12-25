"""Real Django permissions for non-superuser officials created from the camp groups."""
from datetime import date
from decimal import Decimal
from uuid import uuid4
from io import StringIO

from django.contrib.auth import get_user_model
from django.contrib.auth.models import Group
from django.core.management import call_command
from django.test import TestCase, override_settings
from django.utils import timezone
from rest_framework.test import APIClient

from .models import (CampEdition, CampCheckIn, DICAdminAuditEvent, House,
                    HouseScoreTransaction, Participant, PaymentAttempt, PrimaryRegistrant,
                    RegistrationCategory, RegistrationOrder, RegistrationOrderItem)
from .testing_settlement import complete_settlement_fixture
from .tickets import ticket_token
from dic_competitions.models import Audit, Event
from dic_movement.models import Movement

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

    def post(self, client, path, data):
        return client.post(f'{BASE}{path}?edition={self.edition.pk}', data, format='json')

    def paid_ticket(self):
        registrant = PrimaryRegistrant.objects.create(full_name='Synthetic guardian',
            phone='+2348000001170', email='guardian-private@example.test')
        category, _ = RegistrationCategory.objects.get_or_create(edition=self.edition,
            name='Synthetic official access category', defaults={'fee_ngn': Decimal('125.00')})
        order = RegistrationOrder.objects.create(edition=self.edition, primary_registrant=registrant,
            status=RegistrationOrder.Status.CONFIRMED, payment_status=RegistrationOrder.PaymentStatus.PAID,
            idempotency_key_digest=uuid4().hex, request_fingerprint=uuid4().hex,
            access_token_digest=uuid4().hex)
        person = Participant.objects.create(full_name='Synthetic registered camper',
            address='Private synthetic address', phone='+2348000001171', email='camper-private@example.test',
            date_of_birth=date(2010, 2, 3), sex=Participant.Sex.MALE, height_cm=Decimal('150'),
            weight_kg=Decimal('45'), academic_status=Participant.AcademicStatus.SECONDARY,
            occupation=Participant.Occupation.BUSINESS, marital_status=Participant.MaritalStatus.SINGLE)
        item = RegistrationOrderItem.objects.create(order=order, participant=person, category=category,
            category_name_snapshot=category.name, fee_snapshot_ngn=category.fee_ngn,
            participant_snapshot={'full_name': person.full_name})
        payment = PaymentAttempt.objects.create(order=order, reference=f'DIC-{uuid4()}', amount_kobo=12500,
            currency='NGN', status=PaymentAttempt.Status.SUCCESSFUL,
            provider_reported_amount_kobo=12500, provider_reported_currency='NGN',
            provider_status='success', provider_paid_at=timezone.now())
        complete_settlement_fixture(order, payment)
        return item, ticket_token(item)

    def test_camp_official_reads_every_assigned_module(self):
        client = self.client_for('DIC Camp Officials')
        for path in ('dashboard/', 'filters/', 'campsite/', 'registrations/', 'participants/', 'houses/',
                     'check-in/', 'headcount/', 'classes/', 'camp-management/options/', 'announcements/',
                     'timetables/', 'arrival-monitor/', 'class-assignments/', 'enrollments/'):
            with self.subTest(path=path):
                self.assertEqual(self.status(client, path), 200)

    def test_camp_official_has_no_sensitive_access(self):
        client = self.client_for('DIC Camp Officials')
        for path in ('payments/', 'finance/', 'activity/', 'scoring/', 'reporting/'):
            with self.subTest(path=path):
                self.assertEqual(self.status(client, path), 403)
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
                self.assertEqual(self.status(client, path), 200)
        self.assertEqual(client.post(f'{BASE}scoring/1/reverse/', {}, format='json').status_code, 403)
        permissions = client.get(f'{BASE}auth/me/').data['permissions']
        self.assertTrue(permissions['scores'] and permissions['record_scores'])
        self.assertFalse(permissions['correct_scores'])

    def test_competition_host_group(self):
        client = self.client_for('DIC Competition Hosts')
        permissions = client.get(f'{BASE}auth/me/').data['permissions']
        self.assertTrue(permissions['competitions'] and permissions['competition_host'])
        self.assertFalse(permissions['competition_bank'] or permissions['competition_review'] or permissions['competition_judge'])
        self.assertEqual(self.status(client, 'competitions/roster/'), 200)
        self.assertEqual(self.status(client, 'competitions/events/'), 200)
        self.assertEqual(self.status(client, 'competitions/bank/'), 403)
        self.assertEqual(self.status(self.client_for('DIC Camp Officials'), 'competitions/roster/'), 403)
        result = self.post(client, 'competitions/events/', dict(kind='quest', name='Synthetic practice', rehearsal=True))
        self.assertEqual(result.status_code, 201, result.data)
        event = Event.objects.get(edition=self.edition, kind='quest', name='Synthetic practice')
        self.assertTrue(event.state['rehearsal'])
        self.assertFalse(event.created_by.is_superuser)
        self.assertTrue(Audit.objects.filter(event=event, actor=event.created_by, action='create').exists())
        self.assertEqual(self.status(client, f'competitions/events/{event.pk}/'), 200)
        self.assertEqual(self.status(self.client_for('DIC Scoring Officials'), f'competitions/events/{event.pk}/'), 403)

    def test_combined_official_signs_in_with_csrf_and_sees_requested_modules(self):
        user = get_user_model().objects.create_user(username='combined-camp-official',
            password='synthetic-operations-login', is_staff=True)
        user.groups.set(Group.objects.filter(name__in=['DIC Camp Officials',
            'DIC Scoring Officials', 'DIC Competition Hosts']))
        self.assertFalse(user.is_superuser)
        client = APIClient(enforce_csrf_checks=True)
        token = client.get(f'{BASE}auth/csrf/').json()['csrfToken']
        credentials = dict(username=user.username, password='synthetic-operations-login')
        self.assertEqual(client.post(f'{BASE}auth/login/', credentials, format='json').status_code, 403)
        auth = client.post(f'{BASE}auth/login/', credentials, format='json', HTTP_X_CSRFTOKEN=token)
        self.assertEqual(auth.status_code, 200, auth.data)
        self.assertTrue(auth.data['can_access_campsite'])
        for key in ('classes', 'announcements', 'timetables', 'operations', 'check_in', 'ids', 'scores',
                    'record_scores', 'competitions', 'competition_host'):
            with self.subTest(key=key):
                self.assertTrue(auth.data['permissions'][key])
        for key in ('finance', 'audit', 'contact_information', 'correct_scores', 'manage_ids', 'movement_view',
                    'movement_record', 'authorize_departure', 'publish_announcements'):
            with self.subTest(key=key):
                self.assertFalse(auth.data['permissions'][key])
        for path in ('registrations/', 'participants/', 'houses/', 'dashboard/', 'campsite/', 'check-in/',
                     'headcount/', 'classes/', 'announcements/', 'competitions/roster/', 'competitions/events/',
                     'scoring/', 'scoring/activities/'):
            with self.subTest(path=path):
                self.assertEqual(self.status(client, path), 200)

    def test_valid_qr_arrival_is_idempotent_and_movement_remains_restricted(self):
        client = self.client_for('DIC Camp Officials')
        item, token = self.paid_ticket()
        person_id = str(item.participant_id)
        for path in ('registrations/', 'participants/', f'registrations/{item.order.public_id}/',
                     f'participants/{person_id}/'):
            response = client.get(f'{BASE}{path}', {'edition': self.edition.pk})
            self.assertEqual(response.status_code, 200)
            for confidential in ('camper-private@example.test', 'guardian-private@example.test',
                                 'Private synthetic address', '+2348000001171', '+2348000001170'):
                self.assertNotContains(response, confidential)
            self.assertNotIn('payment_attempts', response.json())
            self.assertNotIn('pricing_revisions', response.json())
        preview = self.post(client, 'scan/', {'token': token, 'action': 'preview'})
        self.assertEqual(preview.status_code, 200, preview.data)
        self.assertEqual(preview.data['participant_id'], person_id)
        self.assertIsNone(preview.data['check_in'])
        self.assertEqual(self.post(client, 'scan/', {'token': token, 'action': 'arrive'}).status_code, 400)
        arrival = self.post(client, 'scan/', {'token': token, 'action': 'arrive', 'confirmed': True})
        self.assertEqual(arrival.status_code, 201, arrival.data)
        replay = self.post(client, 'scan/', {'token': token, 'action': 'arrive', 'confirmed': True})
        self.assertEqual(replay.status_code, 200, replay.data)
        self.assertFalse(replay.data['created'])
        self.assertEqual(CampCheckIn.objects.filter(edition=self.edition, participant_id=person_id).count(), 1)
        self.assertEqual(DICAdminAuditEvent.objects.filter(action='participant_checked_in').count(), 1)
        movement_url = f'{BASE}movements/?edition={self.edition.pk}&participant_id={person_id}'
        self.assertEqual(client.get(movement_url).status_code, 403)
        for action in ('departure', 'return'):
            self.assertEqual(self.post(client, 'movements/', {'action': action, 'participant_id': person_id,
                'confirmed': True, 'expected_version': 0, 'request_id': str(uuid4()),
                'authorization_checked': True, 'authorization_reference': 'Synthetic gate pass'}).status_code, 403)
        self.assertFalse(Movement.objects.filter(edition=self.edition).exists())
        self.assertEqual(client.get(f'{BASE}check-in/', {'edition': self.edition.pk, 'view': 'history'}).status_code, 403)
        self.assertEqual(self.post(self.client_for('DIC Scoring Officials'), 'scan/', {'token': token}).status_code, 403)

    def test_scoring_official_records_idempotent_deductions_without_reversal(self):
        client = self.client_for('DIC Scoring Officials')
        house = House.objects.create(edition=self.edition, name='Synthetic scoring house', gender=House.Gender.MALE)
        payload = dict(house=house.pk, entry_type='deduction', points=12, activity='Synthetic disciplinary deduction',
            request_id=str(uuid4()), note='Test only')
        self.assertEqual(self.post(client, 'scoring/', {**payload, 'entry_type': 'award'}).status_code, 403)
        response = self.post(client, 'scoring/', payload)
        self.assertEqual(response.status_code, 201, response.data)
        replay = self.post(client, 'scoring/', payload)
        self.assertEqual(replay.status_code, 200, replay.data)
        self.assertFalse(replay.data['created'])
        score = HouseScoreTransaction.objects.get(pk=response.data['id'])
        self.assertFalse(score.created_by.is_superuser)
        self.assertEqual(score.points, 12)
        self.assertEqual(DICAdminAuditEvent.objects.filter(action='house_score_recorded').count(), 1)
        self.assertEqual(self.post(client, f'scoring/{score.pk}/reverse/', dict(reason='Synthetic', request_id=str(uuid4()))).status_code, 403)
        self.assertEqual(HouseScoreTransaction.objects.filter(edition=self.edition, house=house).count(), 1)

    def test_non_staff_member_of_a_group_gets_no_campsite_access(self):
        client = self.client_for('DIC Camp Officials', staff=False)
        self.assertEqual(self.status(client, 'check-in/'), 403)

    def test_preview_changes_nothing(self):
        Group.objects.all().delete()
        call_command('setup_dic_camp_officials', stdout=StringIO())
        self.assertFalse(Group.objects.exists())
