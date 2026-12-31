from base64 import b64decode
from io import BytesIO
import json
import os
from unittest.mock import patch

from django.test import SimpleTestCase, TestCase, override_settings
from pypdf import PdfReader

from .exam_result_models import ExamProgramme, ExamProgrammeMark
from .exam_results import subject
from .launch_models import AcademicAssignment, AcademicClass
from .test_participant_portal import PortalFixtures, TEST_DELIVERY


@override_settings(**TEST_DELIVERY)
class CombinedExamTests(PortalFixtures, TestCase):
    staff_path = "/api/v1/dic/operations/exam-results/"
    camper_path = "/api/v1/dic/participant/exams/"

    def setUp(self):
        super().setUp()
        self.group = AcademicClass.objects.create(edition=self.edition, name="Upper")
        self.other_group = AcademicClass.objects.create(edition=self.edition, name="Lower")
        self.items = list(self.paid_order.items.all())
        for item in self.items:
            AcademicAssignment.objects.create(edition=self.edition, participant=item.participant, academic_class=self.group)
        self.unpaid = self.unpaid_order.items.first()
        AcademicAssignment.objects.create(edition=self.edition, participant=self.unpaid.participant, academic_class=self.group)
        self.enterContext(patch.dict(os.environ, DIC_MADAAR_EXAMS=json.dumps([
            {"class": self.group.pk, "edition": self.edition.pk, "exam": 37, "title": "Upper exam"},
            {"class": self.other_group.pk, "edition": self.edition.pk, "exam": 38, "title": "Lower exam"},
        ])))
        self.browser, _ = self.login()
        self.client.force_login(self.id_manager)

    def promote(self):
        self.id_manager.is_superuser = True
        self.id_manager.save(update_fields=["is_superuser"])

    def get(self):
        return self.client.get(self.staff_path, {"group": self.group.pk})

    def send(self, action, version=0, **fields):
        return self.client.post(self.staff_path, {"group": self.group.pk, "action": action,
            "version": version, **fields}, content_type="application/json")

    def camper(self, item=None):
        return self.browser.get(self.camper_path, {"item": (item or self.item).pk})

    def camper_send(self, action, item=None, **fields):
        return self.browser.post(self.camper_path, {"item": (item or self.item).pk,
            "action": action, **fields}, content_type="application/json", HTTP_X_CSRFTOKEN=self.csrf(self.browser))

    def partner(self, command):
        if command["action"] == "result_policy":
            self.assertEqual(command["officer"], self.id_manager.pk)
            return {"held": True}
        if command["action"] == "assessment_roster":
            self.assertEqual(command["exam"], 37)
            return {"title": "Upper exam", "held": True, "rows": [
                {"subject": subject(self.edition.pk, self.item.participant_id),
                 "name": "Forged same name should never be joined", "entry": 9, "state": "submitted",
                 "result": {"marks": "40", "total": "60", "percentage": "66.67", "grade": "A"}}]}
        return {"state": "submitted", "result": {"marks": "40", "total": "60", "percentage": "66.67"}}

    @patch("dic.exams.exchange")
    def test_gradebook_identity_zero_release_snapshot_and_reports(self, exchange):
        exchange.side_effect = self.partner
        self.assertEqual(self.get().status_code, 403)
        self.assertEqual(self.send("configure", papers=[37], oral=[]).status_code, 403)
        self.promote()
        self.assertEqual(self.send("configure", papers=[38], oral=[]).status_code, 400)
        setup = self.send("configure", papers=[37], oral=[{"name": "Oral fiqh", "total": "20"}])
        self.assertEqual(setup.status_code, 200, setup.content)
        data = setup.json()
        comp = data["oral_components"][0]["id"]
        self.assertEqual(self.get().status_code, 200)
        workspace = self.get().json()
        self.assertEqual({row["participant"] for row in workspace["rows"]}, {str(i.participant_id) for i in self.items})
        row = next(r for r in workspace["rows"] if r["participant"] == str(self.item.participant_id))
        self.assertEqual(row["result"]["components"][0]["marks"], "40")
        self.assertNotIn("Forged", row["name"])
        self.assertFalse(row["ready"])
        self.assertEqual(self.camper().json()["combined"], {"state": "pending", "result": None})
        self.assertTrue(self.camper().json()["exams"][0]["results_held"])
        self.assertIsNone(self.camper_send("status", exam=37).json()["result"])
        self.assertEqual(self.camper_send("report", exam=37).status_code, 404)
        self.assertEqual(self.camper_send("combined_report").status_code, 404)
        self.assertEqual(self.send("save_marks", 1, participant=str(self.unpaid.participant_id), marks={comp: "1"}).status_code, 404)
        self.assertEqual(self.send("save_marks", 1, participant=4, marks={comp: "1"}).status_code, 400)
        self.assertEqual(self.send("save_marks", 1, participant="invalid-uuid", marks={comp: "1"}).status_code, 400)
        self.assertEqual(self.send("pdf", 1, participant=str(self.unpaid.participant_id)).status_code, 404)
        self.assertEqual(self.send("pdf", 1, participant=4).status_code, 400)
        self.assertEqual(self.send("save_marks", 1, participant=str(self.item.participant_id), marks={comp: "21"}).status_code, 400)
        saved = self.send("save_marks", 1, participant=str(self.item.participant_id), marks={comp: "0"})
        self.assertEqual(saved.status_code, 200, saved.content)
        self.assertEqual(saved.json()["oral_marks"][comp], "0")
        self.assertEqual(self.send("save_marks", 1, participant=str(self.item.participant_id), marks={comp: "2"}).status_code, 400)
        workspace = self.get().json()
        row = next(r for r in workspace["rows"] if r["participant"] == str(self.item.participant_id))
        self.assertEqual((row["result"]["marks"], row["result"]["total"], row["result"]["percentage"]), ("40", "80", "50"))
        self.assertTrue(row["ready"])
        pdf = self.send("pdf", 2)
        self.assertEqual(pdf.status_code, 200, pdf.content)
        text = " ".join(page.extract_text() for page in PdfReader(BytesIO(b64decode(pdf.json()["pdf"]))).pages)
        self.assertIn("40 / 80", text)
        self.assertIn("Pending", text)
        self.assertIn("Oral fiqh", text)
        individual = self.send("pdf", 2, participant=row["participant"])
        self.assertEqual(individual.status_code, 200, individual.content)
        individual_text = " ".join(page.extract_text() for page in PdfReader(BytesIO(b64decode(individual.json()["pdf"]))).pages)
        self.assertIn(self.item.participant.full_name, individual_text)
        self.assertNotIn(next(i.participant.full_name for i in self.items if i.pk != self.item.pk), individual_text)
        self.assertIn("Overall percentage: 50%", individual_text)
        self.assertEqual(self.send("release", 2, previews={str(row["participant"]): row["preview"]}).status_code, 400)
        self.assertEqual(self.send("release", 2, confirmed=True, previews={str(row["participant"]): "stale"}).status_code, 400)
        self.assertEqual(self.send("release", 2, confirmed=True, previews={"4": row["preview"]}).status_code, 400)
        self.assertEqual(self.send("release", 2, confirmed=True, previews={str(self.unpaid.participant_id): row["preview"]}).status_code, 400)
        published = self.send("release", 2, confirmed=True, previews={str(row["participant"]): row["preview"]})
        self.assertEqual(published.status_code, 200, published.content)
        self.assertEqual(published.json()["released"], 1)
        self.assertEqual(self.camper().json()["combined"]["result"]["marks"], "40")
        other = next(i for i in self.items if i.pk != self.item.pk)
        self.assertEqual(self.camper(other).json()["combined"]["state"], "pending")
        self.assertEqual(self.camper_send("combined_report", other).status_code, 404)
        report = self.camper_send("combined_report")
        self.assertEqual(report.status_code, 200)
        text = " ".join(p.extract_text() for p in PdfReader(BytesIO(b64decode(report.json()["pdf"]))).pages)
        self.assertIn("Overall percentage: 50%", text)
        self.assertIn("Oral fiqh", text)
        self.assertIn("no-store", report["Cache-Control"])
        self.assertEqual(self.send("save_marks", 3, participant=str(self.item.participant_id), marks={comp: "3"}).status_code, 400)
        self.assertEqual(self.send("configure", 3, papers=[], oral=[{"name": "New", "total": "10"}]).status_code, 400)
        self.assertEqual(ExamProgrammeMark.objects.get(participant=self.item.participant).released["marks"], "40")
        # A later partner correction never silently changes a released report.
        exchange.side_effect = None
        exchange.return_value = {"title": "Upper exam", "held": True, "rows": []}
        self.assertEqual(next(r for r in self.get().json()["rows"] if r["participant"] == str(self.item.participant_id))["result"]["marks"], "40")
        self.assertEqual(self.camper().json()["combined"]["result"]["marks"], "40")
        # A class correction doesn't hide a released report even if the new
        # class has its own pending assessment programme.
        ExamProgramme.objects.create(group=self.other_group, papers=[38])
        assignment = AcademicAssignment.objects.get(edition=self.edition, participant=self.item.participant)
        assignment.academic_class = self.other_group
        assignment.save()
        historical = self.camper().json()["combined"]
        self.assertEqual(historical["result"]["marks"], "40")
        self.assertTrue(historical["current_pending"])
        self.assertEqual(self.camper_send("combined_report").status_code, 200)

    @patch("dic.exams.exchange")
    def test_remote_unheld_never_activates_or_publishes(self, exchange):
        self.promote()
        exchange.return_value = {"held": False}
        self.assertEqual(self.send("configure", papers=[37], oral=[]).status_code, 503)
        self.assertFalse(ExamProgramme.objects.exists())

    @patch("dic.exams.exchange")
    def test_single_paper_private_print_and_hold(self, exchange):
        self.promote()
        path = "/api/v1/dic/operations/exams/"
        exchange.side_effect = self.partner
        response = self.client.post(path, {"action": "print_scores", "exam": 37}, content_type="application/json")
        self.assertEqual(response.status_code, 200, response.content)
        pdf = PdfReader(BytesIO(b64decode(response.json()["pdf"])))
        self.assertIn("40 / 60", " ".join(p.extract_text() for p in pdf.pages))
        response = self.client.post(path, {"action": "result_policy", "operation": "hold", "exam": 37}, content_type="application/json")
        self.assertEqual(response.json(), {"held": True})
        self.assertIsNone(self.camper_send("status", exam=37).json()["result"])

    def test_portal_cannot_access_another_booking_or_gradebook(self):
        self.assertEqual(self.camper(self.unpaid).status_code, 404)
        self.assertEqual(self.camper_send("combined_report", self.unpaid).status_code, 404)
        self.assertEqual(self.browser.get(self.staff_path, {"group": self.group.pk}).status_code, 403)


