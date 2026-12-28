"""Synthetic finance document regression tests (no production data)."""
from datetime import datetime, timezone
from io import BytesIO
from types import SimpleNamespace
from django.test import SimpleTestCase, TestCase
from openpyxl import load_workbook
from pypdf import PdfReader
from .reader_exports import prepared, workbook, pdf


class ReaderExportTests(SimpleTestCase):
    def setUp(self):
        self.edition = SimpleNamespace(name='DIC Synthetic')
        self.generated_at = datetime(2026, 12, 26, 7, 15, tzinfo=timezone.utc)
        self.data = {
            'summary': {
                'registration_revenue_kobo': 100050, 'other_income_kobo': 25025,
                'total_income_kobo': 125075, 'expenditure_kobo': 10025,
                'opening_balance_kobo': 100000, 'closing_balance_kobo': 215050,
                'available_balance_kobo': 215050, 'net_position_kobo': 115050,
                'approved_unpaid_kobo': 5000,
            },
            'payments': [
                dict(date='2026-12-23', order='SYNTHETIC', gross_verified_kobo=110050,
                     adjustment_kobo=10000, verified_kobo=100050),
                dict(date='2026-12-23', order='PENDING RECEIPT', gross_verified_kobo=0,
                     adjustment_kobo=0, verified_kobo=0),
            ],
            'entries': [
                dict(id='fund', date='2026-12-23', title='=1+1', amount_kobo=25025, kind='income',
                     status='approved', source_category='donation', payee='@donor',
                     reference='DON-SAMPLE', description='=private <note> & wording\x01'),
                dict(id='expense', date='2026-12-23', title='Materials', amount_kobo=10025, kind='expense',
                     status='paid', funding_income_id='fund', funding_income_label='Donation DON-SAMPLE',
                     reference='EXP-SAMPLE', payee='Supplier Abé', description='Pencils & paper <pack>'),
                dict(date='2026-12-23', title='Unpaid', amount_kobo=5000, kind='expense', status='approved'),
                dict(date='2026-12-23', title='Draft income', amount_kobo=5000, kind='income', status='draft'),
                dict(date='2026-12-23', title='Deleted expense', amount_kobo=7777, kind='expense',
                     status='paid', is_deleted=True),
                dict(date='2026-12-23', title='Deleted income', amount_kobo=2222, kind='income',
                     status='approved', deleted_at='2026-12-24T09:00:00+01:00'),
                dict(date='2026-12-23', title='Reversed expense', amount_kobo=1111, kind='expense', status='reversed'),
            ],
            'income_sources': [
                dict(id='fund', date='2026-12-23', title='Sample donation', reference='DON-SAMPLE',
                     amount_kobo=25025, allocated_before_kobo=0, allocated_in_period_kobo=10025,
                     allocated_kobo=10025, remaining_kobo=15000),
                dict(id='earlier', date='2026-12-20', title='Earlier sponsorship', reference='EARLIER',
                     amount_kobo=100000, allocated_before_kobo=20000, allocated_in_period_kobo=0,
                     allocated_kobo=20000, remaining_kobo=80000),
            ],
        }

    def test_summary_and_detail_totals(self):
        blocks = list(prepared(self.data, 'summary'))
        self.assertEqual(len(blocks), 5)
        summary = dict(blocks[0][2])
        self.assertEqual(summary['Opening balance'], 100000)
        self.assertEqual(summary['Total income'], 125075)
        self.assertEqual(summary['Closing balance'], 215050)
        self.assertEqual(summary['Approved unpaid expenses (excluded)'], 5000)
        self.assertEqual(blocks[1][2][-1][4], 100050)
        self.assertEqual(blocks[2][2][-1][-1], 25025)
        self.assertEqual(blocks[3][2][-1][-1], 10025)
        self.assertEqual(blocks[4][2][-1][3:], [125025, 20000, 10025, 30025, 95000])
        self.assertEqual(len(blocks[1][2]), 2)
        self.assertEqual(len(blocks[2][2]), 2)
        self.assertEqual(len(blocks[3][2]), 2)
        # Allocations are separate and must not affect income or expenses twice.
        self.assertEqual(summary['Opening balance'] + summary['Total income'] - summary['Total expenditure'],
                         summary['Closing balance'])

    def test_legacy_snapshot_fallback_preserves_totals(self):
        for name in ('total_income_kobo', 'opening_balance_kobo', 'closing_balance_kobo', 'available_balance_kobo'):
            self.data['summary'].pop(name)
        self.data.pop('income_sources')
        summary = dict(list(prepared(self.data, 'summary'))[0][2])
        self.assertEqual(summary['Closing balance'], 115050)
        self.assertEqual(summary['Opening balance'], 0)
        self.assertEqual(summary['Total income'], 125075)

    def test_workbook_numeric_cells_and_untrusted_text(self):
        result = workbook(self.data, 'summary', self.edition, '23 Dec 2026 only', generated_at=self.generated_at)
        book = load_workbook(BytesIO(result))
        sheet = book['Other income']
        self.assertIn('08:15 WAT', sheet['A4'].value)
        self.assertEqual(sheet['A3'].value, '23 Dec 2026 only')
        self.assertEqual(sheet['C8'].value, '=1+1')
        self.assertEqual(sheet['D8'].value, '@donor')
        self.assertEqual(sheet['F8'].value, '=private <note> & wording')
        self.assertEqual(sheet['C8'].data_type, 's')
        self.assertEqual(sheet['D8'].data_type, 's')
        self.assertEqual(sheet['F8'].data_type, 's')
        self.assertEqual(sheet['G8'].data_type, 'n')
        self.assertEqual(sheet['G8'].value, 250.25)
        self.assertEqual(sheet['G9'].value, 250.25)
        self.assertEqual(sheet.page_setup.orientation, 'landscape')
        self.assertEqual(book['Financial summary'].page_setup.orientation, 'portrait')
        self.assertEqual(book['Paid expenses']['D8'].value, 'Donation DON-SAMPLE')
        self.assertEqual(book['Paid expenses']['C8'].value, 'Supplier Abé')
        self.assertEqual(book['Linked income allocations']['G9'].value, 200)
        self.assertEqual(book['Linked income allocations']['H10'].value, 950)
        self.assertEqual(book['Financial summary']['B13'].value, 2150.5)
        book.close()

    def test_separate_report_types_exclude_unrelated_records(self):
        for report, title in (('registration', 'Registration revenue'), ('income', 'Other income'),
                              ('expenses', 'Paid expenses')):
            with self.subTest(report=report):
                book = load_workbook(BytesIO(workbook(self.data, report, self.edition, 'Full edition')))
                self.assertEqual(book.sheetnames, [title])
                book.close()

    def test_pdf_generation_all_report_types(self):
        for report in ('registration', 'income', 'expenses', 'summary'):
            with self.subTest(report=report):
                result = pdf(self.data, report, self.edition, '23 Dec 2026 only', generated_at=self.generated_at)
                self.assertTrue(result.startswith(b'%PDF-'))
                self.assertIn(b'%%EOF', result[-1024:])
                extracted = '\n'.join(page.extract_text() for page in PdfReader(BytesIO(result)).pages)
                self.assertIn('DAWANA ISLAMIC FOUNDATION', extracted)
                self.assertIn('DIC Synthetic', extracted)
                self.assertIn('08:15 WAT', extracted)
                self.assertIn('23 Dec 2026 only', extracted)
                for forbidden in ('PENDING RECEIPT', 'Deleted expense', 'Deleted income', 'Draft income', 'Reversed expense'):
                    self.assertNotIn(forbidden, extracted)
                if report == 'summary':
                    for expected in ('Opening balance', 'Closing balance', '2,150.50',
                                     'Donation DON-SAMPLE', 'Supplier Abé', 'Pencils & paper <pack>',
                                     '=private <note> & wording', 'Earlier sponsorship', '950.00'):
                        self.assertIn(expected, ' '.join(extracted.split()))

    def test_pdf_summary_uses_compact_first_page_and_accounting_note(self):
        doc = PdfReader(BytesIO(pdf(self.data, 'summary', self.edition, 'Full edition')))
        self.assertEqual(len(doc.pages), 1)
        text = ' '.join(doc.pages[0].extract_text().split())
        for label, amount in [('Total income', '1,250.75'), ('Total expenditure', '100.25'),
                              ('Closing balance', '2,150.50'), ('Opening balance', '1,000.00'),
                              ('Registration revenue (net)', '1,000.50'), ('Other income', '250.25'),
                              ('Approved unpaid expenses (excluded)', '50.00')]:
            self.assertIn(label, text)
            self.assertIn(amount, text)
        # All four ledger schedules must share the first page for this small
        # report rather than forcing separate pages, and the reconciliation
        # qualification follows the detailed figures instead of the masthead.
        for heading in ('Registration revenue', 'Other income', 'Paid expenses', 'Linked income allocations'):
            self.assertIn(heading, text)
        self.assertLess(text.index('Closing balance'), text.index('Accounting notes'))
        self.assertIn('Recorded balance, not bank cash', text)
        self.assertIn('Page 1', text)

    def test_pdf_long_summary_flows_after_overview(self):
        self.data['payments'] = [
            dict(self.data['payments'][0], order=f'SYNTHETIC-{i:03}') for i in range(100)
        ]
        doc = PdfReader(BytesIO(pdf(self.data, 'summary', self.edition, 'Full edition')))
        self.assertGreater(len(doc.pages), 2)
        first = doc.pages[0].extract_text()
        self.assertIn('SYNTHETIC-000', first)
        self.assertIn('SYNTHETIC-010', first)
        text = ' '.join(' '.join(p.extract_text() for p in doc.pages).split())
        for i in range(100):
            self.assertEqual(text.count(f'SYNTHETIC-{i:03}'), 1)
        self.assertIn('100,050.00', text)
        for i, page in enumerate(doc.pages, 1):
            self.assertIn(f'Page {i}', page.extract_text())
        self.assertIn('Accounting notes', doc.pages[-1].extract_text())

    def test_pdf_compact_manual_refs_unique_and_consistent_without_changing_workbook(self):
        from .reader_exports import _pdf_sections

        source_ref = 'manual-12345678-11aa-4abc-8abc-123456789abc'
        other_ref = 'manual-12345678-22bb-4abc-8abc-123456789abc'
        expense_ref = 'manual-87654321-33cc-4abc-8abc-123456789abc-01'
        self.data['entries'][0].update(title='Donation', reference=source_ref, description='')
        self.data['entries'].append(dict(self.data['entries'][0], id='second', reference=other_ref))
        self.data['entries'][1].update(reference=expense_ref, funding_income_label='Donation · ' + source_ref)
        self.data['income_sources'][0].update(reference=source_ref)
        blocks = {block[0]:block[2] for block in _pdf_sections(self.data, 'summary')}
        first, second = blocks['Other income'][:2]
        self.assertEqual(first[1], 'Donation')
        self.assertNotEqual(first[3], second[3])
        self.assertEqual(first[3], 'M-1234567811')
        self.assertEqual(second[3], 'M-1234567822')
        self.assertEqual(blocks['Paid expenses'][0][3], 'Donation · M-1234567811\nM-8765432133-01')
        self.assertIn('M-1234567811', blocks['Linked income allocations'][0][0])
        report = PdfReader(BytesIO(pdf(self.data, 'summary', self.edition, 'Full edition')))
        extracted = ' '.join(' '.join(p.extract_text() for p in report.pages).split())
        self.assertIn('full identifiers in Excel', extracted)
        for identifier in (source_ref, other_ref, expense_ref):
            self.assertNotIn(identifier, extracted)
        book = load_workbook(BytesIO(workbook(self.data, 'summary', self.edition, 'Full edition')))
        self.assertEqual(book['Other income']['E8'].value, source_ref)
        self.assertEqual(book['Other income']['E9'].value, other_ref)
        self.assertEqual(book['Paid expenses']['D8'].value, 'Donation · ' + source_ref)
        self.assertEqual(book['Paid expenses']['E8'].value, expense_ref)
        book.close()

    def test_pdf_many_rows_and_long_notes_paginate(self):
        original = self.data['entries'][1]
        self.data['entries'] = [
            dict(original, title='Expense %03d' % i, description='A detailed note ' * 650 if i == 80 else 'Small note')
            for i in range(150)
        ]
        doc = PdfReader(BytesIO(pdf(self.data, 'expenses', self.edition, 'Full edition')))
        self.assertGreater(len(doc.pages), 4)
        text = '\n'.join(page.extract_text() for page in doc.pages)
        for i in (0, 80, 149):
            self.assertIn('Expense %03d' % i, text)
        self.assertIn('15,037.50', text)
        self.assertEqual(' '.join(text.split()).count('A detailed note'), 650)

    def test_empty_report_and_negative_balance(self):
        data = dict(self.data, entries=[], payments=[], income_sources=[],
                    summary=dict(self.data['summary'], registration_revenue_kobo=0, other_income_kobo=0,
                                 total_income_kobo=0, expenditure_kobo=0, opening_balance_kobo=-10000,
                                 closing_balance_kobo=-10000, net_position_kobo=0, approved_unpaid_kobo=0))
        doc = PdfReader(BytesIO(pdf(data, 'summary', self.edition, 'No records')))
        text = '\n'.join(page.extract_text() for page in doc.pages)
        self.assertIn('-100.00', text)
        book = load_workbook(BytesIO(workbook(data, 'summary', self.edition, 'No records')))
        self.assertEqual(book['Financial summary']['B8'].value, -100)
        self.assertEqual(book['Financial summary']['B13'].value, -100)
        book.close()


