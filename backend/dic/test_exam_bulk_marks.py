import base64
import csv
import io
from unittest.mock import patch

from django.test import TestCase, SimpleTestCase, override_settings
from openpyxl import Workbook, load_workbook
from rest_framework.exceptions import ValidationError

from .exam_bulk_marks import read_rows, header_for
from .exam_result_models import ExamProgramme, ExamProgrammeMark
from .launch_models import AcademicAssignment, AcademicClass
from .test_participant_portal import PortalFixtures, TEST_DELIVERY


def encode_csv(rows):
    stream = io.StringIO()
    csv.writer(stream).writerows(rows)
    return base64.b64encode(stream.getvalue().encode()).decode()


def encode_book(book):
    stream = io.BytesIO()
    book.save(stream)
    return base64.b64encode(stream.getvalue()).decode()


@override_settings(**TEST_DELIVERY)
class BulkMarksTests(PortalFixtures, TestCase):
    path = "/api/v1/dic/operations/exam-results/bulk/"

    def setUp(self):
        super().setUp()
        self.group = AcademicClass.objects.create(edition=self.edition, name="Upper")
        self.items = list(self.paid_order.items.all())
        self.other = next(i for i in self.items if i.pk != self.item.pk)
        self.unpaid = self.unpaid_order.items.first()
        for item in self.items + [self.unpaid]:
            AcademicAssignment.objects.create(edition=self.edition, participant=item.participant, academic_class=self.group)
        self.components = [{"id":"f"*32,"name":"Oral Fiqh","total":"20"},
                           {"id":"a"*32,"name":"Qur’an oral","total":"30"}]
        self.plan = ExamProgramme.objects.create(group=self.group, oral_components=self.components)
        self.client.force_login(self.id_manager)

    def promote(self):
        self.id_manager.is_superuser = True
        self.id_manager.save(update_fields=["is_superuser"])

    def submit(self, action, **kwargs):
        body = {"group":self.group.pk,"version":self.plan.version,"action":action,
                "components":[self.components[0]["id"]],**kwargs}
        return self.client.post(self.path, body, content_type="application/json")

    def preview(self, rows, **kwargs):
        return self.submit("preview", format="csv", content=encode_csv(rows), **kwargs)

    def test_permission_template_preview_and_atomic_save(self):
        self.assertEqual(self.submit("template").status_code, 403)
        browser, _ = self.login()
        self.assertEqual(browser.post(self.path, {"group":self.group.pk,"action":"template","version":1},
                         content_type="application/json", HTTP_X_CSRFTOKEN=self.csrf(browser)).status_code, 403)
        self.promote()
        template = self.submit("template")
        self.assertEqual(template.status_code, 200, template.content)
        self.assertIn("no-store", template["Cache-Control"])
        workbook = load_workbook(io.BytesIO(base64.b64decode(template.json()["xlsx"])))
        rows = list(workbook.active.values)
        self.assertEqual(rows[0], ("Camper UUID","Camper name",header_for(self.components[0])))
        self.assertEqual({r[0] for r in rows[1:]}, {str(i.participant_id) for i in self.items})
        existing = ExamProgrammeMark.objects.create(programme=self.plan, participant=self.other.participant,
                                                     marks={self.components[0]["id"]:"7"})
        data = [["Camper UUID","Camper name","Score"],
                [str(self.item.participant_id),self.item.participant.full_name,"0"],
                [str(self.other.participant_id),self.other.participant.full_name,""]]
        upload = {"format":"csv","content":encode_csv(data)}
        preview = self.submit("preview", **upload)
        self.assertEqual(preview.status_code, 200, preview.content)
        self.assertEqual(preview.json()["errors"], [])
        self.assertEqual(preview.json()["cells"], 1)
        self.assertEqual(preview.json()["rows"][0]["changes"], {self.components[0]["id"]:"0"})
        self.assertEqual(ExamProgrammeMark.objects.count(), 1)
        self.assertEqual(self.submit("save", **upload, token=preview.json()["token"]).status_code,400)
        altered = {"format":"csv","content":encode_csv([data[0], [data[1][0],data[1][1],"5"]])}
        self.assertEqual(self.submit("save", **altered, confirmed=True, token=preview.json()["token"]).status_code,400)
        self.assertEqual(ExamProgrammeMark.objects.count(), 1)
        saved = self.submit("save", **upload, token=preview.json()["token"], confirmed=True)
        self.assertEqual(saved.status_code,200,saved.content)
        self.assertEqual(saved.json()["cells"],1)
        record = ExamProgrammeMark.objects.get(programme=self.plan,participant=self.item.participant)
        self.assertEqual(record.marks,{self.components[0]["id"]:"0"})
        self.assertIsNone(record.released)
        self.assertEqual(record.history[-1]["source"],"bulk_import")
        existing.refresh_from_db()
        self.assertEqual(existing.marks,{self.components[0]["id"]:"7"})
        # stale version/duplicate submit cannot reapply changes
        self.assertEqual(self.submit("save", **upload, confirmed=True, token=preview.json()["token"]).status_code,400)
        self.assertEqual(len(ExamProgrammeMark.objects.get(pk=record.pk).history),1)

    def test_teacher_name_match_invalid_and_duplicate_rows_block_entire_file(self):
        self.promote()
        data = [["Full name","Marks"],
                [self.item.participant.full_name,"8"],
                ["No matching camper","9"],
                [self.item.participant.full_name,"10"]]
        preview = self.preview(data)
        self.assertEqual(preview.status_code,200,preview.content)
        self.assertEqual(len(preview.json()["errors"]),2)
        self.assertIsNone(preview.json()["token"])
        self.assertFalse(ExamProgrammeMark.objects.exists())
        outside = self.preview([["Camper UUID","Score"],[str(self.unpaid.participant_id),"2"]])
        self.assertEqual(len(outside.json()["errors"]),1)
        self.assertIsNone(outside.json()["token"])
        too_high = self.preview([["Name","Score"],[self.item.participant.full_name,"20.01"]])
        self.assertEqual(len(too_high.json()["errors"]),1)
        mismatch = self.preview([["UUID","Name","Score"],[str(self.item.participant_id), self.other.participant.full_name,"2"]])
        self.assertEqual(len(mismatch.json()["errors"]),1)
        with patch("dic.exam_results.eligible_people",return_value={
            self.item.participant_id:"Same Name",self.other.participant_id:"Same Name"}):
            ambiguous = self.preview([["Name","Score"],["Same Name","2"]])
        self.assertEqual(len(ambiguous.json()["errors"]),1)
        self.assertIn("ambiguous",ambiguous.json()["errors"][0]["message"])

    def test_excel_multiple_assessments_and_published_lock(self):
        self.promote()
        workbook = Workbook()
        workbook.active.append(["Camper UUID", "Camper name", *[header_for(c) for c in self.components]])
        workbook.active.append([str(self.item.participant_id),self.item.participant.full_name,4.5,0])
        upload = {"format":"xlsx","content":encode_book(workbook),"components":[c["id"] for c in self.components]}
        response = self.submit("preview",**upload)
        self.assertEqual(response.status_code,200,response.content)
        self.assertEqual(response.json()["cells"],2)
        result = self.submit("save",**upload,token=response.json()["token"],confirmed=True)
        self.assertEqual(result.status_code,200,result.content)
        record = ExamProgrammeMark.objects.get(programme=self.plan,participant=self.item.participant)
        self.assertEqual(record.marks,{self.components[0]["id"]:"4.5",self.components[1]["id"]:"0"})
        record.released = {"marks":"4.5","revision":0}
        record.save(update_fields=["released"])
        self.plan.refresh_from_db()
        response = self.preview([["UUID","Score"],[str(self.item.participant_id),"5"]])
        self.assertEqual(len(response.json()["errors"]),1)
        self.assertIsNone(response.json()["token"])
        record.refresh_from_db()
        self.assertEqual(record.marks[self.components[0]["id"]],"4.5")
        self.assertEqual(record.released,{"marks":"4.5","revision":0})


    def test_bulk_later_assessment_preserves_prior_release_until_explicit_revision(self):
        from .exam_subjects import DEFAULT_SCALE
        self.promote()
        older, later = self.components
        older.update(subject="Fiqh", kind="Oral", added_revision=1)
        later.update(subject="Qur’an", kind="Oral", added_revision=2)
        self.plan.oral_components = self.components
        self.plan.papers = {"version":2,"revision":2,"selected":[],"mappings":{},"grade_scale":DEFAULT_SCALE}
        self.plan.save(update_fields=["oral_components","papers"])
        from django.utils import timezone
        snapshot={"report_version":2,"revision":1,"name":self.item.participant.full_name,
                  "class":"Upper","year":2026,"marks":"10","total":"20","percentage":"50",
                  "score":"50","grade":"C","components":[],"subjects":[]}
        record=ExamProgrammeMark.objects.create(programme=self.plan, participant=self.item.participant,
             marks={older["id"]:"10"}, released=snapshot, released_at=timezone.now(), released_by=self.id_manager)
        bad=self.preview([["UUID","Score"],[str(self.item.participant_id),"11"]])
        self.assertEqual(len(bad.json()["errors"]),1)
        self.assertIsNone(bad.json()["token"])
        upload={"format":"csv","content":encode_csv([["UUID","Score"],[str(self.item.participant_id),"0"]]),
                "components":[later["id"]]}
        preview=self.submit("preview",**upload)
        self.assertEqual(preview.status_code,200,preview.content)
        self.assertEqual(preview.json()["cells"],1)
        saved=self.submit("save",**upload,confirmed=True,token=preview.json()["token"])
        self.assertEqual(saved.status_code,200,saved.content)
        record.refresh_from_db()
        self.assertEqual(record.released,snapshot)
        self.assertEqual(record.marks,{older["id"]:"10",later["id"]:"0"})
        path="/api/v1/dic/operations/exam-results/"
        workspace=self.client.get(path,{"group":self.group.pk})
        self.assertEqual(workspace.status_code,200,workspace.content)
        row=next(r for r in workspace.json()["rows"] if r["participant"]==str(self.item.participant_id))
        self.assertTrue(row["ready"])
        self.assertFalse(row["released"])
        self.assertTrue(row["previous_released"])
        self.assertEqual(row["result"]["score"],"20")
        release=self.client.post(path,{"group":self.group.pk,"version":saved.json()["version"],
             "action":"release","confirmed":True,"previews":{row["participant"]:row["preview"]}},content_type="application/json")
        self.assertEqual(release.status_code,200,release.content)
        record.refresh_from_db()
        self.assertEqual(record.released["revision"],2)
        self.assertEqual(record.released["score"],"20")
        self.assertEqual(record.history[-1]["released_snapshot"],snapshot)

class BulkFileParserTests(SimpleTestCase):
    def test_rejects_formulas_and_excessive_rows(self):
        book = Workbook()
        book.active.append(["Name","Score"])
        book.active.append(["Camper","=SUM(1,2)"])
        with self.assertRaises(ValidationError):
            read_rows("xlsx",encode_book(book))
        book = Workbook()
        book.active.append(["Name","Score"])
        book.create_sheet("Second")
        with self.assertRaises(ValidationError):
            read_rows("xlsx",encode_book(book))
        with self.assertRaises(ValidationError):
            read_rows("csv",encode_csv([["Name","Score"]]+[["Camper","1"]]*1001))
        with self.assertRaises(ValidationError):
            read_rows("csv",encode_csv([["Name","Score"],["Camper","=42"]]))
