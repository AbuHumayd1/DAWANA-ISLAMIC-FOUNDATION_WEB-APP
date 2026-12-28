"""Population-scaled Operations API regression fixture (synthetic, isolated database)."""
import time
import uuid
from datetime import date, timedelta
from decimal import Decimal
from statistics import median
from django.conf import settings
from django.contrib.auth import get_user_model
from django.contrib.auth.models import Permission
from django.db import connection
from django.test import TestCase
from django.urls import reverse
from django.utils import timezone
from .models import (CampEdition, RegistrationCategory, PrimaryRegistrant, Participant,
    RegistrationOrder, RegistrationOrderItem, RegistrationOrderPriceRevision, RegistrationOrderPriceItem,
    PaymentAttempt, House, HouseAllocation, CampEnrollment, CampCheckIn, HouseScoreTransaction,
    AcademicAssignment, AcademicClass)


class OperationsPopulationPerformanceTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        today = timezone.localdate()
        cls.operator = get_user_model().objects.create_user(username='performance-official', is_staff=True)
        cls.operator.user_permissions.add(*Permission.objects.filter(content_type__app_label='dic', codename__in=[
            'can_view_dic_operations', 'view_registrationorder', 'view_participant',
            'view_houseallocation', 'can_view_dic_finance', 'manage_dic_classes',
            'can_check_in_dic_participants', 'can_view_dic_scores',
            'can_view_dic_audit', 'can_manage_registration_access', 'delete_registrationorder',
            'can_view_dic_ids', 'can_manage_dic_ids', 'can_review_dic_enrollment_sources',
            'can_export_dic_reports', 'view_timetableentry', 'manage_dic_announcements', 'view_house',
        ]))
        cls.operator.user_permissions.add(*Permission.objects.filter(content_type__app_label='dic_finance', codename='can_view_details_finance'))
        cls.edition = CampEdition.objects.create(name='Synthetic performance camp', year=2097,
            camp_start_date=today+timedelta(days=30), camp_end_date=today+timedelta(days=36), is_active=True)
        cls.category = RegistrationCategory.objects.create(edition=cls.edition, name='Category', fee_ngn=Decimal('125.00'))
        cls.houses = [House.objects.create(edition=cls.edition, name=f'Synthetic house {n:02d}', gender='male', capacity=25) for n in range(20)]
        cls.academic_class = AcademicClass.objects.create(edition=cls.edition, name='Synthetic class')

    def populate(self, start, end):
        nums = range(start, end)
        guardian = PrimaryRegistrant.objects.create(full_name='Synthetic Guardian', email=f'guardian-{start}@example.test', phone='+2348000000000')
        participants = Participant.objects.bulk_create([Participant(
            full_name=f'Synthetic Camper {i:04d}', address='Synthetic only', phone='+2348000000000',
            email=f'camp-{i}@example.test', date_of_birth=date(2011,1,1), sex='Male',
            academic_status='Secondary Student', occupation='None', marital_status='Single') for i in nums])
        orders = RegistrationOrder.objects.bulk_create([RegistrationOrder(
            edition=self.edition, primary_registrant=guardian,
            status='confirmed' if i % 2 == 0 else 'submitted', payment_status='paid' if i % 2 == 0 else 'pending',
            idempotency_key_digest=f'idem-{i}', request_fingerprint=f'fingerprint-{i}', access_token_digest=f'token-{i}') for i in nums])
        items = RegistrationOrderItem.objects.bulk_create([RegistrationOrderItem(order=o, participant=p,
            category=self.category, category_name_snapshot=self.category.name, fee_snapshot_ngn=self.category.fee_ngn,
            participant_snapshot={'synthetic':True}) for o,p in zip(orders,participants)])
        now = timezone.now()
        revisions = RegistrationOrderPriceRevision.objects.bulk_create([RegistrationOrderPriceRevision(
            order=o, revision_number=1, total_amount_ngn=Decimal('125.00'), accepted_at=now) for o in orders])
        RegistrationOrderPriceItem.objects.bulk_create([RegistrationOrderPriceItem(revision=r, order_item=i,
            category_name_snapshot=self.category.name, regular_fee_snapshot_ngn=self.category.fee_ngn,
            fee_snapshot_ngn=self.category.fee_ngn, price_type='regular') for r,i in zip(revisions,items)])
        for o,r in zip(orders,revisions):
            o.current_price_revision_id=r.pk
        RegistrationOrder.objects.bulk_update(orders, ['current_price_revision'])
        PaymentAttempt.objects.bulk_create([PaymentAttempt(order=o, price_revision=r,
            reference=f'PERF-{n}', provider_mode=settings.PAYSTACK_MODE, amount_kobo=12500,
            status='successful' if n%2==0 else 'pending',
            provider_transaction_id=f'perf-txn-{n}' if n%2==0 else None,
            provider_reported_amount_kobo=12500 if n%2==0 else None,
            provider_status='success' if n%2==0 else '',
            provider_reported_currency='NGN' if n%2==0 else '',
            provider_paid_at=now if n%2==0 else None, verified_at=now if n%2==0 else None)
            for n,o,r in zip(nums,orders,revisions)])
        CampEnrollment.objects.bulk_create([CampEnrollment(edition=self.edition, participant=p, source_item=i,
            participant_number=f'PERF-{n:05d}') for n,p,i in zip(nums,participants,items) if n%2==0])
        HouseAllocation.objects.bulk_create([HouseAllocation(edition=self.edition, participant=p, house=self.houses[(n//2)%20],
            allocated_by=self.operator) for n,p in zip(nums,participants) if n%2==0])
        AcademicAssignment.objects.bulk_create([AcademicAssignment(edition=self.edition, participant=p,
            academic_class=self.academic_class, modified_by=self.operator) for n,p in zip(nums,participants) if n%2==0])
        CampCheckIn.objects.bulk_create([CampCheckIn(edition=self.edition, participant=p, checked_in_by=self.operator)
            for n,p in zip(nums,participants) if n%4==0])
        HouseScoreTransaction.objects.bulk_create([HouseScoreTransaction(edition=self.edition, house=self.houses[(n//2)%20],
            entry_type='award', points=1, activity='Synthetic score', created_by=self.operator,
            request_id=uuid.uuid4()) for n in nums if n%2==0])

    def test_real_operations_reads_bound_query_counts_across_populations(self):
        self.client.force_login(self.operator)
        # Probe endpoints through authenticating Django middleware, not mocks.
        endpoints = (
            ('overview','operations-dashboard',{},50),
            ('version','operations-dashboard',{'summary':1},20),
            ('registrations','operations-registrations',{'page_size':100},45),
            ('participants','operations-participants',{'page_size':100},30),
            ('payments','operations-payments',{'page_size':100},30),
            ('houses','operations-houses',{'page_size':100},35),
            ('check-in','operations-check-in',{},35),
            ('arrival-monitor','operations-arrival-monitor',{},35),
            ('campsite','operations-campsite',{},45),
            ('headcount','operations-headcount',{},25),
            ('headcount-summary','operations-headcount',{'summary':1},15),
            ('classes','operations-classes',{},20),
            ('class-assignments','operations-class-assignments',{},25),
            ('scoring','operations-scoring',{},35),
            ('finance','operations-finance',{},40),
            ('finance-summary','operations-finance',{'summary':1},25),
            ('ids','operations-enrollments',{'page_size':100},40),
            ('id-printing','id-printing',{},30),
            ('reporting','operations-reporting',{'domain':'registration'},65),
            ('timetables','operations-timetables',{},20),
            ('announcements','operations-announcements',{},20),
            ('filters','operations-filters',{},20),
            ('activity','operations-activity',{},25),
        )
        baseline = {}
        last=0
        for n in (100,500,1000):
            self.populate(last,n)
            last=n
            for label,name,params,cap in endpoints:
                with self.subTest(participants=n, endpoint=label):
                    url=reverse('dic:'+name)
                    durations, counts, query_times = [], [], []
                    for _ in range(3):
                        measurements = [0, 0.0]
                        def meter(execute, sql, params, many, context):
                            started = time.perf_counter()
                            try:
                                return execute(sql, params, many, context)
                            finally:
                                measurements[0] += 1
                                measurements[1] += (time.perf_counter() - started)*1000
                        started=time.perf_counter()
                        with connection.execute_wrapper(meter):
                            response=self.client.get(url,{'edition':self.edition.pk,**params})
                        durations.append((time.perf_counter()-started)*1000)
                        counts.append(measurements[0])
                        query_times.append(measurements[1])
                        self.assertEqual(response.status_code,200,response.content[:300])
                    count=max(counts)
                    print(f'OPS_PERF n={n} endpoint={label} queries={count} median_ms={median(durations):.2f} sql_ms={median(query_times):.2f}',flush=True)
                    if n==100:
                        baseline[label]=count
                    self.assertLessEqual(count,cap)
                    self.assertLessEqual(count,baseline[label]+6)
                    payload=response.json()
                    if label=='overview':
                        self.assertEqual(payload['metrics']['participants'],n)
                        self.assertEqual(payload['metrics']['confirmed_participants'],n//2)
                        self.assertEqual(payload['metrics']['verified_paid_orders'],n//2)
                        self.assertEqual(payload['metrics']['verified_paid_participants'],n//2)
                    elif label in ('registrations','participants','payments'):
                        self.assertEqual(payload['count'],n)
                    elif label in ('headcount','headcount-summary'):
                        self.assertEqual(payload['registered'],n//4)
                    elif label=='check-in':
                        self.assertEqual(payload['count'],n//2)
                    elif label=='houses':
                        self.assertEqual(sum(h['allocated_count'] for h in payload['houses']),n//2)
                        self.assertEqual(payload['eligible_unallocated'],0)
                    elif label in ('finance', 'finance-summary'):
                        self.assertEqual(payload['summary']['registration_revenue_kobo'], n//2*12500)
                        self.assertEqual(payload['summary']['available_balance_kobo'], n//2*12500)
                        if label == 'finance-summary':
                            self.assertEqual(set(payload), {'summary'})
                    elif label=='ids':
                        self.assertEqual(payload['count'], n//2)
                    elif label=='id-printing':
                        self.assertEqual(payload['results'], [])
                    elif label=='class-assignments':
                        self.assertEqual(payload['count'],n)
                    elif label=='reporting':
                        metrics={metric['label']:metric['value'] for metric in payload['metrics']}
                        self.assertEqual(metrics['Registered participants'], n)
                        self.assertEqual(metrics['Bookings'], n)
                        self.assertEqual(metrics['Trusted paid bookings'], n//2)
                        self.assertEqual(metrics['Duplicate participant sources'], 0)
                        self.assertEqual(metrics['Verified payment conversion'], 50.0)

    def test_finance_workspace_reuses_first_pages_and_compact_transport(self):
        self.client.force_login(self.operator)
        url=reverse('dic:operations-finance')
        previous=0
        baseline_count=None
        for n in (100,500,1000):
            self.populate(previous,n)
            previous=n
            results={}
            for label, params in [('legacy',{}),('workspace',{'workspace':1}),('compact',{'compact':1})]:
                times=[]; counts=[]; sqls=[]
                for _ in range(3):
                    query_count=[0,0.0]
                    def meter(execute, sql, params, many, context):
                        started=time.perf_counter()
                        try:
                            return execute(sql,params,many,context)
                        finally:
                            query_count[0]+=1
                            query_count[1]+=(time.perf_counter()-started)*1000
                    start=time.perf_counter()
                    with connection.execute_wrapper(meter):
                        response=self.client.get(url,{'edition':self.edition.pk,**params})
                    times.append((time.perf_counter()-start)*1000)
                    counts.append(query_count[0]); sqls.append(query_count[1])
                    self.assertEqual(response.status_code,200,response.content[:300])
                results[label]=(response.json(),len(response.content),max(counts))
                print(f'FINANCE_WORKSPACE n={n} mode={label} bytes={len(response.content)} queries={max(counts)} median_ms={median(times):.2f} sql_ms={median(sqls):.2f}',flush=True)
            legacy,old_bytes,old_count=results['legacy']
            workspace,new_bytes,new_count=results['workspace']
            compact,compact_bytes,_=results['compact']
            self.assertEqual(workspace['summary'],legacy['summary'])
            page=workspace['workspace_pages']['all']
            self.assertEqual([workspace['transaction_index'][key] for key in page['keys']],legacy['transactions'])
            self.assertEqual(page['count'],n)
            self.assertEqual(compact['transactions'],legacy['transactions'])
            self.assertEqual(workspace['workspace_pages']['registration']['count'],n)
            self.assertEqual(workspace['workspace_pages']['income']['count'],0)
            self.assertLess(new_bytes,old_bytes)
            self.assertLess(compact_bytes,old_bytes)
            self.assertLessEqual(new_count,old_count)
            self.assertLessEqual(new_count,35)
            if baseline_count is None:
                baseline_count=new_count
            self.assertLessEqual(new_count,baseline_count+3)

    def test_scaling_issued_printing_directory_query_counts(self):
        from .models import DigitalIDIssue
        from .identity_tokens import new_token
        self.client.force_login(self.operator)
        self.edition.housing_age_reference_date = self.edition.camp_start_date
        self.edition.save(update_fields=['housing_age_reference_date'])
        for house in self.houses:
            house.badge_colour = '#123456'
            house.save(update_fields=['badge_colour'])
        previous, issued, first_count = 0, set(), None
        for n in (100, 500, 1000):
            with self.subTest(participants=n):
                self.populate(previous, n)
                previous = n
                issues = []
                for enrollment in CampEnrollment.objects.filter(edition=self.edition).exclude(pk__in=issued):
                    digest, secret = new_token()
                    issues.append(DigitalIDIssue(enrollment=enrollment, version=1, issued_by=self.operator,
                        expires_at=timezone.now()+timedelta(days=30), verification_digest=digest,
                        verification_secret=secret))
                    issued.add(enrollment.pk)
                # Synthetic fixture only. The authorization/issuance/export
                # controls are independently exercised in PrintingTests.
                DigitalIDIssue.objects.bulk_create(issues)
                durations, counts = [], []
                for _ in range(3):
                    measured = [0]
                    def meter(execute, sql, params, many, context):
                        measured[0] += 1
                        return execute(sql, params, many, context)
                    started = time.perf_counter()
                    with connection.execute_wrapper(meter):
                        response = self.client.get(reverse('dic:id-printing'))
                    durations.append((time.perf_counter()-started)*1000)
                    counts.append(measured[0])
                    self.assertEqual(response.status_code, 200)
                    self.assertIn('no-store', response['Cache-Control'])
                    payload = response.json()
                    self.assertEqual(len(payload['results']), n//2)
                    self.assertEqual({row['id'] for row in payload['results']}, {str(pk) for pk in issued})
                    self.assertTrue(all(row['colour']=='#123456' and not row['printed'] and
                                        not row['exported'] and row['version']==1 for row in payload['results']))
                    self.assertNotIn(issues[0].verification_secret, response.content.decode())
                    self.assertNotIn(issues[0].verification_digest, response.content.decode())
                    self.assertEqual(payload['history'], [])
                count = max(counts)
                if first_count is None:
                    first_count = count
                print(f'ISSUED_PRINT_PERF n={n} issued={len(issued)} queries={count} median_ms={median(durations):.2f}', flush=True)
                self.assertLessEqual(count, 35)
                self.assertLessEqual(count, first_count+6)
                self.assertEqual(DigitalIDIssue.objects.count(), n//2)
