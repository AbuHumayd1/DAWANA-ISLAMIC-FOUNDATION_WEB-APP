from base64 import b64encode, b64decode
from io import BytesIO
from unittest.mock import patch

from django.test import SimpleTestCase
from docx import Document
from openpyxl import load_workbook
from pypdf import PdfReader
from reportlab.pdfgen.canvas import Canvas

from .exam_bulk_marks import read_rows
from .exam_subjects import DEFAULT_SCALE, summarize_subjects, overall_subject_grade
from . import test_exam_results


class GradeAndImportTests(SimpleTestCase):
    def test_normalization_equal_subjects_and_weights(self):
        components = [
            {"subject": "Fiqh", "kind": "CBT", "marks": "18", "total": "20"},
            {"subject": "Fiqh", "kind": "Oral", "marks": "10", "total": "20"},
            {"subject": "Quran", "kind": "Oral", "marks": "46", "total": "50"},
        ]
        subjects = summarize_subjects(components, DEFAULT_SCALE, {"fiqh": {"CBT":"3", "Oral":"1"}})
        self.assertEqual(subjects[0]["score"], "80")
        self.assertEqual(overall_subject_grade(subjects, DEFAULT_SCALE), ("86", "A"))
        self.assertEqual(overall_subject_grade(subjects, DEFAULT_SCALE, {"fiqh":"3"}), ("83", "A"))
        components[2]["marks"] = None
        self.assertEqual(overall_subject_grade(summarize_subjects(components, DEFAULT_SCALE), DEFAULT_SCALE), (None, None))

    def test_word_and_pdf_table(self):
        output = BytesIO()
        doc = Document()
        table = doc.add_table(rows=2, cols=2)
        for row, cells in zip(table.rows, [["Name", "Score"], ["Test Camper", "16"]]):
            for cell, value in zip(row.cells, cells):
                cell.text = value
        doc.save(output)
        self.assertEqual(read_rows("docx", b64encode(output.getvalue()).decode()), [["Name", "Score"], ["Test Camper", "16"]])
        output = BytesIO()
        page = Canvas(output)
        for y, name, score in [(750, "Name", "Score"), (730, "Test Camper", "16")]:
            page.drawString(40, y, name)
            page.drawString(300, y, score)
        page.save()
        self.assertEqual(read_rows("pdf", b64encode(output.getvalue()).decode()), [["Name", "Score"], ["Test Camper", "16"]])


class WithdrawalTests(test_exam_results.CombinedExamTests):
    test_gradebook_identity_zero_release_snapshot_and_reports = None
    test_remote_unheld_never_activates_or_publishes = None
    test_single_paper_private_print_and_hold = None
    test_portal_cannot_access_another_booking_or_gradebook = None

    @patch("dic.exams.exchange")
    def test_withdraw_correct_republish_and_exports(self, exchange):
        exchange.side_effect = self.partner
        self.promote()
        setup = self.send("configure", papers=[], oral=[{"name":"Fiqh","subject":"Fiqh","kind":"Oral","total":"20"}],
            subject_mode=True, mapping_confirmed=True, grade_scale=DEFAULT_SCALE, paper_mappings={})
        self.assertEqual(setup.status_code, 200, setup.content)
        key = setup.json()["oral_components"][0]["id"]
        pk = str(self.item.participant_id)
        self.assertEqual(self.send("save_marks", 1, participant=pk, marks={key:"16"}).status_code, 200)
        row = next(r for r in self.get().json()["rows"] if r["participant"] == pk)
        self.assertEqual(row["result"]["score"], "80")
        self.assertEqual(self.camper_send("combined_report").status_code, 404)
        self.assertEqual(self.send("release", 2, confirmed=True, previews={pk:row["preview"]}).status_code, 200)
        snapshot = self.camper().json()["combined"]["result"]
        self.assertEqual(snapshot["remarks"], "Excellent")
        self.assertEqual(self.send("withdraw", 3, participants=[pk], reason="Correct recorded mark", confirmed=True).status_code, 200)
        self.assertEqual(self.camper_send("combined_report").status_code, 404)
        self.assertEqual(self.send("save_marks", 4, participant=pk, marks={key:"12"}).status_code, 200)
        row = next(r for r in self.get().json()["rows"] if r["participant"] == pk)
        self.assertEqual(row["result"]["score"], "60")
        self.assertEqual(self.send("release", 5, confirmed=True, previews={pk:row["preview"]}).status_code, 200)
        result = self.camper().json()["combined"]["result"]
        self.assertNotEqual(snapshot["report_reference"], result["report_reference"])
        self.assertEqual(result["score"], "60")
        events = self.client.get(self.staff_path, {"group":self.group.pk,"history":pk}).json()["events"]
        self.assertEqual(len(events),2)
        self.assertEqual(events[0]["reason"],"Correct recorded mark")
        self.assertEqual(events[1]["reference"],result["report_reference"])
        export = self.send("xlsx", 6, participants=[pk])
        self.assertEqual(export.status_code, 200)
        self.assertEqual(load_workbook(BytesIO(b64decode(export.json()["xlsx"]))).active.max_row, 2)
        pdf = self.send("pdf_bundle", 6, participants=[pk])
        self.assertEqual(pdf.status_code, 200)
        self.assertIn("60 / 100", PdfReader(BytesIO(b64decode(pdf.json()["pdf"]))).pages[0].extract_text())


class MultiImportTests(test_exam_results.CombinedExamTests):
    test_gradebook_identity_zero_release_snapshot_and_reports = None
    test_remote_unheld_never_activates_or_publishes = None
    test_single_paper_private_print_and_hold = None
    test_portal_cannot_access_another_booking_or_gradebook = None

    def test_multiple_subject_sheets_and_suggestions(self):
        from .exam_result_models import ExamProgrammeMark
        from .test_exam_bulk_marks import encode_csv
        self.promote()
        response = self.send("configure", papers=[], oral=[{"name":"Fiqh","total":"20"},{"name":"Hadith","total":"10"}])
        components = [c["id"] for c in response.json()["oral_components"]]
        pk = str(self.item.participant_id)
        path = self.staff_path + "bulk/"
        def submit(action, **fields):
            return self.client.post(path, {"group":self.group.pk,"version":1,"components":components,
                "action":action,**fields},content_type="application/json")
        def file(rows):
            return {"format":"csv","content":encode_csv(rows)}
        files = [file([["Camper UUID","Fiqh (20 marks)"],[pk,"16/20"]]),file([["Camper UUID","Hadith"],[pk,"8"]])]
        preview = submit("preview",files=files)
        self.assertEqual(preview.status_code,200,preview.content)
        self.assertEqual(preview.json()["cells"],2)
        self.assertFalse(ExamProgrammeMark.objects.exists())
        duplicate = submit("preview",files=[files[0],files[0]])
        self.assertIsNone(duplicate.json()["token"])
        self.assertEqual(submit("save",files=files,confirmed=True,token=preview.json()["token"]).status_code,200)
        record = ExamProgrammeMark.objects.get(participant_id=pk)
        self.assertEqual(record.marks,{components[0]:"16",components[1]:"8"})