class ReaderExportLedgerIntegrationTests(TestCase):
    """Exercise the real ledger and guarded finance export API on disposable DB."""

    def test_period_report_uses_saved_entries_and_as_of_allocations(self):
        from datetime import date
        from uuid import uuid4
        from django.contrib.auth import get_user_model
        from dic.models import CampEdition
        from .services import command, snapshot
        edition, _ = CampEdition.objects.get_or_create(year=2026, defaults=dict(
            name='DIC 2026 Synthetic Export', camp_start_date=date(2026, 12, 23),
            camp_end_date=date(2027, 1, 1)))
        actor = get_user_model().objects.create_user(username='finance-export-auditor',
                                                   is_staff=True, is_superuser=True)

        def income(amount, day, source='donation'):
            return command(edition, actor, dict(action='record_income', request_id=str(uuid4()),
                amount=amount, date=day, source_category=source, payee='Synthetic donor'))[0]

        def expense(amount, day, title, source=None):
            return command(edition, actor, dict(action='record_expenses', request_id=str(uuid4()),
                date=day, funding_income_id=str(source.pk) if source else None,
                items=[dict(amount=amount, title=title, payee='Synthetic payee')]))[0]

        donation = income('100000.00', '2026-12-23')
        expense('20000.00', '2026-12-24', 'PRE-PERIOD EXPENSE', donation)
        period_expense = expense('60000.00', '2026-12-25', 'PERIOD LINKED EXPENSE', donation)
        expense('10000.00', '2026-12-26', 'FUTURE LINKED EXPENSE', donation)
        income('50000.00', '2026-12-25', 'sponsorship')
        general = expense('5000.00', '2026-12-25', 'PERIOD GENERAL EXPENSE')
        filters = {'date_from': '2026-12-25', 'date_to': '2026-12-25'}
        data = snapshot(edition, filters, for_report=True)
        summary = data['summary']
        self.assertEqual(summary['opening_balance_kobo'], 8000000)
        self.assertEqual(summary['total_income_kobo'], 5000000)
        self.assertEqual(summary['expenditure_kobo'], 6500000)
        self.assertEqual(summary['closing_balance_kobo'], 6500000)
        source = next(r for r in data['income_sources'] if r['id'] == str(donation.pk))
        self.assertEqual((source['allocated_before_kobo'], source['allocated_in_period_kobo'],
                          source['allocated_kobo'], source['remaining_kobo']),
                         (2000000, 6000000, 8000000, 2000000))

        self.client.force_login(actor)
        params = dict(edition=edition.pk, export='summary', **filters)
        # Comprehensive output ignores incidental transaction search/kind.
        pdf_response = self.client.get('/api/v1/dic/operations/finance/',
                                       dict(params, output='pdf', q='NO MATCH', kind='income'))
        self.assertEqual(pdf_response.status_code, 200)
        self.assertIn('private', pdf_response.headers['Cache-Control'])
        text = ' '.join(' '.join(p.extract_text() for p in PdfReader(BytesIO(pdf_response.content)).pages).split())
        for expected in ('2026-12-25', 'PERIOD LINKED EXPENSE', 'PERIOD GENERAL EXPENSE',
                         '80,000.00', '50,000.00', '65,000.00', '20,000.00'):
            self.assertIn(expected, text)
        self.assertNotIn('FUTURE LINKED EXPENSE', text)
        self.assertNotIn('PRE-PERIOD EXPENSE', text)
        response = self.client.get('/api/v1/dic/operations/finance/', dict(params, output='xlsx'))
        self.assertEqual(response.status_code, 200)
        book = load_workbook(BytesIO(response.content))
        self.assertEqual(book['Linked income allocations']['D8'].value, 100000)
        self.assertEqual(book['Linked income allocations']['E8'].value, 20000)
        self.assertEqual(book['Linked income allocations']['F8'].value, 60000)
        self.assertEqual(book['Linked income allocations']['G8'].value, 80000)
        self.assertEqual(book['Linked income allocations']['H8'].value, 20000)
        self.assertEqual(book['Financial summary']['B8'].value, 80000)
        self.assertEqual(book['Financial summary']['B13'].value, 65000)
        book.close()

        command(edition, actor, dict(action='edit_manual', id=str(period_expense.pk),
            version=period_expense.version, amount='40000.00', date='2026-12-25',
            title='PERIOD LINKED EXPENSE EDITED', funding_income_id=str(donation.pk),
            payee='Synthetic payee'))
        command(edition, actor, dict(action='delete_manual', id=str(general.pk), version=general.version))
        response = self.client.get('/api/v1/dic/operations/finance/', dict(params, output='xlsx'))
        self.assertEqual(response.status_code, 200)
        book = load_workbook(BytesIO(response.content))
        self.assertEqual(book['Financial summary']['B13'].value, 90000)
        self.assertEqual(book['Paid expenses']['G9'].value, 40000)
        self.assertEqual(book['Linked income allocations']['H8'].value, 40000)
        self.assertEqual(book['Paid expenses']['B8'].value, 'PERIOD LINKED EXPENSE EDITED')
        book.close()
