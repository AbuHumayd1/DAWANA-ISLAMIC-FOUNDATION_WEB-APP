"""Rendering regressions: retain exact result values and privacy status."""
from io import BytesIO
from types import SimpleNamespace
from unittest.mock import patch

from django.test import SimpleTestCase
from openpyxl import load_workbook
from pypdf import PdfReader

from .results_export import export_results, review_rows, early_label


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


    def test_live_question_review_uses_persisted_marks_not_active_contestant(self):
        state = {
            'phase': 'reciting', 'question_scoring': True, 'guided': True,
            'judge_ids': [-1, -2, -3], 'judges': 3,
            'judge_slots': {'-1': 'Judge One', '-2': 'Judge Two', '-3': 'Judge Three'},
            'current': 'other', 'entries': [
                {'id': 'sample', 'category': '1 Juz', 'name': '=Contestant A'},
                {'id': 'other', 'category': '2 Ajzā’', 'name': 'Contestant B'},
            ],
            'decks': {'sample': [[0, 0]] * 4, 'other': [[0, 0]] * 6},
            'rounds': {'sample': [{
                'slot': 2, 'closed': True, 'private_scoring': True,
                'actions': [{'kind': 'judge_correction', 'cost': 2, 'cursor': 4}],
                'private_actions': {
                    '-1': [{'kind': 'judge_correction', 'cost': 2, 'cursor': 4},
                           {'kind': 'hesitation', 'cost': .5}],
                    '-2': [{'kind': 'minor_tajweed', 'cost': 1}],
                },
                'submissions': {'-1': 0},
            }], 'other': []},
            'marks': {'sample': {'-1': {'Memorisation': 49, 'Tajweed': 29,
                                        'Fluency': 9, 'Voice': 8}}}
        }
        event = SimpleNamespace(state=state)
        with patch('dic_competitions.results_export.judge_names', return_value=state['judge_slots']):
            questions, deductions, assessments = review_rows(event, '1 Juz')
            self.assertEqual(len(questions), 3)
            self.assertEqual(questions[0], ['1 Juz', '=Contestant A', 3, 'Judge One',
                                            'Saved question', 12.5, 10.5, 30, 9.5, 0])
            self.assertEqual(questions[1][4:], ['Provisional - unsaved', 12.5, 10.5, 29, 10, ''])
            self.assertEqual(questions[2][4:], ['Provisional - unsaved', 12.5, 10.5, 30, 10, ''])
            self.assertEqual(len(deductions), 4)
            self.assertEqual(deductions[0][4:], ['Official / shared', 'Judge correction', 1, 2])
            self.assertEqual(deductions[1][3:], ['Judge One', 'Private', 'Judge correction', 1, 2])
            self.assertEqual(assessments[0][4:], [49, 29, 9, 8, 95])
            self.assertEqual(review_rows(event, '2 Ajzā’'), ([], [], []))
        self.assertEqual(state['current'], 'other')

        # Use the actual export from both formats with a provisional overall
        # result: an individual's saved question/final assessment is not a
        # fabricated panel result or published rank.
        headers = ['Category', 'Rank', 'Contestant', 'House', 'Judge One', 'Judge Two',
                   'Judge Three', 'Final / 100', 'Submission']
        rows = [['1 Juz', '', '=Contestant A', '', 95, '', '', '', '1/3 submitted']]
        with patch('dic_competitions.results_export.judge_names', return_value=state['judge_slots']), \
             patch('dic_competitions.results_export.result_rows', return_value=(headers, rows, [])):
            workbook = load_workbook(BytesIO(export_results(event, '1 Juz', 'xlsx')[0]))
            self.assertIsNone(workbook['Results']['H5'].value)
            self.assertEqual(workbook['Question review']['B3'].data_type, 's')
            self.assertEqual(workbook['Question review']['J3'].value, 0)
            self.assertIsNone(workbook['Question review']['J4'].value)
            self.assertEqual(workbook['Recorded deductions']['H3'].value, 2)
            self.assertEqual(workbook['Submitted assessments']['I3'].value, 95)
            pages = PdfReader(BytesIO(export_results(event, '1 Juz', 'pdf')[0])).pages
            text = ' '.join(' '.join(page.extract_text().split()) for page in pages)
            self.assertIn('Question review', text)
            self.assertIn('Saved question', text)
            self.assertIn('Recorded deductions', text)
            self.assertIn('Submitted assessments', text)
            self.assertIn('Private provisional results', text)
            self.assertIn('Private judging detail', text)

    def test_open_question_without_assessment_does_not_invent_marks(self):
        state = {
            'phase': 'reciting', 'question_scoring': True,
            'judge_ids': [-1], 'entries': [{'id': 'a', 'name': 'Sample', 'category': '1 Juz'}],
            'decks': {'a': [[0, 0]] * 4},
            'rounds': {'a': [{'slot': 0, 'private_actions': {}, 'submissions': {}, 'actions': []}]},
            'marks': {},
        }
        with patch('dic_competitions.results_export.judge_names', return_value={'-1': 'Judge'}):
            questions, deductions, assessments = review_rows(SimpleNamespace(state=state), '')
        self.assertEqual(questions[0][4:], ['Not assessed', 12.5, '', '', '', ''])
        self.assertEqual(deductions, [])
        self.assertEqual(assessments, [])

    def test_early_finish_label_preserves_question_progress(self):
        state = {'early_finished': {'a': 2}, 'decks': {'a': [[0, 0]] * 4}}
        self.assertEqual(early_label(state, 'a'), 'Early finish: 2/4 questions')
        self.assertEqual(early_label(state, 'other'), '')
