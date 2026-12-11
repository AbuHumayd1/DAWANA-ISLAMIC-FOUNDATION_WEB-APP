"""Synthetic finance document regression tests (no production data)."""
from io import BytesIO
from types import SimpleNamespace
from django.test import SimpleTestCase
from openpyxl import load_workbook
from .reader_exports import prepared, workbook, pdf


class ReaderExportTests(SimpleTestCase):
    def setUp(self):
        self.edition = SimpleNamespace(name='DIC Synthetic')
        self.data = {
            'summary': {
                'registration_revenue_kobo': 100050, 'other_income_kobo': 25025,
                'expenditure_kobo': 10025, 'net_position_kobo': 115050,
                'approved_unpaid_kobo': 5000,
            },
            'payments': [
                dict(date='2026-12-23', order='SYNTHETIC', gross_verified_kobo=110050,
                     adjustment_kobo=10000, verified_kobo=100050),
            ],
            'entries': [
                dict(date='2026-12-23', title='=1+1', amount_kobo=25025, kind='income', status='approved'),
                dict(date='2026-12-23', title='Materials', amount_kobo=10025, kind='expense', status='paid'),
                dict(date='2026-12-23', title='Unpaid', amount_kobo=5000, kind='expense', status='approved'),
            ],
        }

    def test_summary_and_detail_totals(self):
        blocks = list(prepared(self.data, 'summary'))
        self.assertEqual(len(blocks), 4)
        self.assertEqual(dict(blocks[0][2])['Recorded balance'], 115050)
        self.assertEqual(blocks[1][2][-1][4], 100050)
        self.assertEqual(blocks[2][2][-1][2], 25025)
        self.assertEqual(blocks[3][2][-1][2], 10025)

    def test_workbook_numeric_cells_and_untrusted_text(self):
        result = workbook(self.data, 'summary', self.edition, 'Full edition')
        book = load_workbook(BytesIO(result))
        sheet = book['Other income']
        self.assertEqual(sheet['B5'].value, '=1+1')
        self.assertEqual(sheet['B5'].data_type, 's')
        self.assertEqual(sheet['C5'].data_type, 'n')
        self.assertEqual(sheet['C5'].value, 250.25)
        self.assertEqual(sheet.page_setup.orientation, 'portrait')
        self.assertEqual(sheet['C6'].value, 250.25)
        book.close()

    def test_pdf_generation_all_report_types(self):
        for report in ('registration','income','expenses','summary'):
            with self.subTest(report=report):
                result = pdf(self.data, report, self.edition, 'Full edition')
                self.assertTrue(result.startswith(b'%PDF-'))
                self.assertIn(b'%%EOF', result[-1024:])
