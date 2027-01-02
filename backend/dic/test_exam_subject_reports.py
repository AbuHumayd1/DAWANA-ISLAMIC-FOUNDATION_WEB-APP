"""Actual isolated database gradebook integration tests."""
from base64 import b64decode
from io import BytesIO
from unittest.mock import patch
from decimal import Decimal

from pypdf import PdfReader

from .exam_result_models import ExamProgrammeMark
from .exam_results import subject
from .exam_subjects import DEFAULT_SCALE, normalized_grade
from . import test_exam_results


class SubjectReportTests(test_exam_results.CombinedExamTests):
    test_gradebook_identity_zero_release_snapshot_and_reports = None
    test_remote_unheld_never_activates_or_publishes = None
    test_single_paper_private_print_and_hold = None
    test_portal_cannot_access_another_booking_or_gradebook = None

    def subject_partner(self, command):
        if command["action"] == "result_policy":
            return {"held": True}
        if command["action"] == "assessment_roster":
            assert command.get("breakdown") is True
            return {"title": "Upper exam", "held": True,
                    "questions": [
                        {"id": 101, "number": 1, "text": "First verified question", "total": "2", "section": "Fiqh"},
                        {"id": 102, "number": 2, "text": "Second verified question", "total": "1"},
                        {"id": 103, "number": 3, "text": "Third verified question", "total": "1"}],
                    "rows": [{"subject": subject(self.edition.pk, self.item.participant_id),
                              "name": "Do not join names", "state": "submitted", "entry": 9,
                              "result": {"marks": "3", "total": "4", "percentage": "75"},
                              "question_marks": [{"id": 101, "marks": "2", "total": "2"},
                                                 {"id": 102, "marks": "0", "total": "1"},
                                                 {"id": 103, "marks": "1", "total": "1"}]}]}
        return {"state": "submitted", "result": {"marks": "3", "total": "4", "percentage": "75"}}

    def draft(self, **extra):
        metadata = self.client.get(self.staff_path, {"group": self.group.pk, "paper": 37})
        self.assertEqual(metadata.status_code, 200, metadata.content)
        payload = metadata.json()
        self.assertEqual(set(payload), {"exam", "questions", "digest"})
        self.assertEqual([q["id"] for q in payload["questions"]], [101, 102, 103])
        self.assertNotIn("question_marks", str(payload))
        return {"papers": [37], "subject_mode": True, "mapping_confirmed": True,
                "grade_scale": dict(DEFAULT_SCALE), "grading_mode": "raw",
                "paper_mappings": {"37": {"digest": payload["digest"], "ranges": [
                    {"start": 1, "end": 1, "subject": "Fiqh"},
                    {"start": 2, "end": 2, "subject": "Hadith"},
                    {"start": 3, "end": 3, "subject": "Fiqh"}]}},
                "oral": [{"name": "Oral Fiqh", "subject": "fiqh", "kind": "Oral", "total": "6"},
                         {"name": "Written Qur’an", "subject": "Qur’an", "kind": "Written", "total": "10"}], **extra}

    def row(self):
        data = self.get().json()
        return next(row for row in data["rows"] if row["participant"] == str(self.item.participant_id))

    def extract(self, response):
        self.assertEqual(response.status_code, 200, response.content)
        return " ".join(page.extract_text() for page in PdfReader(BytesIO(b64decode(response.json()["pdf"]))).pages)

    @patch("dic.exams.exchange")
    def test_subject_mapping_normalized_release_and_later_revision(self, exchange):
        exchange.side_effect = self.subject_partner
        self.assertEqual(self.client.get(self.staff_path, {"group": self.group.pk, "paper": 37}).status_code, 403)
        self.promote()
        self.assertEqual(self.client.get(self.staff_path, {"group": self.group.pk, "paper": 38}).status_code, 404)
        payload = self.draft()
        self.assertEqual(self.send("configure", **{**payload, "mapping_confirmed": False}).status_code, 400)
        gap = {"37": {**payload["paper_mappings"]["37"], "ranges": [{"start": 1, "end": 2, "subject": "Fiqh"}]}}
        self.assertEqual(self.send("configure", **{**payload, "paper_mappings": gap}).status_code, 400)
        overlap = {"37": {**payload["paper_mappings"]["37"], "ranges": [
            {"start": 1, "end": 3, "subject": "Fiqh"}, {"start": 2, "end": 2, "subject": "Hadith"}]}}
        self.assertEqual(self.send("configure", **{**payload, "paper_mappings": overlap}).status_code, 400)
        wrong_digest = {"37": {**payload["paper_mappings"]["37"], "digest": "stale"}}
        self.assertEqual(self.send("configure", **{**payload, "paper_mappings": wrong_digest}).status_code, 400)
        self.assertEqual(self.send("configure", **{**payload, "grade_scale": {**DEFAULT_SCALE, "A": "40"}}).status_code, 400)
        setup = self.send("configure", **payload)
        self.assertEqual(setup.status_code, 200, setup.content)
        components = setup.json()["oral_components"]
        oral, written = [c["id"] for c in components]
        self.assertFalse(self.row()["ready"])
        self.assertEqual(self.camper().json()["combined"]["state"], "pending")
        self.assertNotIn("First verified question", str(self.camper().json()))
        saved = self.send("save_marks", 1, participant=str(self.item.participant_id), marks={oral: "4", written: "8"})
        self.assertEqual(saved.status_code, 200, saved.content)
        row = self.row()
        self.assertTrue(row["ready"])
        result = row["result"]
        self.assertEqual((result["marks"], result["total"], result["score"], result["grade"]), ("15", "20", "75", "A"))
        subjects = {s["name"]: s for s in result["subjects"]}
        self.assertEqual(subjects["Fiqh"], {"name": "Fiqh", "marks": "7", "total": "9", "score": "77.78", "grade": "A"})
        self.assertEqual(subjects["Hadith"], {"name": "Hadith", "marks": "0", "total": "1", "score": "0", "grade": "F"})
        self.assertEqual(subjects["Qur’an"]["score"], "80")
        def inconsistent(command):
            data = self.subject_partner(command)
            if command["action"] == "assessment_roster":
                data["rows"][0]["question_marks"][0]["marks"] = "1"
            return data
        exchange.side_effect = inconsistent
        self.assertFalse(self.row()["ready"])
        self.assertEqual(self.send("release", 2, confirmed=True, previews={row["participant"]: row["preview"]}).status_code, 400)
        exchange.side_effect = self.subject_partner
        row = self.row()
        report = self.extract(self.send("pdf", 2, participant=row["participant"]))
        for value in ("Academic report sheet", "75 / 100", "Fiqh", "Hadith", "77.78", "Grade"):
            self.assertIn(value, report)
        class_report = self.extract(self.send("pdf", 2))
        self.assertIn("75 / 100", class_report)
        self.assertIn("15 / 20", class_report)
        released = self.send("release", 2, confirmed=True, previews={row["participant"]: row["preview"]})
        self.assertEqual(released.status_code, 200, released.content)
        snapshot = self.camper().json()["combined"]["result"]
        self.assertEqual((snapshot["score"], snapshot["revision"]), ("75", 1))
        self.assertFalse(any(word in str(snapshot) for word in ("question_subjects", "question_marks", "First verified question")))
        self.assertIn("75 / 100", self.extract(self.camper_send("combined_report")))
        other = next(i for i in self.items if i.pk != self.item.pk)
        self.assertEqual(self.camper(other).json()["combined"]["state"], "pending")
        revised_payload = {**payload, "oral": components + [
            {"name": "Oral Hadith Abuja", "subject": "Hadith", "kind": "Oral", "total": "10"}], "revise": True}
        revised = self.send("configure", 3, **revised_payload)
        self.assertEqual(revised.status_code, 200, revised.content)
        new_id = revised.json()["oral_components"][-1]["id"]
        current = self.camper().json()["combined"]
        self.assertEqual(current["result"], snapshot)
        self.assertTrue(current["revision_pending"])
        self.assertFalse(self.row()["ready"])
        # A later remote regrade is not a correction to the already
        # published subject marks. The revision uses the old CBT snapshot.
        def later_regrade(command):
            data = self.subject_partner(command)
            if command["action"] == "assessment_roster":
                data["rows"][0]["result"] = {"marks": "2", "total": "4", "percentage": "50"}
                data["rows"][0]["question_marks"][0]["marks"] = "1"
            return data
        exchange.side_effect = later_regrade
        self.assertEqual(self.send("save_marks", 4, participant=row["participant"], marks={oral: "5"}).status_code, 400)
        self.assertEqual(self.send("save_marks", 4, participant=row["participant"], marks={new_id: "0"}).status_code, 200)
        updated = self.row()
        self.assertTrue(updated["ready"])
        self.assertEqual((updated["result"]["score"], updated["result"]["grade"]), ("50", "C"))
        self.assertEqual(self.camper().json()["combined"]["result"], snapshot)
        response = self.send("release", 5, confirmed=True, previews={updated["participant"]: updated["preview"]})
        self.assertEqual(response.status_code, 200, response.content)
        final = self.camper().json()["combined"]["result"]
        self.assertEqual((final["score"], final["grade"], final["revision"]), ("50", "C", 2))
        record = ExamProgrammeMark.objects.get(participant=self.item.participant)
        self.assertEqual([entry["released_snapshot"] for entry in record.history if "released_snapshot" in entry], [snapshot])
        self.assertIn("50 / 100", self.extract(self.camper_send("combined_report")))

    @patch("dic.exams.exchange")
    def test_all_class_pdf_only_exam_participants_and_no_publication(self, exchange):
        from .exam_result_models import ExamProgramme
        from .launch_models import AcademicAssignment
        from .exams import ExamUnavailable

        exchange.side_effect = self.subject_partner
        request = {"action": "all_class_pdf", "year": self.edition.year}
        export = lambda: self.client.post(self.staff_path, request, content_type="application/json")
        self.assertEqual(export().status_code, 403)
        self.promote()
        self.assertEqual(export().status_code, 400)  # unconfigured exam
        setup = self.send("configure", **self.draft())
        self.assertEqual(setup.status_code, 200, setup.content)
        other = next(i for i in self.items if i.pk != self.item.pk)
        assignment = AcademicAssignment.objects.get(edition=self.edition, participant=other.participant)
        assignment.academic_class = self.other_group
        assignment.save()
        lower_plan = ExamProgramme.objects.create(group=self.other_group, papers=[],
            oral_components=[{"id": "oral1", "name": "Oral Qur’an", "total": "50"}])
        before = ExamProgrammeMark.objects.count()
        response = export()
        self.assertEqual(response.status_code, 200, response.content)
        text = self.extract(response)
        self.assertIn("Upper", text)
        self.assertIn("Lower", text)
        self.assertIn(self.item.participant.full_name, text)
        self.assertIn("Fiqh", text)
        self.assertIn("Hadith", text)
        self.assertIn("Pending", text)
        self.assertIn("Overall /100", text)
        self.assertEqual(text.count(self.item.participant.full_name), 1)
        self.assertNotIn(str(self.item.participant_id), text)
        self.assertNotIn("Written Qur’an", text)  # subject label, not repeated component details
        self.assertNotIn("Remark / status", text)
        self.assertNotIn(other.participant.full_name, text)
        self.assertNotIn(self.unpaid.participant.full_name, text)
        self.assertIn("no-store", response["Cache-Control"])
        self.assertEqual(ExamProgrammeMark.objects.count(), before)
        ExamProgrammeMark.objects.create(programme=lower_plan, participant=other.participant, marks={"oral1": "0"})
        response = export()
        text = self.extract(response)
        self.assertIn(other.participant.full_name, text)  # zero is a recorded mark
        self.assertIn("Oral", text)
        self.assertEqual(ExamProgrammeMark.objects.filter(released__isnull=False).count(), 0)
        # A submitted attempt without a result remains in the report, pending.
        def pending(command):
            payload = self.subject_partner(command)
            if command["action"] == "assessment_roster":
                payload["rows"][0]["result"] = None
            return payload
        exchange.side_effect = pending
        self.assertIn(self.item.participant.full_name, self.extract(export()))
        exchange.side_effect = ExamUnavailable()
        self.assertEqual(export().status_code, 503)  # no silently incomplete PDF
        self.assertEqual(self.browser.post(self.staff_path, request, content_type="application/json",
            HTTP_X_CSRFTOKEN=self.csrf(self.browser)).status_code, 403)

    def test_compact_pdf_uses_subject_scores_once_and_keeps_zero_and_pending(self):
        from .exam_report import all_class_report
        def row(name, score, mark, grade):
            return {"participant": "private-id", "name": name, "released": True,
                    "result": {"camper_id": "PRIVATE-CAMPER-ID", "house": "PRIVATE-HOUSE",
                               "remarks": "PRIVATE-REMARK", "score": score, "percentage": score,
                               "position": 1 if score is not None else None, "grade": grade,
                               "subjects": [{"name": "Fiqh", "score": mark},
                                            {"name": "Qur’an", "score": "98"}],
                               "components": [{"name": "Repeated CBT paper detail", "kind": "CBT",
                                               "subject": "Fiqh", "marks": "40", "total": "60"}]}}
        response = all_class_report([("Da’wah", [row("Example Camper Alpha", "78.25", "66.67", "A"),
                                    row("Example Camper Beta", None, "0", None)])], 2026)
        pdf = PdfReader(BytesIO(b64decode(response.data["pdf"])))
        self.assertEqual(len(pdf.pages), 1)
        text = pdf.pages[0].extract_text()
        for phrase in ("Example Camper Alpha", "Example Camper Beta", "Fiqh /100", "Qur’an /100",
                       "Overall /100", "78.25", "66.67", "Pending"):
            self.assertIn(phrase, text)
        self.assertIn("0", text.split("Example Camper Beta")[1])
        self.assertEqual(text.count("Fiqh /100"), 1)
        for phrase in ("PRIVATE-CAMPER-ID", "PRIVATE-HOUSE", "PRIVATE-REMARK", "Repeated CBT paper detail", "40/60"):
            self.assertNotIn(phrase, text)
        self.assertIn("no-store", response["Cache-Control"])

    def test_half_up_boundary_matches_madaar(self):
        self.assertEqual(normalized_grade(Decimal("13999"), Decimal("20000"), DEFAULT_SCALE), ("70", "A"))

    def test_legacy_draft_marks_preserved_on_subject_upgrade(self):
        self.promote()
        result = self.send("configure", oral=[{"name": "Oral Qur’an", "total": "20"}], papers=[])
        self.assertEqual(result.status_code, 200, result.content)
        old = result.json()["oral_components"][0]
        self.assertEqual(self.send("save_marks", 1, participant=str(self.item.participant_id), marks={old["id"]: "13"}).status_code, 200)
        result = self.send("configure", 2, oral=[{**old, "subject": "Qur’an", "kind": "Oral"}], papers=[],
                           subject_mode=True, paper_mappings={}, mapping_confirmed=True, grade_scale=dict(DEFAULT_SCALE))
        self.assertEqual(result.status_code, 200, result.content)
        self.assertEqual(self.row()["oral_marks"][old["id"]], "13")
        self.assertEqual((self.row()["result"]["score"], self.row()["result"]["grade"]), ("65", "B"))
