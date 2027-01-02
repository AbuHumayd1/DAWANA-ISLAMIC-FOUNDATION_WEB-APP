"""Integrated release acceptance on disposable PostgreSQL."""
import hashlib,io,json,tempfile
from datetime import date,datetime,time,timedelta,timezone as utc
from pathlib import Path
from unittest.mock import patch
from django.test import TestCase,override_settings,Client
from django.contrib.auth import get_user_model
from django.urls import reverse
from django.core.exceptions import ValidationError
from django.core.management import call_command
from django.core.management.base import CommandError
from . import test_participant_portal as portal
from .models import TimetableEntry,House,CertificateRelease,ParticipationCertificate,LectureRecording,DICAdminAuditEvent,CampCheckIn
from .management.commands.initialize_dic2026_release import initialize,SOURCE
from .timetable_services import publish_days


@override_settings(**portal.TEST_DELIVERY)
class IntegratedReleaseTests(portal.PortalFixtures,TestCase):
    def setUp(self):
        super().setUp()
        self.owner=get_user_model().objects.create_superuser('release-owner','owner@example.test','synthetic')
        self.edition.year=2026;self.edition.camp_start_date=date(2026,12,23);self.edition.camp_end_date=date(2027,1,1)
        self.edition.save(update_fields=['year','camp_start_date','camp_end_date'])

    def test_reference_initialization_idempotent_preserves_edits_and_assignments(self):
        count=initialize(self.edition,self.owner)
        self.assertGreater(count,170);self.assertEqual(House.objects.filter(edition=self.edition).count(),8)
        self.assertTrue(all(h.capacity == 30 and h.badge_colour for h in House.objects.filter(edition=self.edition)))
        self.edition.refresh_from_db()
        self.assertEqual(self.edition.housing_age_reference_date, date(2026, 12, 23))
        self.assertEqual(TimetableEntry.objects.filter(timetable_type='food').count(),27)
        row=TimetableEntry.objects.filter(timetable_type='food').first();row.description='Administrator edit';row.save()
        self.assertEqual(initialize(self.edition,self.owner),0)
        row.refresh_from_db();self.assertEqual(row.description,'Administrator edit')
        self.assertFalse(CertificateRelease.objects.get(edition=self.edition).enabled)

    def test_approved_houses_populate_with_stable_keys_and_existing_drafts_are_not_recreated(self):
        from .house_configuration import approved_2026_houses
        from .management.commands.initialize_dic2026_release import LEGACY_KEYS, canonical
        first = initialize(self.edition, self.owner)
        self.assertEqual(first, 180)
        houses = list(House.objects.filter(edition=self.edition))
        self.assertEqual(len(houses), 8)
        self.assertEqual(sum(row.capacity for row in houses), 240)
        self.assertEqual({h.name for h in houses}, {h['name'] for h in approved_2026_houses()})
        self.assertEqual({h.canonical_key for h in houses}, set(LEGACY_KEYS.values()))
        self.assertEqual({h.gender for h in houses}, {'female', 'male'})
        self.assertFalse(self.edition.allocation_strategy == 'balanced')
        existing = houses[0]
        existing.eligibility_notes = 'Staff-customized description'
        existing.save(update_fields=['eligibility_notes'])
        self.assertEqual(initialize(self.edition, self.owner), 0)
        existing.refresh_from_db()
        self.assertEqual(existing.eligibility_notes, 'Staff-customized description')
        self.assertEqual(TimetableEntry.objects.filter(edition=self.edition).count(), first)
        self.assertFalse(TimetableEntry.objects.filter(edition=self.edition,description__icontains='Millionaire').exists())
        self.assertTrue(TimetableEntry.objects.filter(edition=self.edition,date=date(2026,12,31),title='Explanation of Ahsanul Akhlaq',certainty='confirmed').exists())
        self.assertTrue(TimetableEntry.objects.filter(edition=self.edition,timetable_type='food',date=date(2026,12,23),meal='lunch').exists())

    def test_excluded_game_migration_changes_only_exact_untouched_drafts(self):
        from django.apps import apps
        from django.db import connection
        from importlib import import_module
        reconcile = import_module(
            'dic.migrations.0043_exclude_dic2026_millionaire_drafts'
        ).remove_unmodified_excluded_drafts
        excluded = TimetableEntry.objects.create(
            edition=self.edition, date=date(2026,12,24), day_number=2,
            timetable_type='activities', source_key='dic2026:activities:2:13',
            description='Individual Millionaire- Challenge: Ta’lim & Tahdheeb',
            time_label='17:00–18:30', start_time=time(17), end_time=time(18,30),
            display_order=13, certainty='unspecified',
            modified_by=self.owner)
        edited = TimetableEntry.objects.create(
            edition=self.edition, date=date(2026,12,25), day_number=3,
            timetable_type='activities', source_key='dic2026:activities:3:13',
            description='Staff-edited alternative: still under review',
            time_label='17:00–18:30', start_time=time(17), end_time=time(18,30),
            display_order=13, certainty='unspecified',
            modified_by=self.owner)
        food = TimetableEntry.objects.create(
            edition=self.edition, date=date(2026,12,23), day_number=1,
            timetable_type='food', meal='lunch',
            source_key='dic2026:food:1:0', description='Officials’ lunch',
            time_label='Lunch', certainty='confirmed',
            modified_by=self.owner)
        from types import SimpleNamespace
        editor = SimpleNamespace(connection=connection)
        reconcile(apps, editor)
        reconcile(apps, editor)
        self.assertFalse(TimetableEntry.objects.filter(pk=excluded.pk).exists())
        self.assertTrue(TimetableEntry.objects.filter(pk=edited.pk).exists())
        self.assertTrue(TimetableEntry.objects.filter(pk=food.pk).exists())
        receipts = DICAdminAuditEvent.objects.filter(
            action='dic2026_excluded_programme_drafts_pruned',
            target_id=str(self.edition.pk))
        self.assertEqual(receipts.count(), 1)
        self.assertEqual(receipts.get().details['source_keys'],
                         ['dic2026:activities:2:13'])

    def test_legacy_unconfigured_matching_house_is_completed_without_renaming(self):
        from .management.commands.initialize_dic2026_release import LEGACY_KEYS, canonical
        from .house_configuration import approved_2026_houses
        row = approved_2026_houses()[0]
        legacy = House.objects.create(edition=self.edition, name=row['name'],
                                      gender=row['gender'], canonical_key=LEGACY_KEYS[canonical(row['name'])])
        pk = legacy.pk
        initialize(self.edition, self.owner)
        legacy.refresh_from_db()
        self.assertEqual(legacy.pk, pk)
        self.assertEqual(legacy.capacity, 30)
        self.assertEqual(legacy.badge_colour, row['badge_colour'])
        self.assertEqual(House.objects.filter(edition=self.edition).count(), 8)

    def test_conflicting_house_inventory_fails_atomically_and_preserves_records(self):
        House.objects.create(edition=self.edition, name='Unexpected extra house', gender='male', capacity=30)
        with self.assertRaises(CommandError):
            initialize(self.edition, self.owner)
        self.assertEqual(TimetableEntry.objects.filter(edition=self.edition).count(), 0)
        self.assertEqual(House.objects.filter(edition=self.edition).count(), 1)
        self.edition.refresh_from_db()
        self.assertEqual(self.edition.housing_age_reference_date, date(2026, 12, 23))

    def test_approved_revisions_and_audience_parallel_slots_publish_without_overlap(self):
        initialize(self.edition,self.owner)
        monday=TimetableEntry.objects.filter(date=date(2026,12,28),timetable_type='activities')
        self.assertEqual(monday.filter(start_time=time(11),gender='female').get().title,'Sisters’ Workshop')
        self.assertEqual(monday.filter(start_time=time(11),gender='male').get().title,'Sports')
        self.assertFalse(monday.filter(description__icontains='Seerah').exists())
        thursday=TimetableEntry.objects.filter(date=date(2026,12,31),timetable_type='activities')
        self.assertEqual(thursday.get(time_label='After Asr').title,'Evening of Gratitude')
        self.assertIn('Campus Challenge',thursday.get(time_label='After Isha').description)
        # Imported activities are not all committee-confirmed: publishing
        # must fail closed until the entire date is explicitly approved.
        with self.assertRaises(ValidationError):
            publish_days(self.owner, monday, True)
        self.assertFalse(monday.filter(status='published').exists())
        monday.update(certainty='confirmed')  # Synthetic committee approval in disposable CI only.
        publish_days(self.owner,monday,True)
        self.assertTrue(monday.filter(status='published').exists())

    def test_superuser_can_release_2026_provisional_programme_without_changing_certainty(self):
        initialize(self.edition, self.owner)
        candidates=TimetableEntry.objects.filter(edition=self.edition, timetable_type='activities')
        self.assertEqual(candidates.count(),153)
        # Historical generic publication must remain fail-closed.
        with self.assertRaises(ValidationError):
            publish_days(self.owner,candidates,True)
        self.assertEqual(publish_days(self.owner,candidates,True,allow_provisional=True),153)
        self.assertEqual(candidates.filter(status='published').count(),153)
        self.assertEqual(candidates.filter(certainty='unspecified').count(),142)
        receipt=DICAdminAuditEvent.objects.filter(action='timetable_published',
            target_type='CampEdition',target_id=str(self.edition.pk)).latest('pk')
        self.assertTrue(receipt.details['owner_authorized_provisional_release'])
        self.assertEqual(receipt.details['remaining_unspecified'],142)

    def test_camper_api_calendar_gates_published_food_and_activities(self):
        from .models import ParticipantPortalGrant
        client, _ = self.login()
        ParticipantPortalGrant.objects.update(expires_at=datetime(2027,1,2,tzinfo=utc.utc))
        food = TimetableEntry.objects.create(
            edition=self.edition, date=date(2026,12,23), day_number=1,
            timetable_type='food', meal='lunch', description='Officials lunch',
            time_label='Lunch', certainty='confirmed', modified_by=self.owner)
        activity = TimetableEntry.objects.create(
            edition=self.edition, date=date(2026,12,23), day_number=1,
            timetable_type='activities', description='Arrival registration',
            time_label='17:00-18:30', certainty='confirmed', modified_by=self.owner)
        self.assertEqual(publish_days(self.owner, TimetableEntry.objects.filter(pk=food.pk), True), 1)
        self.assertEqual(publish_days(self.owner, TimetableEntry.objects.filter(pk=activity.pk), True), 1)
        path=reverse('dic:participant-timetables')
        params={'item_id':self.item.pk, 'type':'food','date':'2026-12-23'}
        # Explicit date parameters must never bypass the pre-camp embargo.
        with patch('dic.timetable_api.timezone.now',
                   return_value=datetime(2026,12,22,22,59,tzinfo=utc.utc)):
            before=client.get(path, params)
            self.assertEqual(before.status_code,200,before.content)
            self.assertEqual(before.json()['entries'],[])
            self.assertEqual(before.json()['state'],'scheduled')
            self.assertFalse(any(d['published'] for d in before.json()['dates']))
        with patch('dic.timetable_api.timezone.now',
                   return_value=datetime(2026,12,22,23,0,tzinfo=utc.utc)):
            opened=client.get(path, params)
            self.assertEqual(opened.status_code,200,opened.content)
            self.assertEqual(opened.json()['entries'][0]['description'],'Officials lunch')
            self.assertIn('no-store', opened['Cache-Control'])
            programme=client.get(path, {
                'item_id':self.item.pk, 'type':'activities'})
            self.assertEqual(programme.json()['entries'][0]['description'],'Arrival registration')
            self.assertEqual(programme.json()['date'],'2026-12-23')
            future=client.get(path, {
                'item_id':self.item.pk, 'type':'food','date':'2026-12-24'})
            self.assertEqual(future.status_code,400)
        with patch('dic.timetable_api.timezone.now',
                   return_value=datetime(2027,1,1,23,0,tzinfo=utc.utc)):
            after=client.get(path, params)
            self.assertEqual(after.status_code,200,after.content)
            self.assertEqual(after.json()['entries'],[])

    def test_camper_housing_refresh_is_optional_and_awaiting_does_not_block_portal(self):
        from django.urls import reverse
        client, _ = self.login()
        with override_settings(DIC_AUTOMATION_ACTOR_ID=0, DAWANA_WEBSITE_ONLY=False):
            refreshed = self.post(client, 'participant-housing-refresh', {})
            self.assertEqual(refreshed.status_code, 200, refreshed.content)
            self.assertEqual(refreshed.json()['housing'], 'awaiting_or_updated')
        visible = client.get(reverse('dic:participant-enrollments'))
        self.assertEqual(visible.status_code, 200, visible.content)
        campers = [person for order in visible.json()['orders']
                   for person in order['participants']]
        self.assertTrue(campers)
        self.assertIn('housing', campers[0])
        self.assertEqual(campers[0]['housing']['status'], 'awaiting')
        self.assertEqual(campers[0]['housing']['message'], 'Awaiting house allocation')

    def test_published_timetable_scoped_to_gender_and_lagos_midnight(self):
        initialize(self.edition,self.owner)
        monday=TimetableEntry.objects.filter(date=date(2026,12,28),timetable_type='activities')
        with self.assertRaises(ValidationError):
            publish_days(self.owner,monday,True)
        monday.update(certainty='confirmed')  # Test-only approval, never production data.
        publish_days(self.owner,monday,True)
        client,_=self.login()
        path=reverse('dic:participant-timetables')
        from .models import ParticipantPortalGrant
        ParticipantPortalGrant.objects.update(expires_at=datetime(2027,1,2,tzinfo=utc.utc))
        with patch('dic.timetable_api.timezone.now',return_value=datetime(2026,12,27,23,5,tzinfo=utc.utc)):
            response=client.get(path,{'item_id':self.item.pk})
        self.assertEqual(response.status_code,200,response.content)
        self.assertEqual(response.json()['today'],'2026-12-28')
        self.assertTrue(any(row['title']=='Sports' for row in response.json()['entries']))
        self.assertFalse(any('Sisters' in row['title'] for row in response.json()['entries']))
        foreign=self.unpaid_order.items.first()
        self.assertEqual(client.get(path,{'item_id':foreign.pk}).status_code,403)

    def test_resources_unpublished_and_foreign_objects_are_not_accessible(self):
        client,_=self.login()
        recording=LectureRecording.objects.create(edition=self.edition,title='Private draft',audio='camp-recordings/synthetic.mp3')
        url=reverse('dic:camper-recording',args=['audio',recording.pk])
        self.assertEqual(client.get(url,{'item_id':self.item.pk}).status_code,404)
        response=client.get(reverse('dic:camper-resources'),{'item_id':self.item.pk})
        self.assertEqual(response.json()['recordings'],[])
        self.assertFalse(response.json()['certificate']['available'])
        recording.state='published';recording.save(actor=self.owner)
        self.assertEqual(len(client.get(reverse('dic:camper-resources'),{'item_id':self.item.pk}).json()['recordings']),1)
        recording.state='draft';recording.save(actor=self.owner)
        self.assertEqual(client.get(url,{'item_id':self.item.pk}).status_code,404)
        self.assertEqual(Client().get(url,{'item_id':self.item.pk}).status_code,403)

    def test_2026_certificate_release_requires_exact_final_night_time(self):
        from zoneinfo import ZoneInfo
        from .certificates import release_for
        from rest_framework.exceptions import PermissionDenied
        config=CertificateRelease.objects.create(edition=self.edition)
        config.artwork_sha256='a'*64
        config.name_box=[100,200,640,100];config.reference_box=[100,40,640,50]
        with self.assertRaises(ValidationError):
            config.release_at=datetime(2026,12,31,19,59,tzinfo=utc.utc)
            config.save()
        with self.assertRaises(ValidationError):
            config.release_at=datetime(2027,1,1,10,tzinfo=utc.utc)
            config.save()
        config.release_at=datetime(2026,12,31,20,tzinfo=utc.utc)
        config.enabled=True
        config.save()
        with patch('dic.certificates.approved_artwork',return_value='synthetic-reviewed-artwork'),patch(
                'dic.certificates.timezone.now',return_value=datetime(2026,12,31,19,59,59,tzinfo=utc.utc)):
            with self.assertRaises(PermissionDenied):
                release_for(self.edition)
        with patch('dic.certificates.approved_artwork',return_value='synthetic-reviewed-artwork'),patch(
                'dic.certificates.timezone.now',return_value=datetime(2026,12,31,20,tzinfo=utc.utc)):
            self.assertEqual(release_for(self.edition).pk,config.pk)

    def test_certificate_release_no_early_access_stable_reference_and_names(self):
        from .certificates import issue,release_for
        config=CertificateRelease.objects.create(edition=self.edition)
        client,_=self.login();url=reverse('dic:camper-certificate')
        self.assertEqual(client.get(url,{'item_id':self.item.pk}).status_code,403)
        config.release_at=datetime(2026,12,31,20,tzinfo=utc.utc);config.enabled=True;config.artwork_sha256='a'*64;config.name_box=[100,200,640,100];config.reference_box=[100,40,640,50];config.save()
        from rest_framework.exceptions import PermissionDenied
        with patch('dic.certificates.approved_artwork',return_value='approved'),patch('dic.certificates.timezone.now',return_value=datetime(2026,12,31,21,tzinfo=utc.utc)):
            with self.assertRaises(PermissionDenied):issue(self.item)
        self.assertEqual(ParticipationCertificate.objects.count(),0)
        CampCheckIn.objects.create(edition=self.edition,participant=self.item.participant,checked_in_by=self.owner)

        with patch('dic.certificates.approved_artwork',return_value='approved'),patch('dic.certificates.timezone.now',return_value=datetime(2026,12,31,21,tzinfo=utc.utc)):
            first=issue(self.item);second=issue(self.item)
            self.assertEqual(first.reference,second.reference)
            self.assertEqual(first.participant_name,self.item.participant.full_name)
            first.revoked_at=datetime.now(utc.utc);first.save()
            from rest_framework.exceptions import PermissionDenied
            with self.assertRaises(PermissionDenied):issue(self.item)
        self.assertEqual(ParticipationCertificate.objects.count(),1)


    def test_certificate_resources_require_confirmed_physical_check_in(self):
        from .certificates import confirmed_camp_arrival
        config=CertificateRelease.objects.create(edition=self.edition)
        config.release_at=datetime(2026,12,31,20,tzinfo=utc.utc)
        config.enabled=True;config.artwork_sha256='a'*64
        config.name_box=[100,200,640,100];config.reference_box=[100,40,640,50]
        config.save()
        client,_=self.login();url=reverse('dic:camper-resources')
        from .models import ParticipantPortalGrant
        # Keep the synthetic session valid at both the real test clock and
        # the historical release clock used below. This tests check-in, not
        # expiry of an unrelated authentication grant.
        ParticipantPortalGrant.objects.update(expires_at=max(
            datetime.now(utc.utc) + timedelta(days=1), datetime(2027,1,2,tzinfo=utc.utc)))
        self.assertFalse(confirmed_camp_arrival(self.item))
        with patch('dic.certificates.release_for', return_value=config):
            before=client.get(url,{'item_id':self.item.pk})
        self.assertEqual(before.status_code,200)
        self.assertEqual(before.json()['certificate']['state'],'awaiting_check_in')
        self.assertFalse(before.json()['certificate']['available'])
        self.assertIsNone(before.json()['certificate']['url'])
        self.assertEqual(ParticipationCertificate.objects.count(),0)
        CampCheckIn.objects.create(edition=self.edition,participant=self.item.participant,checked_in_by=self.owner)
        self.assertTrue(confirmed_camp_arrival(self.item))
        with patch('dic.certificates.approved_artwork',return_value='approved'),patch('dic.certificates.timezone.now',return_value=datetime(2026,12,31,21,tzinfo=utc.utc)):
            available=client.get(url,{'item_id':self.item.pk})
        self.assertTrue(available.json()['certificate']['available'])
        self.assertEqual(available.json()['certificate']['state'],'released')
        self.assertEqual(ParticipationCertificate.objects.count(),0)


    def test_certificate_download_pdf_uses_authoritative_name_and_stable_reference(self):
        from PIL import Image
        import fitz
        config=CertificateRelease.objects.create(edition=self.edition)
        config.release_at=datetime(2026,12,31,20,tzinfo=utc.utc);config.enabled=True
        config.artwork_sha256='a'*64
        config.name_box=[75,170,690,110];config.reference_box=[115,45,600,55]
        config.save()
        CampCheckIn.objects.create(
            edition=self.edition, participant=self.item.participant, checked_in_by=self.owner)
        client,_=self.login();url=reverse('dic:camper-certificate')
        from .models import ParticipantPortalGrant
        ParticipantPortalGrant.objects.update(expires_at=datetime(2027,1,2,tzinfo=utc.utc))
        # Only synthetic artwork in a disposable test; never a production template.
        with tempfile.TemporaryDirectory() as folder:
            art=Path(folder)/'synthetic-test-only.png'
            Image.new('RGB',(1684,1190),'white').save(art)
            with patch('dic.certificates.approved_artwork',return_value=str(art)),patch(
                'dic.certificates.timezone.now',return_value=datetime(2026,12,31,21,tzinfo=utc.utc)):
                response=client.get(url, {'item_id':self.item.pk})
                self.assertEqual(response.status_code,200,response.content[:200])
                self.assertEqual(response['Content-Type'],'application/pdf')
                self.assertIn('attachment',response['Content-Disposition'])
                document=fitz.open(stream=response.content,filetype='pdf')
                self.assertEqual(document.page_count,1)
                actual=document[0].get_text()
                self.assertIn(self.item.participant.full_name, actual)
                certificate=ParticipationCertificate.objects.get(
                    edition=self.edition,participant=self.item.participant)
                self.assertIn(str(certificate.reference),actual)
                second=client.get(url,{'item_id':self.item.pk})
                self.assertEqual(second.status_code,200)
                self.assertEqual(ParticipationCertificate.objects.count(),1)
                certificate.revoked_at=datetime.now(utc.utc)
                certificate.save(update_fields=['revoked_at'])
                blocked=client.get(url,{'item_id':self.item.pk})
                self.assertEqual(blocked.status_code,403)

    def test_2026_certificate_verified_artwork_configuration_is_safe_by_default(self):
        from dic.management.commands.configure_dic2026_certificate import (
            ARTWORK_NAME, ARTWORK_SHA256, RELEASE_LAGOS,
            PAGE_WIDTH, PAGE_HEIGHT, NAME_BOX, REFERENCE_BOX, AUTHORITIES,
        )
        from zoneinfo import ZoneInfo
        self.assertEqual(ARTWORK_NAME, 'DIC_2026_certificate_approved_artwork.jpg')
        self.assertEqual(len(ARTWORK_SHA256), 64)
        self.assertEqual(RELEASE_LAGOS, datetime(2026, 12, 31, 21, 0, tzinfo=ZoneInfo('Africa/Lagos')))
        self.assertEqual((PAGE_WIDTH, PAGE_HEIGHT), (842, 651))
        self.assertLessEqual(NAME_BOX[0] + NAME_BOX[2], PAGE_WIDTH)
        self.assertLessEqual(REFERENCE_BOX[1] + REFERENCE_BOX[3], PAGE_HEIGHT)
        self.assertEqual(AUTHORITIES[0][0], 'Shaykh AbdulHakeem Yuusuf Olomoda')
        self.assertEqual(AUTHORITIES[1][0], 'Brother Abdullah Salman Akinola')

    def test_approved_certificate_name_box_keeps_long_two_line_names_below_heading(self):
        from dic.certificates import fitted_lines
        from dic.management.commands.configure_dic2026_certificate import NAME_BOX
        self.assertEqual(NAME_BOX, [151, 281, 540, 54])
        name = ('SHEIKH MUHAMMAD ABDULRAHMAN ABDULLAH '
                'AL-MUSTAFA IBRAHIM AHMAD')
        size, lines = fitted_lines(name, 'Helvetica', NAME_BOX[2], NAME_BOX[3])
        self.assertEqual(len(lines), 2)
        self.assertLessEqual(size, 19)
        self.assertGreaterEqual(size, 16)
        self.assertLessEqual(len(lines)*size*1.25, NAME_BOX[3])

    def test_certificate_artwork_missing_blocks_release_and_long_names_fit_legibly(self):
        from .certificates import approved_artwork,fitted_lines
        config=CertificateRelease.objects.create(edition=self.edition)
        with self.assertRaises(ValidationError):approved_artwork(config)
        size,lines=fitted_lines('A very long participant name with many authoritative components','Helvetica',600,120)
        self.assertGreaterEqual(size,16);self.assertLessEqual(len(lines)*size*1.25,120)

    def test_staff_roles_actual_login_permitted_and_forbidden_endpoints(self):
        call_command('initialize_dic_committee_roles',apply=True,approved_by=self.owner.username)
        from django.contrib.auth.models import Group
        officer=get_user_model().objects.create_user('committee-checkin',password='synthetic-pass',is_staff=True)
        officer.groups.add(Group.objects.get(name='DIC Check-in Officers'))
        client=Client(enforce_csrf_checks=True)
        token=client.get(reverse('dic:operations-csrf')).json()['csrfToken']
        response=client.post(reverse('dic:operations-login'),{'username':officer.username,'password':'synthetic-pass'},content_type='application/json',HTTP_X_CSRFTOKEN=token)
        self.assertEqual(response.status_code,200,response.content)
        self.assertEqual(client.get(reverse('dic:operations-check-in')).status_code,200)
        self.assertEqual(client.get(reverse('dic:operations-finance')).status_code,403)
        officer.is_active=False;officer.save(update_fields=['is_active'])
        self.assertEqual(client.get(reverse('dic:operations-check-in')).status_code,403)

    def test_r2_path_traversal_and_configuration_are_rejected_without_network(self):
        from .recording_storage import safe_key
        from .storage_configuration import production_storage
        from types import SimpleNamespace
        from django.core.exceptions import ImproperlyConfigured
        for key in ('../secret','/absolute','a/../secret','a'+chr(92)+'b','a'+chr(0)+'b','C:secret'):
            with self.assertRaises(ValidationError):safe_key(key)
            with self.assertRaises(ValidationError):
                CertificateRelease(edition=self.edition,artwork=key+'.png').full_clean()
        with self.assertRaises(ImproperlyConfigured):production_storage(SimpleNamespace(),'media')

    def test_recording_stream_and_download_require_current_publication(self):
        import wave
        with tempfile.TemporaryDirectory() as root,override_settings(DEBUG=True,DIC_MEMORY_STORAGE='local',DIC_MEMORY_LOCAL_ROOT=root):
            folder=Path(root)/'camp-recordings';folder.mkdir()
            with wave.open(str(folder/'test.wav'),'wb') as audio:
                audio.setnchannels(1);audio.setsampwidth(2);audio.setframerate(8000);audio.writeframes(b'\x00\x00'*800)
            row=LectureRecording.objects.create(edition=self.edition,title='Approved audio',audio='camp-recordings/test.wav')
            row.state='published';row.save(actor=self.owner)
            client,_=self.login();url=reverse('dic:camper-recording',args=['audio',row.pk])
            response=client.get(url,{'item_id':self.item.pk,'download':'1'})
            self.assertEqual(response.status_code,200)
            self.assertIn('attachment',response['Content-Disposition'])
            self.assertTrue(b''.join(response.streaming_content).startswith(b'RIFF'))
            row.state='draft';row.save(actor=self.owner)
            self.assertEqual(client.get(url,{'item_id':self.item.pk}).status_code,404)

    def test_foundation_studio_operator_can_edit_and_publish_without_second_reviewer(self):
        # Role creation is explicit; no existing account is enrolled automatically.
        call_command('initialize_dic_committee_roles', apply=True, approved_by=self.owner.username)
        from django.contrib.auth.models import Group
        media = get_user_model().objects.create_user(
            'foundation-studio-operator', password='synthetic', is_staff=True)
        media.groups.add(Group.objects.get(name='DAWANA Media Studio Personnel'))
        self.assertTrue(media.has_perm('dic.add_campphotograph'))
        self.assertTrue(media.has_perm('dic.publish_campphotograph'))
        self.assertTrue(media.has_perm('dic.add_campflyer'))
        self.assertTrue(media.has_perm('dic.publish_campflyer'))
        self.assertTrue(media.has_perm('dic.add_promovideo'))
        self.assertTrue(media.has_perm('dic.publish_promovideo'))
        self.assertTrue(media.has_perm('dic.add_lecturerecording'))
        self.assertTrue(media.has_perm('dic.publish_lecturerecording'))
        self.assertFalse(media.is_superuser)
        self.assertFalse(media.has_perm('dic.can_view_dic_finance'))
        self.assertFalse(media.has_perm('dic.delete_registrationorder'))
        item = LectureRecording.objects.create(
            edition=self.edition, title='Synthetic Studio audio',
            audio='camp-recordings/synthetic.mp3')
        item.state = 'published'
        item.save(actor=media)
        self.assertEqual(item.state, 'published')
        self.assertEqual(item.published_by_id, media.pk)

    def test_media_editor_admin_forms_render_without_private_object_urls(self):
        call_command('initialize_dic_committee_roles',apply=True,approved_by=self.owner.username)
        from django.contrib.auth.models import Group
        editor=get_user_model().objects.create_user('media-editor',password='synthetic',is_staff=True)
        editor.groups.add(Group.objects.get(name='DIC Media Editors'))
        row=LectureRecording.objects.create(edition=self.edition,title='Draft preview',audio='camp-recordings/test.mp3')
        self.client.force_login(editor)
        response=self.client.get(reverse('admin:dic_lecturerecording_change',args=[row.pk]))
        self.assertEqual(response.status_code,200)
        self.assertNotIn('r2.cloudflarestorage.com',response.content.decode())
        row.state='published'
        with self.assertRaises(ValidationError):row.save(actor=editor)

    def test_email_signin_is_explicit_verified_and_never_links_shared_contact_accounts(self):
        from .models import PortalAccount,PortalAccountBooking
        user=get_user_model().objects.create_user('verified-camper',password='synthetic')
        account=PortalAccount.objects.create(user=user,username_key=user.username,contact_channel='identity',contact_digest='a'*64)
        PortalAccountBooking.objects.create(account=account,order=self.paid_order)
        client,_=self.login()
        response=self.post(client,'portal-email-verify',{'email':self.paid_order.primary_registrant.email,'password':'synthetic'})
        self.assertEqual(response.status_code,200,response.content)
        from .portal_accounts import password_account
        self.assertEqual(password_account(self.paid_order.primary_registrant.email,'synthetic').pk,account.pk)
        self.assertEqual(PortalAccountBooking.objects.count(),1)

    def test_certificate_renderer_personalizes_test_fixture_without_shipping_artwork(self):
        # This blank in-memory QA fixture is never stored at the approved artwork path.
        from PIL import Image
        from .certificates import render_certificate
        from types import SimpleNamespace
        with tempfile.TemporaryDirectory() as folder:
            path=Path(folder)/'synthetic-test-only.png';Image.new('RGB',(842,595),'white').save(path)
            config=SimpleNamespace(page_width=842,page_height=595,name_box=[100,220,640,120],reference_box=[100,60,640,50])
            record=SimpleNamespace(reference='synthetic-reference',participant_name='Amina Adéwálé Long Authoritative Participant Name',edition=self.edition)
            with patch('dic.certificates.approved_artwork',return_value=str(path)):
                payload=render_certificate(record,config)
            from pypdf import PdfReader
            text=PdfReader(io.BytesIO(payload)).pages[0].extract_text()
            self.assertIn('Adéwálé',text);self.assertIn('synthetic-reference',text)

    def test_label_rename_preserves_stable_ids_and_existing_approval(self):
        from .allocation import allocation_configuration_fingerprint
        from .management.commands.rename_dic2026_houses import OLD
        initialize(self.edition, self.owner)
        for name,(old,arabic) in OLD.items():
            house=House.objects.get(edition=self.edition,name=name)
            notes=house.eligibility_notes.split('\\\\n')
            notes[0]='Arabic: '+arabic
            House.objects.filter(pk=house.pk).update(name=old,eligibility_notes='\\\\n'.join(notes))
        self.edition.refresh_from_db()
        self.edition.allocation_strategy='balanced'
        from django.utils import timezone
        self.edition.allocation_strategy_approved_at=timezone.now()
        self.edition.allocation_strategy_approved_by=self.owner
        self.edition.allocation_strategy_approval_note='Synthetic approved policy'
        self.edition.allocation_approved_configuration=allocation_configuration_fingerprint(self.edition)
        self.edition.save()
        before=list(House.objects.filter(edition=self.edition).order_by('pk').values_list('pk','canonical_key','capacity','gender','badge_colour'))
        call_command('rename_dic2026_houses',stdout=io.StringIO())
        self.assertEqual(House.objects.filter(edition=self.edition,name__in=[v[0] for v in OLD.values()]).count(),3)
        call_command('rename_dic2026_houses',apply=True,stdout=io.StringIO())
        self.edition.refresh_from_db()
        self.assertEqual(self.edition.allocation_approved_configuration,allocation_configuration_fingerprint(self.edition))
        self.assertEqual(self.edition.allocation_strategy_approved_by_id,self.owner.pk)
        self.assertEqual(before,list(House.objects.filter(edition=self.edition).order_by('pk').values_list('pk','canonical_key','capacity','gender','badge_colour')))
        self.assertEqual(House.objects.filter(edition=self.edition,name__in=OLD).count(),3)
        call_command('rename_dic2026_houses',apply=True,stdout=io.StringIO())
        self.assertEqual(DICAdminAuditEvent.objects.filter(action='dic2026_house_labels_renamed').count(),1)
        self.assertEqual(initialize(self.edition,self.owner),0)

    def test_house_rename_admin_requires_superuser_and_csrf_and_is_read_only_on_get(self):
        from .allocation import allocation_configuration_fingerprint
        from .management.commands.rename_dic2026_houses import OLD
        initialize(self.edition, self.owner)
        for name,(old,arabic) in OLD.items():
            h=House.objects.get(edition=self.edition,name=name)
            notes=h.eligibility_notes.split('\\\\n')
            notes[0]='Arabic: '+arabic
            House.objects.filter(pk=h.pk).update(name=old,eligibility_notes='\\\\n'.join(notes))
        self.edition.refresh_from_db()
        self.edition.allocation_approved_configuration=allocation_configuration_fingerprint(self.edition)
        self.edition.save(update_fields=['allocation_approved_configuration'])
        url=reverse('admin:dic_house_rename_dic2026')
        staff=get_user_model().objects.create_user(username='rename-staff',password='synthetic',is_staff=True)
        client=Client(enforce_csrf_checks=True)
        client.force_login(staff)
        self.assertEqual(client.get(url).status_code,403)
        client.force_login(self.owner)
        self.assertContains(client.get(url),'Confirm and Apply')
        self.assertEqual(House.objects.filter(edition=self.edition,name__in=[v[0] for v in OLD.values()]).count(),3)
        self.assertEqual(client.post(url,{'confirm':'rename-dic2026'}).status_code,403)
        token=client.cookies['csrftoken'].value
        self.assertContains(client.post(url,{'confirm':'wrong','csrfmiddlewaretoken':token}),'Explicit confirmation is required')
        self.assertContains(client.post(url,{'confirm':'rename-dic2026','csrfmiddlewaretoken':token}),'House names updated')
        self.assertEqual(House.objects.filter(edition=self.edition,name__in=OLD).count(),3)
        self.assertEqual(DICAdminAuditEvent.objects.get(action='dic2026_house_labels_renamed').actor_id,self.owner.pk)
        self.assertNotContains(client.get(url),'Confirm and Apply')
        self.assertContains(client.post(url,{'confirm':'rename-dic2026','csrfmiddlewaretoken':token}),'Already updated')
        self.assertEqual(DICAdminAuditEvent.objects.filter(action='dic2026_house_labels_renamed').count(),1)
