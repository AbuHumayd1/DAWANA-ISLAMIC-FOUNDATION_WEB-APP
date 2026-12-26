"""Synthetic PostgreSQL and authenticated API tests for the direct manual ledger."""
from datetime import date, datetime, timedelta, timezone as dt_timezone
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
from unittest.mock import patch
from uuid import uuid4

from django.contrib.auth import get_user_model
from django.contrib.auth.models import Permission
from django.db import close_old_connections, connection
from django.test import TestCase, TransactionTestCase
from django.urls import reverse
from rest_framework.exceptions import ValidationError

from dic.models import CampEdition, DICAdminAuditEvent, PaymentAttempt, PrimaryRegistrant, RegistrationCategory
from dic.models import RegistrationOrder, RegistrationOrderItem, Participant
from dic.testing_settlement import complete_settlement_fixture
from .models import Category, Entry, ManualRevision, Reconciliation
from .services import command, finance_summary, registration_rows, snapshot


class ManualLedgerTests(TestCase):
    def setUp(self):
        self.edition=CampEdition.objects.create(name='Synthetic Manual Ledger',year=2092,is_active=True,
            camp_start_date=date(2092,12,23),camp_end_date=date(2093,1,1))
        self.actor=self.finance_user('ledger-officer',
            'view_details','record_income','approve','submit_expense','confirm_payment','reconcile','export')
        self.url=reverse('dic:operations-finance')+f'?edition={self.edition.pk}'
        self.client.force_login(self.actor)

    def finance_user(self, username, *perms):
        user=get_user_model().objects.create_user(username=username,is_staff=True)
        user.user_permissions.add(*Permission.objects.filter(content_type__app_label='dic',
            codename__in=['can_view_dic_operations','can_view_dic_finance']))
        user.user_permissions.add(*Permission.objects.filter(content_type__app_label='dic_finance',
            codename__in=[f'can_{p}_finance' for p in perms]))
        return user

    def post(self, **payload):
        return self.client.post(self.url,payload,content_type='application/json')

    def income_data(self, **changes):
        data=dict(action='record_income', request_id=str(uuid4()), amount='100000',
            date='2092-12-23', source_category='donation',payee='Synthetic contributor',
            description='Synthetic private notes')
        data.update(changes)
        return data

    def income(self, **changes):
        payload=self.income_data()
        payload.update(changes)
        response=self.post(**payload)
        self.assertEqual(response.status_code,201,response.content)
        return Entry.objects.get(pk=response.json()['id'])

    def expense_data(self, source=None, **changes):
        data=dict(action='record_expenses',request_id=str(uuid4()),date='2092-12-25',
            funding_income_id=str(source.pk) if source else None,
            items=[dict(title='Food supplies',amount='45000',payee='Synthetic supplier'),
                   dict(title='Transportation',amount='15000',date='2092-12-26'),
                   dict(title='Camp materials',amount='20000',description='Synthetic receipt notes')])
        data.update(changes)
        return data

    def expense_batch(self, source=None, **changes):
        payload=self.expense_data(source,**changes)
        response=self.post(**payload)
        self.assertEqual(response.status_code,201,response.content)
        rows=list(Entry.objects.filter(pk__in=response.json()['ids']).order_by('reference'))
        self.assertEqual(len(rows),len(payload['items']))
        return rows

    def edit_data(self, entry, **changes):
        payload=dict(action='edit_manual',id=str(entry.pk),version=entry.version,
            amount=str(entry.amount_kobo / 100),date=entry.date.isoformat(),title=entry.title,
            payee=entry.payee,description=entry.description,source_category=entry.source_category,
            funding_income_id=str(entry.funding_income_id) if entry.funding_income_id else None)
        payload.update(changes)
        return payload

    def test_received_date_persists_on_create_edit_and_export(self):
        from io import BytesIO
        from pypdf import PdfReader
        from openpyxl import load_workbook
        for invalid in ('', '2026-02-30', '20261220', '2026-W51-7'):
            with self.subTest(invalid=invalid):
                self.assertEqual(self.post(**self.income_data(date=invalid)).status_code,400)
        self.assertEqual(Entry.objects.count(),0)
        self.assertEqual(ManualRevision.objects.count(),0)
        income=self.income(date='2026-12-20',amount='1500.25')
        self.assertEqual(income.date,date(2026,12,20))
        self.assertEqual(ManualRevision.objects.get(entry=income,action='record').after['date'],'2026-12-20')
        response=self.post(**self.edit_data(income,date='2026-12-18'))
        self.assertEqual(response.status_code,201,response.content)
        income.refresh_from_db()
        self.assertEqual(income.date,date(2026,12,18))
        revision=ManualRevision.objects.get(entry=income,action='edit')
        self.assertEqual((revision.before['date'],revision.after['date']),('2026-12-20','2026-12-18'))
        rows=self.client.get(self.url+'&kind=income&date_from=2026-12-18&date_to=2026-12-18').json()
        self.assertEqual(rows['transactions'][0]['date'],'2026-12-18')
        self.assertEqual(rows['summary']['other_income_kobo'],150025)
        excluded=self.client.get(self.url+'&kind=income&date_from=2026-12-20&date_to=2026-12-20').json()
        self.assertEqual(excluded['transactions'],[])
        self.assertEqual(excluded['summary']['other_income_kobo'],0)
        params='&export=summary&date_from=2026-12-18&date_to=2026-12-18'
        response=self.client.get(self.url+params+'&output=pdf')
        self.assertEqual(response.status_code,200,response.content[:100])
        self.assertIn('no-store',response['Cache-Control'])
        text=' '.join(' '.join(page.extract_text() for page in PdfReader(BytesIO(response.content)).pages).split())
        self.assertIn('2026-12-18',text)
        self.assertIn('1,500.25',text)
        response=self.client.get(self.url+params+'&output=xlsx')
        self.assertEqual(response.status_code,200)
        book=load_workbook(BytesIO(response.content))
        self.assertEqual(book['Other income']['A8'].value,'2026-12-18')
        self.assertEqual(book['Other income']['G8'].value,1500.25)
        book.close()
        self.assertEqual(self.post(**self.edit_data(income,date='2026-13-01')).status_code,400)
        self.assertEqual(ManualRevision.objects.filter(entry=income).count(),2)

    def test_workspace_prefetch_first_pages_equal_full_authorized_filters(self):
        income=self.income()
        self.expense_batch(income)
        url=reverse('dic:operations-finance')
        workspace=self.client.get(url+'?bootstrap=1&workspace=1')
        self.assertEqual(workspace.status_code,200,workspace.content)
        data=workspace.json()
        self.assertIn('no-store',workspace['Cache-Control'])
        for kind in ('all','income','expense','registration'):
            full=self.client.get(self.url+'&kind='+kind).json()
            page=data['workspace_pages'][kind]
            self.assertEqual([data['transaction_index'][key] for key in page['keys']],full['transactions'])
            self.assertEqual(page['count'],full['counts']['transactions'])
            self.assertEqual(data['summary'],full['summary'])
        self.assertEqual(len(data['transaction_index']),4)
        self.assertNotIn('entries',data)
        self.assertEqual(self.client.get(self.url+'&workspace=1&q=private').status_code,400)
        summary_user=self.finance_user('workspace-no-details')
        self.client.force_login(summary_user)
        limited=self.client.get(url+'?bootstrap=1&workspace=1').json()
        self.assertEqual(limited['transactions'],[])
        self.assertNotIn('transaction_index',limited)
        self.assertNotIn('workspace_pages',limited)
        self.assertNotIn('Synthetic private notes',str(limited))
        self.client.force_login(get_user_model().objects.create_user(username='workspace-denied',is_staff=True))
        self.assertEqual(self.client.get(url+'?bootstrap=1&workspace=1').status_code,403)

    def test_fast_overview_bootstrap_and_period_summary_match_full_ledger(self):
        income=self.income()
        self.expense_batch(income)
        full_response=self.client.get(self.url)
        bootstrap_response=self.client.get(reverse('dic:operations-finance')+'?bootstrap=1')
        full,bootstrap=full_response.json(),bootstrap_response.json()
        self.assertLess(len(bootstrap_response.content),len(full_response.content))
        print(f'Finance compact bootstrap payload: {len(full_response.content)} → {len(bootstrap_response.content)} bytes (synthetic four-row ledger)')
        self.assertEqual(bootstrap['edition']['id'],self.edition.pk)
        self.assertEqual(bootstrap['summary'],full['summary'])
        self.assertEqual(bootstrap['transactions'],full['transactions'][:5])
        self.assertNotIn('payments',bootstrap)
        self.assertNotIn('budget_history',bootstrap)
        self.assertTrue(bootstrap['transactions'][0]['can_delete'])
        for dates in ('','&date_from=2092-12-24&date_to=2092-12-25'):
            full_period=self.client.get(self.url+dates).json()
            preview=self.client.get(self.url+'&report_summary=1'+dates).json()
            self.assertEqual(preview,{'summary':full_period['summary']})
        summary_user=self.finance_user('preview-no-export','view_details')
        self.client.force_login(summary_user)
        self.assertEqual(self.client.get(self.url+'&report_summary=1').status_code,403)
        limited=self.finance_user('bootstrap-summary-only')
        self.client.force_login(limited)
        self.assertEqual(self.client.get(reverse('dic:operations-finance')+'?bootstrap=1').json()['transactions'],[])

    def test_final_record_batch_and_read_projection_across_accounts(self):
        income=self.income()
        self.assertEqual(income.status,'approved')
        self.assertEqual(income.created_by_id,self.actor.pk)
        self.assertFalse(income.approved_by)
        self.assertEqual(income.evidence,'')
        rows=self.expense_batch(income)
        self.assertEqual({row.status for row in rows},{'paid'})
        self.assertEqual({row.funding_income_id for row in rows},{income.pk})
        self.assertEqual(ManualRevision.objects.count(),4)
        data=self.client.get(self.url).json()
        self.assertEqual(data['summary'],finance_summary(self.edition))
        self.assertEqual(data['summary']['other_income_kobo'],10000000)
        self.assertEqual(data['summary']['expenditure_kobo'],8000000)
        self.assertEqual(data['summary']['total_income_kobo'],10000000)
        self.assertEqual(data['summary']['available_balance_kobo'],2000000)
        self.assertEqual(len(data['transactions']),4)
        self.assertTrue(all(row['can_edit'] and row['can_delete'] for row in data['transactions']))
        funding,=data['income_sources']
        self.assertEqual(funding['allocated_kobo'],8000000)
        self.assertEqual(funding['remaining_kobo'],2000000)
        # Filtering and pagination cannot turn the ledger into a partial sum.
        filtered=self.client.get(self.url+'&q=Food&kind=expense').json()
        self.assertEqual(filtered['summary'],data['summary'])
        self.assertEqual(len(filtered['transactions']),1)
        self.assertEqual(filtered['counts']['transactions'],1)
        second=self.finance_user('reader','view_details','export')
        self.client.force_login(second)
        observed=self.client.get(self.url).json()
        self.assertEqual(observed['summary'],data['summary'])
        self.assertTrue(all(not row['can_edit'] and not row['can_delete'] for row in observed['transactions']))
        summary=self.client.get(self.url+'&summary=1').json()
        self.assertEqual(summary,{'summary':data['summary']})

    def test_retries_reuse_ids_after_later_edit_and_reject_changed_or_other_actor_payload(self):
        payload=self.income_data()
        first=self.post(**payload)
        self.assertEqual(first.status_code,201,first.content)
        self.assertEqual(first.json()['summary']['available_balance_kobo'],10000000)
        self.assertEqual(self.post(**payload).json()['ids'],first.json()['ids'])
        source=Entry.objects.get(pk=first.json()['id'])
        changed=self.post(**self.edit_data(source,amount='120000'))
        self.assertEqual(changed.status_code,201,changed.content)
        self.assertEqual(changed.json()['summary']['available_balance_kobo'],12000000)
        replay=self.post(**payload)
        self.assertEqual(replay.status_code,201,replay.content)
        self.assertEqual(replay.json()['ids'],first.json()['ids'])
        self.assertEqual(replay.json()['summary']['available_balance_kobo'],12000000)
        self.assertEqual(self.post(**dict(payload,amount='50000')).status_code,400)
        self.assertEqual(Entry.objects.count(),1)
        source.refresh_from_db()
        self.assertEqual(source.amount_kobo,12000000)
        expense_payload=self.expense_data(source)
        result=self.post(**expense_payload)
        self.assertEqual(result.status_code,201,result.content)
        self.assertEqual(self.post(**expense_payload).json()['ids'],result.json()['ids'])
        modified=dict(expense_payload,items=[dict(expense_payload['items'][0],amount='5')]+expense_payload['items'][1:])
        self.assertEqual(self.post(**modified).status_code,400)
        other=self.finance_user('recording-retry','view_details','record_income','approve','submit_expense','confirm_payment')
        self.client.force_login(other)
        self.assertEqual(self.post(**expense_payload).status_code,400)
        self.assertEqual(Entry.objects.count(),4)
        self.assertEqual(ManualRevision.objects.count(),5)

    def test_batch_validation_and_overallocation_are_atomic_and_edition_bound(self):
        source=self.income()
        for changes in (
            {'items':[dict(title='Good',amount='250'),dict(title='',amount='1')]},
            {'items':[dict(title='Too much',amount='100000.01')]},
            {'date':'2092-12-22'},
            {'items':[dict(title='Invalid money',amount='1.005')]},
        ):
            with self.subTest(changes=changes):
                self.assertEqual(self.post(**self.expense_data(source,**changes)).status_code,400)
                self.assertEqual(Entry.objects.count(),1)
                self.assertEqual(ManualRevision.objects.count(),1)
        other=CampEdition.objects.create(name='Other synthetic',year=2094,camp_start_date=date(2094,1,1),
            camp_end_date=date(2094,1,2))
        response=self.client.post(reverse('dic:operations-finance')+f'?edition={other.pk}',
            self.expense_data(source),content_type='application/json')
        self.assertEqual(response.status_code,400)
        self.assertEqual(Entry.objects.count(),1)

    def test_edits_delete_audit_and_reassignment_never_double_count(self):
        source=self.income()
        expense,=self.expense_batch(source,items=[dict(title='Food',amount='80000')])
        # Cannot delete or reverse allocated income, shrink its amount below used, or move its date after use.
        self.assertEqual(self.post(action='delete_manual',id=str(source.pk),version=source.version).status_code,400)
        self.assertEqual(self.post(action='reverse',id=str(source.pk),version=source.version,reason='bad').status_code,400)
        self.assertEqual(self.post(**self.edit_data(source,amount='79999')).status_code,400)
        self.assertEqual(self.post(**self.edit_data(source,date='2092-12-26')).status_code,400)
        # Reassign to general funds, then delete the source; expense retained.
        edited=self.post(**self.edit_data(expense,funding_income_id=None,description='New private note'))
        self.assertEqual(edited.status_code,201,edited.content)
        self.assertEqual(self.post(**self.edit_data(expense,amount='90000')).status_code,400)  # stale version
        expense.refresh_from_db()
        self.assertIsNone(expense.funding_income_id)
        self.assertEqual(finance_summary(self.edition)['expenditure_kobo'],8000000)
        deleted=self.post(action='delete_manual',id=str(source.pk),version=source.version)
        self.assertEqual(deleted.status_code,201,deleted.content)
        source.refresh_from_db()
        self.assertEqual(source.status,'reversed')
        self.assertEqual(source.deleted_by_id,self.actor.pk)
        self.assertEqual(source.amount_kobo,10000000)
        self.assertEqual(Entry.objects.count(),2)
        self.assertEqual(finance_summary(self.edition)['available_balance_kobo'],-8000000)
        record=ManualRevision.objects.get(entry=expense,action='edit')
        self.assertEqual(record.before['funding_income_id'],str(source.pk))
        self.assertIsNone(record.after['funding_income_id'])
        self.assertEqual(record.actor_id,self.actor.pk)
        self.assertEqual(record.after['description'],'New private note')
        generic=DICAdminAuditEvent.objects.get(action='finance_manual_edit',target_id=str(expense.pk))
        self.assertNotIn('private note',str(generic.details))
        self.assertEqual(ManualRevision.objects.get(entry=source,action='delete').before['status'],'approved')
        self.assertEqual(self.post(action='delete_manual',id=str(source.pk),version=source.version).status_code,400)

    def test_final_permissions_and_no_private_data_for_summary_only_finance_user(self):
        draft_user=self.finance_user('draft-maker','record_income','submit_expense','view_details')
        summary_user=self.finance_user('summary-only')
        self.client.force_login(draft_user)
        self.assertEqual(self.post(**self.income_data()).status_code,403)
        self.assertEqual(self.post(**self.expense_data()).status_code,403)
        self.client.force_login(self.actor)
        source=self.income()
        self.client.force_login(draft_user)
        self.assertEqual(self.post(**self.edit_data(source,amount='1')).status_code,403)
        self.assertEqual(self.post(action='delete_manual',id=str(source.pk),version=source.version).status_code,403)
        self.client.force_login(summary_user)
        data=self.client.get(self.url).json()
        self.assertEqual(data['summary']['other_income_kobo'],10000000)
        self.assertEqual(data['entries'],[])
        self.assertEqual(data['transactions'],[])
        self.assertEqual(data['income_sources'],[])
        self.assertEqual(self.client.get(self.url+'&export=summary&output=xlsx').status_code,403)
        self.assertNotIn('Synthetic contributor',str(data))
        self.assertNotIn('Synthetic private notes',str(data))
        outsider=get_user_model().objects.create_user(username='ordinary-camp-staff',is_staff=True)
        self.client.force_login(outsider)
        self.assertEqual(self.client.get(self.url+'&summary=1').status_code,403)

    def test_legacy_simple_requires_explicit_attestation_and_formal_workflow_remains(self):
        simple=command(self.edition,self.actor,dict(action='create_simple',kind='income',amount='130',
            date='2092-12-24',title='Earlier donation',request_id=str(uuid4())))
        formal_category=Category.objects.create(edition=self.edition,kind='income',name='Formal income')
        formal=command(self.edition,self.actor,dict(action='create',category=formal_category.pk,amount='70',
            date='2092-12-24',title='Formal income',reference='manual-'+str(uuid4()),
            method='Not specified',reason='Existing formal workflow'))
        self.assertEqual(finance_summary(self.edition)['other_income_kobo'],0)
        data=self.client.get(self.url).json()
        indexed={row['id']:row for row in data['transactions']}
        self.assertTrue(indexed[str(simple.pk)]['can_finalize_legacy'])
        self.assertFalse(indexed[str(formal.pk)]['can_finalize_legacy'])
        self.assertEqual(self.post(action='finalize_legacy',id=str(simple.pk),version=1,attested=False).status_code,400)
        self.assertEqual(self.post(action='finalize_legacy',id=str(formal.pk),version=1,attested=True).status_code,400)
        result=self.post(action='finalize_legacy',id=str(simple.pk),version=1,attested=True)
        self.assertEqual(result.status_code,201,result.content)
        self.assertEqual(self.post(action='finalize_legacy',id=str(simple.pk),version=1,attested=True).status_code,400)
        simple.refresh_from_db()
        formal.refresh_from_db()
        self.assertEqual(simple.status,'approved')
        self.assertEqual(simple.evidence,'')
        self.assertEqual(formal.status,'draft')
        self.assertEqual(finance_summary(self.edition)['other_income_kobo'],13000)
        self.assertEqual(ManualRevision.objects.get(entry=simple).before['status'],'draft')
        self.assertEqual(DICAdminAuditEvent.objects.filter(action='finance_finalize_legacy').count(),1)
        finalized={row['id']:row for row in self.client.get(self.url).json()['entries']}[str(simple.pk)]
        self.assertTrue(finalized['manual_final'])
        self.assertFalse(finalized['can_finalize_legacy'])

    def test_date_report_opening_receipts_and_linked_allocations(self):
        source=self.income()
        self.expense_batch(source,items=[dict(title='Earlier use',amount='20000',date='2092-12-24'),
            dict(title='In period',amount='40000',date='2092-12-25'),
            dict(title='Later use',amount='10000',date='2092-12-27')])
        self.income(amount='25000',date='2092-12-26',source_category='sponsorship')
        data=snapshot(self.edition,{'date_from':'2092-12-25','date_to':'2092-12-26'},for_report=True)
        totals=data['summary']
        self.assertEqual(totals['opening_balance_kobo'],8000000)
        self.assertEqual(totals['total_income_kobo'],2500000)
        self.assertEqual(totals['expenditure_kobo'],4000000)
        self.assertEqual(totals['net_position_kobo'],-1500000)
        self.assertEqual(totals['closing_balance_kobo'],6500000)
        self.assertEqual(totals['available_balance_kobo'],6500000)
        funding=next(row for row in data['income_sources'] if row['id']==str(source.pk))
        self.assertEqual(funding['allocated_before_kobo'],2000000)
        self.assertEqual(funding['allocated_in_period_kobo'],4000000)
        self.assertEqual(funding['allocated_kobo'],6000000)
        self.assertEqual(funding['remaining_kobo'],4000000)
        self.assertEqual(finance_summary(self.edition)['available_balance_kobo'],5500000)

    def test_legacy_existing_approval_income_cannot_reverse_linked_expenses(self):
        category=Category.objects.create(edition=self.edition,kind='income',name='Existing donation')
        source=Entry.objects.create(edition=self.edition,category=category,title='Historical receipt',
            amount_kobo=10000,date=date(2092,12,23),method='Cash',reference='historical-donation',
            status='approved',created_by=self.actor)
        self.expense_batch(source,items=[dict(title='Linked paid expense',amount='50')])
        response=self.post(action='reverse',id=str(source.pk),version=1,reason='Cannot reverse funded income')
        self.assertEqual(response.status_code,400)
        source.refresh_from_db()
        self.assertEqual(source.status,'approved')

    def test_receipt_deduplication_is_global_before_date_window_and_minimal_matches(self):
        category=RegistrationCategory.objects.create(edition=self.edition,name='Synthetic registration',fee_ngn=100)
        registrant=PrimaryRegistrant.objects.create(full_name='Synthetic payer')
        participant=Participant.objects.create(full_name='Synthetic camper',date_of_birth=date(2010,1,1),
            sex='Male',academic_status='Secondary Student',occupation='None',marital_status='Single')
        order=RegistrationOrder.objects.create(edition=self.edition,primary_registrant=registrant,status='confirmed',
            payment_status='paid',idempotency_key_digest='ledger-receipt',request_fingerprint='synthetic',
            access_token_digest='synthetic-token')
        RegistrationOrderItem.objects.create(order=order,participant=participant,category=category,
            category_name_snapshot=category.name,fee_snapshot_ngn=100,participant_snapshot={})
        first=PaymentAttempt.objects.create(order=order,reference='ledger-receipt-1',status='successful',amount_kobo=10000)
        complete_settlement_fixture(order,first)
        paid=datetime(2092,12,23,22,30,tzinfo=dt_timezone.utc)
        PaymentAttempt.objects.filter(pk=first.pk).update(provider_paid_at=paid,verified_at=paid,created_at=paid)
        second=PaymentAttempt.objects.get(pk=first.pk)
        second.pk=uuid4()
        second.reference='ledger-receipt-2'
        second.provider_transaction_id='ledger-second-provider'
        second.provider_paid_at=paid+timedelta(days=2)
        second.verified_at=second.provider_paid_at
        second.save(force_insert=True)
        PaymentAttempt.objects.filter(pk=second.pk).update(created_at=paid+timedelta(days=2))
        # Correct globally: only first verified order receipt, in the opening balance.
        rows=registration_rows(self.edition,{'date_from':'2092-12-25'},report_timezone='Africa/Lagos')
        row,=rows
        self.assertEqual(row['verified_kobo'],0)
        self.assertEqual(row['excluded_reason'],'duplicate_receipt')
        period=snapshot(self.edition,{'date_from':'2092-12-25'})['summary']
        self.assertEqual(period['registration_revenue_kobo'],0)
        self.assertEqual(period['opening_balance_kobo'],10000)
        self.assertEqual(period['closing_balance_kobo'],10000)
        self.assertEqual(finance_summary(self.edition),snapshot(self.edition,{})['summary'])
        Reconciliation.objects.create(edition=self.edition,attempt=first,actor=self.actor,outcome='refund',
            provider_amount_kobo=2000,reference='ledger-refund',evidence='synthetic evidence',reason='synthetic refund')
        self.assertEqual(finance_summary(self.edition)['registration_revenue_kobo'],8000)
        self.assertEqual(finance_summary(self.edition),snapshot(self.edition,{})['summary'])
        self.assertEqual(snapshot(self.edition,{'date_from':'2092-12-25'})['summary']['opening_balance_kobo'],8000)
        self.assertEqual(self.client.get(self.url+'&report_summary=1&date_from=2092-12-25').json()['summary'],
                         snapshot(self.edition,{'date_from':'2092-12-25'})['summary'])


