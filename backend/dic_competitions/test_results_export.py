"""Rendering regressions: retain exact result values and privacy status."""
from io import BytesIO
from types import SimpleNamespace
from unittest.mock import patch

from django.test import SimpleTestCase
from openpyxl import load_workbook
from pypdf import PdfReader

from .results_export import export_results


class ResultsExportDesignTests(SimpleTestCase):
    def sample(self, practice=True):
        event = SimpleNamespace(state={'phase': 'finished', 'rehearsal': practice})
        headers = ['Category', 'Rank', 'Contestant', 'House', 'Judge One',
                   'Judge Two', 'Judge Three', 'Judge Four', 'Final / 100', 'Submission']
        rows = [
            ['1 Juz', 1, '=Synthetic & contestant', 'A long synthetic house name',
             98.5, 97, 97.5, 99, 98, '4/4 submitted'],
            ['2 Juz', '', 'Unfinished contestant', '', '', '', '', '', '', '0/4 submitted'],
        ]
        audit = [['2026-12-28T10:00:00+01:00', 1, 'Synthetic & contestant',
                  'Judge One', 'Correction <authorised>', '{old}', '{new}']]
        return event, headers, rows, audit

    def test_pdf_report_preserves_status_results_and_audit(self):
        event, headers, rows, audit = self.sample()
        with patch('dic_competitions.results_export.result_rows', return_value=(headers, rows, audit)):
            data, mimetype = export_results(event, None, 'pdf')
        self.assertEqual(mimetype, 'application/pdf')
        pages = PdfReader(BytesIO(data)).pages
        self.assertEqual(len(pages), 2)
        text = pages[0].extract_text()
        self.assertIn('PRACTICE ONLY', text)
        self.assertIn('Final / 100', ' '.join(text.split()))
        self.assertIn('=Synthetic &', text)
        self.assertIn('98.5', text)
        self.assertIn('4/4 submitted', text)
        self.assertIn('0/4 submitted', text)
        self.assertIn('PRACTICE ONLY', pages[1].extract_text())
        self.assertIn('Audited corrections', pages[1].extract_text())

    def test_spreadsheet_retains_numeric_scores_and_safe_literal_text(self):
        event, headers, rows, audit = self.sample()
        with patch('dic_competitions.results_export.result_rows', return_value=(headers, rows, audit)):
            data, mimetype = export_results(event, None, 'xlsx')
        self.assertIn('spreadsheetml', mimetype)
        book = load_workbook(BytesIO(data))
        sheet = book['Results']
        self.assertEqual(sheet['C5'].value, '=Synthetic & contestant')
        self.assertEqual(sheet['C5'].data_type, 's')
        self.assertEqual(sheet['I5'].value, 98)
        self.assertEqual(sheet['I5'].data_type, 'n')
        self.assertIsNone(sheet['I6'].value)
        self.assertIn('PRACTICE ONLY', sheet['A3'].value)
        self.assertFalse(sheet.sheet_view.showGridLines)
        self.assertEqual(sheet.freeze_panes, 'A5')
        self.assertEqual(sheet.auto_filter.ref, 'A4:J6')
        self.assertEqual(book['Audited corrections']['E2'].value, 'Correction <authorised>')

    def test_multi_page_results_and_long_correction(self):
        event, headers, rows, audit = self.sample(practice=False)
        with patch('dic_competitions.results_export.result_rows',
                   return_value=(headers, rows*40, [audit[0][:4]+['Correction '*45, '{old}', '{new}']])):
            data, _ = export_results(event, '1 Juz', 'pdf')
        pages = PdfReader(BytesIO(data)).pages
        self.assertGreater(len(pages), 3)
        for page in pages:
            self.assertIn('Official published results', page.extract_text())
        self.assertIn('Audited corrections', '\n'.join(page.extract_text() for page in pages))
