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