class ManualLedgerConcurrencyTests(TransactionTestCase):
    def setUp(self):
        self.edition=CampEdition.objects.create(name='Synthetic concurrency',year=2091,is_active=True,
            camp_start_date=date(2091,12,23),camp_end_date=date(2092,1,1))
        self.actor=get_user_model().objects.create_user(username='ledger-concurrency',is_staff=True,is_superuser=True)
        self.income=command(self.edition,self.actor,dict(action='record_income',request_id=str(uuid4()),
            source_category='donation',date='2091-12-23',amount='100'))[0]

    def simultaneous(self, payloads):
        barrier=Barrier(2)
        def worker(payload):
            close_old_connections()
            try:
                actor=get_user_model().objects.get(pk=self.actor.pk)
                edition=CampEdition.objects.get(pk=self.edition.pk)
                barrier.wait(timeout=10)
                try:
                    return ('ok',[str(row.pk) for row in command(edition,actor,payload)])
                except ValidationError as error:
                    return ('rejected',str(error))
            finally:
                close_old_connections()
        with ThreadPoolExecutor(max_workers=2) as pool:
            jobs=[pool.submit(worker,payload) for payload in payloads]
            return [job.result(timeout=30) for job in jobs]

    def expense(self, amount, token=None):
        return dict(action='record_expenses',request_id=token or str(uuid4()),
            date='2091-12-24',funding_income_id=str(self.income.pk),
            items=[dict(title='Synthetic expense',amount=amount)])

    def test_simultaneous_distinct_batches_never_overallocate(self):
        results=self.simultaneous([self.expense('60'),self.expense('60')])
        self.assertEqual(sorted(row[0] for row in results),['ok','rejected'])
        self.assertEqual(Entry.objects.filter(funding_income=self.income).count(),1)
        self.assertEqual(finance_summary(self.edition)['available_balance_kobo'],4000)

    def test_simultaneous_identical_batches_are_idempotent(self):
        payload=self.expense('70')
        results=self.simultaneous([payload,payload])
        self.assertTrue(all(row[0]=='ok' for row in results))
        self.assertEqual(results[0][1],results[1][1])
        self.assertEqual(Entry.objects.filter(funding_income=self.income).count(),1)
        self.assertEqual(ManualRevision.objects.count(),2)
        self.assertEqual(finance_summary(self.edition)['available_balance_kobo'],3000)

    def test_standalone_read_is_postgresql_repeatable_read_read_only(self):
        # TransactionTestCase does not wrap the API in an outer test transaction.
        self.assertFalse(connection.in_atomic_block)
        real=registration_rows
        def check(*args,**kwargs):
            with connection.cursor() as cursor:
                cursor.execute('SHOW transaction_isolation')
                self.assertEqual(cursor.fetchone()[0],'repeatable read')
                cursor.execute('SHOW transaction_read_only')
                self.assertEqual(cursor.fetchone()[0],'on')
            return real(*args,**kwargs)
        with patch('dic_finance.services.registration_rows',side_effect=check):
            self.assertEqual(finance_summary(self.edition)['other_income_kobo'],10000)
            self.assertEqual(snapshot(self.edition,{})['summary']['other_income_kobo'],10000)
        self.assertFalse(connection.in_atomic_block)
