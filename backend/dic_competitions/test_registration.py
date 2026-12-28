from django.contrib.auth import get_user_model
from django.contrib.auth.models import Permission
from django.db import transaction
from django.test import TestCase, override_settings
from rest_framework.test import APIClient

from dic.test_participant_portal import PortalFixtures, TEST_DELIVERY
from .models import Event
from dic.models import CampEnrollment, Participant, RegistrationOrder, RegistrationOrderItem, PaymentAttempt


@override_settings(DIC_COMPETITIONS_ENABLED=True, **TEST_DELIVERY)
class HifzRegistrationTests(PortalFixtures, TestCase):
    def test_registration_independent_of_panel_until_start(self):
        model = get_user_model()
        host = model.objects.create_superuser(username='registration-host', password='test-only')
        staff = APIClient()
        staff.force_login(host)
        root = '/api/v1/dic/operations/competitions/events/'
        edition = f'?edition={self.edition.pk}'
        created = staff.post(root + edition, dict(kind='quran', name='Official Hifz',
            guided=True, live_hifz=True, private_projection=True, judge_ids=[]), format='json')
        self.assertEqual(created.status_code, 201, created.data)
        self.assertTrue(created.data['registration'])
        self.assertEqual(created.data['judge_ids'], [])
        self.assertIsNone(created.data['lead_id'])
        pk = created.data['id']
        path = root + pk + '/' + edition
        url = '/api/v1/dic/participant/quran/'
        camper, _ = self.login()
        entry = str(self.item.participant_id)

        def register(item, parts):
            return camper.post(url, dict(item_id=item.pk, event=pk, parts=parts),
                content_type='application/json', HTTP_X_CSRFTOKEN=self.csrf(camper))

        def command(operation, expected=200, **extra):
            version = Event.objects.get(pk=pk).version
            res = staff.post(path, dict(action=operation, version=version, **extra), format='json')
            self.assertEqual(res.status_code, expected, res.data)
            return res

        self.assertTrue(camper.get(url + f'?item_id={self.item.pk}').json()['open'])
        self.assertEqual(register(self.item, [30]).status_code, 200)
        self.assertEqual(register(self.item, [30]).status_code, 200)
        response = staff.get(path)
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(len(response.data['entries']), 1)
        self.assertEqual(response.data['entries'][0]['parts'], [30])
        self.assertEqual(response.data['results'], [])
        initial_deck = Event.objects.get(pk=pk).state['decks'][entry]
        CampEnrollment.objects.create(participant=self.item.participant, edition=self.edition,
                                      source_item=self.item, participant_number='SYNTHETIC-QA-001')
        roster = staff.get('/api/v1/dic/operations/competitions/roster/' + edition)
        self.assertEqual(roster.status_code, 200, roster.data)
        person = next(row for row in roster.data['campers'] if row['id'] == entry)
        self.assertEqual(person['participant_number'], 'SYNTHETIC-QA-001')
        self.assertIn('house_name', person)
        self.assertIn('class_name', person)
        self.assertNotIn('participant_number', response.data['entries'][0])
        self.assertIn(APIClient().get('/api/v1/dic/operations/competitions/roster/' + edition).status_code, (401, 403))
        self.assertIn('one to ten', str(command('call', 400, entry=entry).data))
        self.assertTrue(staff.get(path).data['registration'])
        command('registration', open=False)
        self.assertFalse(camper.get(url + f'?item_id={self.item.pk}').json()['open'])
        closed = register(self.item, [30])
        self.assertEqual(closed.status_code, 400, closed.json())
        self.assertIn('registration is closed', str(closed.json()).lower())
        command('registration', open=True)
        other = self.paid_order.items.exclude(pk=self.item.pk).get()
        self.assertEqual(register(other, [1,2]).status_code, 200)
        self.assertEqual(len(staff.get(path).data['entries']), 2)
        self.assertEqual(Event.objects.get(pk=pk).state['decks'][entry], initial_deck)
        corrected = command('save_contestant', entry=entry, parts=[29, 30])
        self.assertEqual(len(corrected.data['entries']), 2)
        self.assertEqual(next(e for e in corrected.data['entries'] if e['id'] == entry)['category'], '2 Ajzā’')
        command('save_contestant', entry=entry, parts=[29, 30])
        self.assertEqual(len(staff.get(path).data['entries']), 2)
        self.assertEqual(Event.objects.get(pk=pk).audit_set.filter(action='save_contestant').count(), 2)

        permission = Permission.objects.get(content_type__app_label='dic_competitions',
                                             codename='judge_event')
        judges = [model.objects.create_user(username=f'registration-judge-{i}', is_staff=True)
                  for i in range(3)]
        for judge in judges:
            judge.user_permissions.add(permission)
        command('assign_judges', judge_ids=[j.pk for j in judges[:2]])
        with transaction.atomic():
            started = command('call', entry=entry).data
            self.assertEqual(started['phase'], 'reciting')
            self.assertEqual(started['judges'], 2)
            self.assertFalse(started['registration'])
            transaction.set_rollback(True)  # Continue testing panel setup before the first call.
        command('assign_judges', judge_ids=[j.pk for j in judges])
        command('assign_judges', judge_ids=[])
        for name in ('Judge One', 'Judge Two'):
            command('add_judge_slot', name=name)
        with transaction.atomic():
            started = command('call', entry=entry).data
            self.assertEqual(started['phase'], 'reciting')
            self.assertEqual(started['judges'], 2)
            self.assertFalse(started['registration'])
            transaction.set_rollback(True)  # Continue testing panel setup before the first call.
        panel = command('add_judge_slot', name='Judge Three').data
        self.assertEqual(panel['judges'], 3)
        for slot in panel['judge_ids']:
            invite = command('issue', role='judge', judge_id=slot).data
            desk = APIClient()
            desk.credentials(HTTP_AUTHORIZATION='Bearer ' + invite['token'])
            self.assertEqual(desk.get(f'/api/v1/dic/competitions/judges/{pk}/').status_code, 200)
        opened = command('call', entry=entry)
        self.assertEqual(opened.data['phase'], 'reciting')
        self.assertFalse(opened.data['registration'])
        self.assertEqual(opened.data['current_id'], entry)
        self.assertEqual(len(opened.data['entries']), 2)
        command('registration', 400, open=True)
        command('save_contestant', 400, entry=entry, parts=[30])
        self.assertEqual(register(other, [1,2]).status_code, 400)

    def test_ordinary_host_can_register_camper_and_portal_reads_same_entry(self):
        model = get_user_model()
        host = self.create_user('official-hifz-host', 'test-only', 'can_view_dic_operations')
        host.is_staff = True
        host.save(update_fields=['is_staff'])
        host.user_permissions.add(Permission.objects.get(
            content_type__app_label='dic_competitions', codename='host_event'))
        staff = APIClient()
        staff.force_login(host)
        root = '/api/v1/dic/operations/competitions/events/'
        edition = f'?edition={self.edition.pk}'
        created = staff.post(root + edition, dict(kind='quran', name='Official Hifz',
            guided=True, live_hifz=True, private_projection=True, judge_ids=[]), format='json')
        self.assertEqual(created.status_code, 201, created.data)
        pk = created.data['id']
        path = root + pk + '/' + edition
        portal, _ = self.login()
        url = '/api/v1/dic/participant/quran/'
        original = str(self.item.participant_id)
        other = self.paid_order.items.exclude(pk=self.item.pk).get()
        unpaid = str(self.unpaid_order.items.get().participant_id)
        counts = {table: table.objects.count() for table in
                  (Participant, RegistrationOrder, RegistrationOrderItem, PaymentAttempt, CampEnrollment)}
        snapshot = list(Participant.objects.order_by('pk').values())

        def save(entry, parts, client=staff, expected=200):
            version = Event.objects.get(pk=pk).version
            result = client.post(path, dict(action='save_contestant', version=version,
                                            entry=entry, parts=parts), format='json')
            self.assertEqual(result.status_code, expected, result.data)
            return result

        # Existing verified enrolment, no participant login or judge setup needed.
        self.assertEqual(portal.get(url + f'?item_id={self.item.pk}').json()['parts'], [])
        roster = staff.get('/api/v1/dic/operations/competitions/roster/' + edition)
        self.assertEqual(roster.status_code, 200, roster.data)
        self.assertIn(original, [c['id'] for c in roster.data['campers']])
        self.assertNotIn(unpaid, [c['id'] for c in roster.data['campers']])
        saved = save(original, [30])
        self.assertEqual(saved.data['entries'], [
            dict(id=original, name=self.item.participant.full_name, parts=[30], category='1 Juz')])
        self.assertEqual(portal.get(url + f'?item_id={self.item.pk}').json()['parts'], [30])
        initial_deck = Event.objects.get(pk=pk).state['decks'][original]
        save(original, [30])
        self.assertEqual(Event.objects.get(pk=pk).state['decks'][original], initial_deck)
        self.assertEqual(len(Event.objects.get(pk=pk).state['entries']), 1)

        for invalid, parts in ((unpaid, [1]), ('9'*19, [1]), ('0'+original, [1]),
                               (str(other.participant_id), [31]), (original, [2,2])):
            save(invalid, parts, expected=400)
        self.assertEqual(Event.objects.get(pk=pk).state['decks'][original], initial_deck)
        judge = model.objects.create_user(username='judging-only', is_staff=True)
        judge.user_permissions.add(*Permission.objects.filter(
            content_type__app_label='dic_competitions', codename='judge_event'))
        denied = APIClient()
        denied.force_login(judge)
        save(str(other.participant_id), [1,2], client=denied, expected=403)
        self.assertEqual(len(Event.objects.get(pk=pk).state['entries']), 1)

        # Staff may manually enrol before competition even when public sign-up is
        # closed; this does not reopen self-service or duplicate the enrolment.
        version = Event.objects.get(pk=pk).version
        closed = staff.post(path, dict(action='registration', open=False, version=version), format='json')
        self.assertEqual(closed.status_code, 200, closed.data)
        registered = save(str(other.participant_id), [1,2])
        self.assertFalse(registered.data['registration'])
        self.assertEqual(sorted(e['category'] for e in registered.data['entries']), ['1 Juz', '2 Ajzā’'])
        self.assertEqual(portal.get(url + f'?item_id={other.pk}').json(),
                         dict(open=False, parts=[1,2], event=pk))
        audit = Event.objects.get(pk=pk).audit_set.filter(action='save_contestant').last()
        self.assertEqual(audit.actor, host)
        self.assertEqual(audit.details, dict(entry=str(other.participant_id), parts=[1,2]))

        self.assertEqual({table: table.objects.count() for table in counts}, counts)
        self.assertEqual(list(Participant.objects.order_by('pk').values()), snapshot)

    def test_older_guided_competition_uses_same_manual_registration_before_start(self):
        model = get_user_model()
        host = model.objects.create_superuser(username='legacy-hifz-host', password='test-only')
        staff = APIClient()
        staff.force_login(host)
        root = '/api/v1/dic/operations/competitions/events/'
        edition = f'?edition={self.edition.pk}'
        created = staff.post(root + edition, dict(kind='quran', name='Older guided Hifz',
            guided=True, judge_ids=[host.pk]), format='json')
        self.assertEqual(created.status_code, 201, created.data)
        pk = created.data['id']
        path = root + pk + '/' + edition
        entry = str(self.item.participant_id)

        def command(action, expected=200, **extra):
            version = Event.objects.get(pk=pk).version
            result = staff.post(path, dict(action=action, version=version, **extra), format='json')
            self.assertEqual(result.status_code, expected, result.data)
            return result

        saved = command('save_contestant', entry=entry, parts=[30])
        self.assertFalse(saved.data.get('question_scoring', False))
        self.assertEqual(saved.data['entries'][0]['parts'], [30])
        portal, _ = self.login()
        response = portal.get(f'/api/v1/dic/participant/quran/?item_id={self.item.pk}')
        self.assertEqual(response.json(), dict(open=True, parts=[30], event=pk))
        command('call', entry=entry)
        command('save_contestant', 400, entry=entry, parts=[1])
        self.assertEqual(Event.objects.get(pk=pk).state['entries'][0]['parts'], [30])