class GradebookMigrationTests(SimpleTestCase):
    def test_uuid_candidate_identity_and_publication_hash(self):
        from uuid import uuid4
        from rest_framework.exceptions import ValidationError
        from .exam_results import publication_hash, participant_uuid
        person = uuid4()
        self.assertEqual(participant_uuid(str(person)), person)
        self.assertEqual(publication_hash(1, person, {"marks": "0"}), publication_hash(1, str(person), {"marks": "0"}))
        self.assertNotEqual(publication_hash(1, person, {"marks": "0"}), publication_hash(1, uuid4(), {"marks": "0"}))
        for invalid in (1, None, {}, "4", "bad-uuid"):
            with self.subTest(invalid=invalid), self.assertRaises(ValidationError):
                participant_uuid(invalid)

    def test_exact_nonpromoting_guard_and_unchanged_migration(self):
        from django.db.migrations.loader import MigrationLoader
        from config.dic2026_exam_programme import TARGET, verify_plan, validate_approval
        from config.integrated_schema_recovery import Stop
        migration = MigrationLoader(None).graph.nodes[TARGET]
        verify_plan([(migration, False)])
        with self.assertRaises(Stop):
            verify_plan([(migration, True)])
        with self.assertRaises(Stop):
            verify_plan([(migration, False), (migration, False)])
        with self.assertRaises(Stop):
            validate_approval({}, "config.settings.render", {})


    def test_class_pdf_paginates_all_scores_with_branding(self):
        from .exam_report import combined_report
        rows = [{"name": f"Synthetic Camper {i:03}", "released": False,
                 "result": {"marks": "42", "total": "80", "percentage": "52.5",
                            "components": [{"kind": "CBT", "name": "CBT", "marks": "40", "total": "60"},
                                           {"kind": "Oral", "name": "Oral", "marks": "2", "total": "20"}]}}
                for i in range(1, 81)]
        response = combined_report(rows, "Upper", 2026, private=True)
        raw = b64decode(response.data["pdf"])
        self.assertIn(b"/Image", raw)
        pages = PdfReader(BytesIO(raw)).pages
        self.assertGreater(len(pages), 1)
        text = " ".join(page.extract_text() for page in pages)
        self.assertIn("Synthetic Camper 001", text)
        self.assertIn("Synthetic Camper 080", text)
        self.assertIn("42 / 80", text)
        self.assertIn("CONFIDENTIAL STAFF COPY", text)
        self.assertIn("no-store", response["Cache-Control"])
