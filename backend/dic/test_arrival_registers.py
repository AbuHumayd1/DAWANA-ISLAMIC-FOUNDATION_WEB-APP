import io
from types import SimpleNamespace
from django.test import SimpleTestCase
from openpyxl import load_workbook
from .arrival_registers import summarize, status_text, register_xlsx


class ArrivalRegisterTests(SimpleTestCase):
    def test_clearance_requires_registration_and_checkin(self):
        rows = [
            dict(registered=True, checked_in=True),
            dict(registered=True, checked_in=False),
            dict(registered=False, checked_in=True),
            dict(registered=False, checked_in=False),
        ]
        self.assertEqual(summarize(rows), dict(total=4, registered=2, checked_in=2,
            awaiting_check_in=1, needs_registration_review=2, cleared=1))
        self.assertEqual(status_text(rows[2]), ('Review', 'Yes'))

    def test_native_excel_preserves_literal_names_and_statuses(self):
        rows = [dict(name='=1+1', number='DIC-TEST', registered=True, checked_in=False)]
        sheet = load_workbook(io.BytesIO(register_xlsx(SimpleNamespace(name='Synthetic camp'), 'Class', rows))).active
        self.assertEqual(sheet['B5'].value, '=1+1')
        self.assertEqual(sheet['B5'].data_type, 's')
        self.assertEqual(sheet['D5'].value, 'Yes')
        self.assertEqual(sheet['E5'].value, 'No')

    def test_full_house_daily_worksheet_is_compact_and_name_only(self):
        from datetime import date
        from .house_worksheet import render_daily_worksheet, worksheet_groups
        import re
        rows = [dict(name=f'Synthetic camper {i}', number='PRIVATE-ID') for i in range(30)]
        pdf = render_daily_worksheet(SimpleNamespace(name='DIC 2026'), SimpleNamespace(name='Al-Barāʾ ibn Mālik'), rows, date(2026,12,23))
        self.assertTrue(pdf.startswith(b'%PDF'))
        self.assertEqual(len(re.findall(rb'/Type\s*/Page\b',pdf)), len(worksheet_groups())+1)
        self.assertLessEqual(len(worksheet_groups())+1,7)
        self.assertNotIn(b'PRIVATE-ID',pdf)

    def test_register_snapshot_passes_only_requested_participants(self):
        from unittest.mock import patch
        from .arrival_registers import registration_rows
        edition=SimpleNamespace(pk=1)
        with patch('dic.arrival_registers.require_checkin_storage'), patch('dic.arrival_registers.checkin_directory',return_value=([],{})) as directory:
            self.assertEqual(registration_rows(edition,participant_ids=[7,9]),{})
            directory.assert_called_once_with(edition,participant_ids=[7,9])

    def test_house_register_embeds_unicode_font(self):
        from .house_documents import render_house_pdf
        rows=[dict(name='Ṣāliḥ',number='TEST',registered=True,checked_in=False)]
        pdf=render_house_pdf(SimpleNamespace(name='DIC 2026'),SimpleNamespace(name='Saʿd ibn Muʿādh'),rows)
        self.assertIn(b'/FontFile2',pdf)
        self.assertIn(b'/ToUnicode',pdf)

    def test_class_register_embeds_unicode_font(self):
        from datetime import date
        from .class_register import render_class_register
        rows = [dict(name='Ṣāliḥ', number='TEST', registered=True, checked_in=False)]
        for day in (None, date(2026, 12, 23)):
            with self.subTest(day=day):
                pdf = render_class_register(SimpleNamespace(name='DIC 2026'),
                    SimpleNamespace(name='Taʿlīm'), rows, day=day)
                self.assertIn(b'/FontFile2', pdf)
                self.assertIn(b'/ToUnicode', pdf)

    def test_house_scoring_report_embeds_unicode_font(self):
        from .house_documents import render_house_pdf
        rows = [dict(participant_id=1, name='Ṣāliḥ', number='TEST', registered=True, checked_in=False)]
        pdf = render_house_pdf(SimpleNamespace(name='DIC 2026'),
            SimpleNamespace(name='Saʿd ibn Muʿādh'), rows, scores=[], awards={})
        self.assertIn(b'/FontFile2', pdf)
        self.assertIn(b'/ToUnicode', pdf)
