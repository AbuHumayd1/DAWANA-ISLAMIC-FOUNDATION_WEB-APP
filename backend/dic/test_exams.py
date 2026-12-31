import hmac
import json
import os
from unittest.mock import patch

from django.test import TestCase, override_settings

from .launch_models import AcademicAssignment, AcademicClass
from .test_participant_portal import PortalFixtures, TEST_DELIVERY


@override_settings(**TEST_DELIVERY)
class ExamPortalTests(PortalFixtures, TestCase):
    path = "/api/v1/dic/participant/exams/"

    def setUp(self):
        super().setUp()
        group = AcademicClass.objects.create(edition=self.edition, name="Upper")
        self.assignment = AcademicAssignment.objects.create(edition=self.edition,
            participant=self.item.participant, academic_class=group)
        offerings = [{"class": group.pk, "edition": self.edition.pk, "exam": 37, "title": "Upper exam"}]
        self.enterContext(patch.dict(os.environ, DIC_MADAAR_EXAMS=json.dumps(offerings),
            DIC_MADAAR_API="https://api.example.test", DIC_MADAAR_PLAYER="https://player.example.test",
            DIC_MADAAR_KEY="k"*40))
        self.browser, _ = self.login()

    def command(self, **kwargs):
        body = {"action": "register", "item": self.item.pk, "exam": 37}
        body.update(kwargs)
        return self.browser.post(self.path, body, content_type="application/json",
            HTTP_X_CSRFTOKEN=self.csrf(self.browser))

    @patch("dic.exams.requests.post")
    def test_registration_and_launch(self, post):
        response = self.browser.get(self.path, {"item": self.item.pk})
        self.assertEqual(response.json()["exams"], [{"exam": 37, "title": "Upper exam", "open": True}])
        post.return_value.status_code = 200
        post.return_value.json.return_value = {"state": "registered", "private": "internal"}
        response = self.command(subject="forged", name="other")
        self.assertEqual(response.status_code, 200, response.content)
        self.assertNotIn("private", response.json())
        self.assertIn("no-store", response["Cache-Control"])
        sent = post.call_args.kwargs
        headers = sent["headers"]
        command = json.loads(sent["data"])
        self.assertEqual(command["name"], self.item.participant.full_name)
        self.assertEqual(len(command["subject"]), 64)
        self.assertEqual(set(command), {"exam", "action", "name", "subject"})
        message = ("portal-v1.dic." + headers["X-Time"] + ".").encode()+sent["data"]
        self.assertEqual(headers["X-Signature"], hmac.digest(b"k"*40, message, "sha256").hex())
        post.return_value.json.return_value = {"ticket": "a"*43}
        self.assertEqual(self.command(action="launch").json()["url"],
                         "https://player.example.test/take-exam/portal#"+"a"*43)

    @patch("dic.exams.requests.post")
    def test_denials(self, post):
        self.assertEqual(self.command(exam=38).status_code, 404)
        self.assertEqual(self.command(item=self.item.pk+100000).status_code, 404)
        self.assertEqual(self.command(action="roster").status_code, 400)
        self.assertEqual(self.browser.post(self.path, {}, content_type="application/json").status_code, 403)
        self.assignment.delete()
        self.assertEqual(self.command().status_code, 404)
        self.client.force_login(self.id_manager)
        self.assertEqual(self.client.get("/api/v1/dic/operations/exams/").status_code, 403)
        post.assert_not_called()

    @patch("dic.exams.requests.post")
    def test_admin_roster_and_no_private_fields(self, post):
        self.id_manager.is_superuser = True
        self.id_manager.save(update_fields=["is_superuser"])
        self.client.force_login(self.id_manager)
        post.return_value.status_code = 200
        post.return_value.json.return_value = {"title": "Upper exam", "held": True, "rows": [
            {"name": "Test", "state": "submitted", "private": "internal", "result": None}]}
        response = self.client.get("/api/v1/dic/operations/exams/?exam=37")
        self.assertEqual(response.status_code, 200, response.content)
        self.assertEqual(response.json()["rows"], [{"name": "Test", "state": "submitted", "result": None}])
        self.assertEqual(json.loads(post.call_args.kwargs["data"]), {"exam": 37, "action": "assessment_roster", "officer": self.id_manager.pk})

    @patch("dic.exams.exchange")
    def test_reinstatement_verifies_identity_result_privacy_and_superuser(self, exchange):
        from .exam_results import subject
        from .exam_result_models import ExamProgramme, ExamProgrammeMark
        from .models import DICAdminAuditEvent
        path = "/api/v1/dic/operations/exams/"
        roster = {"held": True, "title": "Upper exam", "rows": [
            {"entry": 8, "subject": subject(self.edition.pk, self.item.participant_id),
             "name": "Test", "state": "submitted", "result": {"marks": "1"},
             "reinstatement": {"attempt": 100, "remaining_seconds": 180, "private": "not projected"}}]}
        response = {"attempt": 101, "remaining_seconds": 180, "expires_at": "2026-12-31T18:00:00Z"}
        exchange.side_effect = lambda cmd: roster if cmd["action"] == "assessment_roster" else response
        def send(**kwargs):
            data = {"action": "reinstate", "exam": 37, "entry": 8, "expected_attempt": 100,
                    "reason": "accidental_exit", "confirmed": True, **kwargs}
            return self.client.post(path, data, content_type="application/json")
        self.client.force_login(self.id_manager)
        self.assertEqual(send().status_code, 403)
        exchange.assert_not_called()
        self.id_manager.is_superuser = True
        self.id_manager.save(update_fields=["is_superuser"])
        self.assertEqual(send(confirmed=False).status_code, 400)
        self.assertEqual(send(reason="arbitrary").status_code, 400)
        self.assertEqual(send(exam=999).status_code, 404)
        exchange.assert_not_called()
        self.assertEqual(send(entry=999).status_code, 404)
        self.assertEqual(send(expected_attempt=999).status_code, 400)
        roster["held"] = False
        self.assertEqual(send().status_code, 400)
        roster["held"] = True
        self.assertEqual(self.client.get(path+"?exam=37").json()["rows"][0]["reinstatement"],
                         {"attempt": 100, "remaining_seconds": 180})
        self.assertNotIn("reinstatement", self.command(action="status").json())
        old_subject = roster["rows"][0]["subject"]
        roster["rows"][0]["subject"] = "a" * 64
        self.assertEqual(send().status_code, 403)
        roster["rows"][0]["subject"] = old_subject
        plan = ExamProgramme.objects.create(group=self.assignment.academic_class, papers=[37])
        record = ExamProgrammeMark.objects.create(programme=plan, participant_id=self.item.participant_id,
                                                  released={"total": "100"})
        self.assertEqual(send().status_code, 400)
        self.assertEqual(exchange.call_args.args[0]["action"], "assessment_roster")
        record.released = None
        record.save(update_fields=["released"])
        result = send(officer=999)
        self.assertEqual(result.status_code, 200, result.content)
        self.assertEqual(result.json(), response)
        self.assertEqual(exchange.call_args.args[0], {"action": "reinstate", "exam": 37, "entry": 8,
            "expected_attempt": 100, "reason": "accidental_exit", "confirmed": True,
            "officer": self.id_manager.pk})
        event = DICAdminAuditEvent.objects.get(action="exam.reinstate")
        self.assertEqual(event.details["previous_attempt"], 100)
        self.assertEqual(event.details["continuation_attempt"], 101)
        plan.refresh_from_db()
        self.assertEqual(plan.version, 2)

    def test_exam_session_throttle_is_separate_on_shared_wifi(self):
        from .exams import COOKIE, ExamSessionThrottle, ExamNetworkThrottle
        from rest_framework.test import APIRequestFactory
        request = APIRequestFactory().get(self.path)
        request.COOKIES[COOKIE] = "first-camper"
        first = ExamSessionThrottle().get_cache_key(request, None)
        shared = ExamNetworkThrottle().get_cache_key(request, None)
        request.COOKIES[COOKIE] = "next-camper"
        self.assertNotIn("first-camper", first)
        self.assertNotEqual(ExamSessionThrottle().get_cache_key(request, None), first)
        self.assertEqual(ExamNetworkThrottle().get_cache_key(request, None), shared)

    @patch("dic.exams.exchange")
    def test_admin_links_only_catalogue_papers_and_closes_registration(self, exchange):
        from .models import DICAdminAuditEvent
        path = "/api/v1/dic/operations/exams/"
        payload = {"action": "open", "group": self.assignment.academic_class_id,
                   "exam": 42, "title": "forged"}
        def save(**extra):
            return self.client.post(path, {**payload, **extra}, content_type="application/json")
        self.client.force_login(self.id_manager)
        self.assertEqual(save().status_code, 403)
        self.assertEqual(self.client.get(path+"?catalogue=1").status_code, 403)
        exchange.assert_not_called()
        self.id_manager.is_superuser = True
        self.id_manager.save(update_fields=["is_superuser"])
        self.assertIn(payload["group"], [c["id"] for c in self.client.get(path).json()["classes"]])
        exchange.return_value = {"exams": [{"exam": 42, "title": "Real paper"}]}
        self.assertEqual(save(exam=3).status_code, 400)
        self.assertEqual(save(group=99999).status_code, 400)
        self.assertEqual(save().json()["title"], "Real paper")
        self.assertEqual(save().status_code, 200)
        self.assertEqual(DICAdminAuditEvent.objects.filter(action="exam.registration").count(), 1)
        other = AcademicClass.objects.create(edition=self.edition, name="Lower")
        self.assertEqual(save(group=other.pk).status_code, 400)
        self.assertEqual(self.browser.get(self.path, {"item": self.item.pk}).json()["exams"][-1]["exam"], 42)
        exchange.return_value = {"hall_open": False, "hall_code": None, "hall_expires_at": None}
        self.assertEqual(save(action="close").status_code, 200)
        self.assertEqual(exchange.call_args.args[0]["operation"], "close")
        exchange.reset_mock()
        self.assertEqual(self.command(exam=42).status_code, 400)
        exchange.assert_not_called()
        exchange.return_value = {"state": "open"}
        self.assertEqual(self.command(exam=42, action="status").json()["state"], "closed")
        exchange.return_value = {"state": "submitted", "result": {"marks": "12"}}
        self.assertEqual(self.command(exam=42, action="status").json()["result"]["marks"], "12")
        self.assignment.academic_class = other
        self.assignment.save()
        self.assertEqual(self.command(exam=42, action="status").status_code, 404)

    @patch("dic.exams.exchange")
    def test_hall_and_reports(self, exchange):
        import base64
        path = "/api/v1/dic/operations/exams/"
        def send(**kwargs):
            payload = {"action": "admit", "exam": 37, "entry": 8, **kwargs}
            return self.client.post(path, payload, content_type="application/json")
        self.client.force_login(self.id_manager)
        self.assertEqual(send(code="01234567", confirmed=True).status_code, 403)
        self.assertEqual(send(action="report").status_code, 403)
        self.id_manager.is_superuser = True
        self.id_manager.save(update_fields=["is_superuser"])
        self.assertEqual(send(code="01234567").status_code, 400)
        self.assertEqual(send(confirmed=True, code="123").status_code, 400)
        self.assertEqual(send(exam=33, confirmed=True, code="01234567").status_code, 404)
        exchange.assert_not_called()
        exchange.return_value = {"until": "2026-12-31T09:00:00Z"}
        self.assertEqual(send(confirmed=True, code="01234567", officer=0).status_code, 200)
        exchange.assert_called_once_with({"exam": 37, "entry": 8, "action": "admit",
                                          "officer": self.id_manager.pk, "code": "01234567"})
        exchange.return_value = {"state": "submitted", "result": None}
        self.assertEqual(self.command(action="report", result={"marks": 100}).status_code, 404)
        row = {"entry": 8, "name": "Test", "state": "submitted",
               "result": {"marks": "0", "total": "10", "percentage": "0"}}
        exchange.return_value = row
        response = self.command(action="report")
        self.assertEqual(exchange.call_args.args[0]["action"], "status")
        self.assertIn("no-store", response["Cache-Control"])
        pdf = base64.b64decode(response.json()["pdf"])
        self.assertTrue(pdf.startswith(b"%PDF"))
        self.assertIn(b"/Image", pdf)
        exchange.return_value = {"held": True, "rows": [row]}
        self.assertEqual(send(action="report", entry=9).status_code, 404)
        self.assertEqual(send(action="report").status_code, 200)
        self.assignment.delete()
        self.assertEqual(self.command(action="report").status_code, 404)

    @patch("dic.exams.exchange")
    def test_teacher_upload_and_publish(self, exchange):
        from .models import DICAdminAuditEvent
        path = "/api/v1/dic/operations/exams/"
        self.client.force_login(self.id_manager)
        def send(action, **extra):
            data = {"action": action, "group": self.assignment.academic_class_id, **extra}
            return self.client.post(path, data, content_type="application/json")
        self.assertEqual(send("preview").status_code, 403)
        self.assertEqual(send("publish", reviewed=True).status_code, 403)
        self.id_manager.is_superuser = True
        self.id_manager.save(update_fields=["is_superuser"])
        self.assertEqual(send("publish", reviewed=False).status_code, 400)
        self.assertEqual(send("publish", reviewed=True, group=9999999).status_code, 400)
        exchange.assert_not_called()
        exchange.return_value = {"questions": [{"text": "Sample"}], "warnings": []}
        self.assertEqual(send("preview", format="pdf", content="test").json(), exchange.return_value)
        self.assertFalse(DICAdminAuditEvent.objects.filter(action="exam.registration").exists())
        exchange.return_value = {"exam": 65, "title": "Combined", "count": 2, "code": "secret"}
        for _ in range(2):
            response = send("publish", reviewed=True, officer=99, candidates=["wrong"], exam=1)
            self.assertEqual(response.status_code, 200, response.content)
            self.assertNotIn("code", response.json())
            payload = exchange.call_args.args[0]["paper"]
            self.assertNotIn("candidates", payload)
            self.assertNotIn("exam", payload)
            self.assertEqual(payload["officer"], self.id_manager.pk)
        other = AcademicClass.objects.create(edition=self.edition, name="Lower")
        self.assertEqual(send("publish", reviewed=True, group=other.pk).status_code, 400)
        binding = DICAdminAuditEvent.objects.get(action="exam.registration")
        self.assertEqual(binding.details["class"], self.assignment.academic_class_id)
        self.assertEqual(binding.details["exam"], 65)
        self.assertNotIn("questions", binding.details)
        self.assertEqual(self.browser.get(self.path, {"item": self.item.pk}).json()["exams"][-1],
                         {"exam": 65, "title": "Combined", "open": True, "results_held": True})

    @patch("dic.exams.exchange")
    def test_direct_enter_authenticates_class_and_does_not_require_registration(self, exchange):
        exchange.return_value = {"state": "open", "availability": {"can_start": True}}
        response = self.command(action="status")
        self.assertEqual(response.status_code, 200)
        self.assertTrue(response.json()["availability"]["can_start"])
        self.assertEqual(exchange.call_args.args[0]["action"], "access")
        exchange.return_value = {"ticket": "a"*43}
        response = self.command(action="launch", name="Forged", subject="forged")
        self.assertEqual(response.status_code, 200)
        command = exchange.call_args.args[0]
        self.assertEqual(command["action"], "enter")
        self.assertIs(command["shared_hall"], True)
        self.assertEqual(command["name"], self.item.participant.full_name)
        self.assertNotEqual(command["subject"], "forged")
        self.assignment.delete()
        exchange.reset_mock()
        self.assertEqual(self.command(action="launch").status_code, 404)
        exchange.assert_not_called()

    @patch("dic.exams.exchange")
    def test_delete_hides_only_unused_bound_exam_and_preserves_tombstone(self, exchange):
        from .models import DICAdminAuditEvent
        path = "/api/v1/dic/operations/exams/"
        self.client.force_login(self.id_manager)
        def delete(**extra):
            return self.client.post(path, {"action": "delete", "exam": 37, **extra},
                                    content_type="application/json")
        self.assertEqual(delete(confirmed=True).status_code, 403)
        self.id_manager.is_superuser = True
        self.id_manager.save(update_fields=["is_superuser"])
        self.assertEqual(delete().status_code, 400)
        self.assertEqual(delete(confirmed=True, exam=999).status_code, 404)
        exchange.assert_not_called()
        from rest_framework.exceptions import ValidationError
        exchange.side_effect = ValidationError("Attempt exists")
        self.assertEqual(delete(confirmed=True).status_code, 400)
        self.assertFalse(DICAdminAuditEvent.objects.filter(action="exam.registration").exists())
        exchange.side_effect = None
        exchange.return_value = {"deleted": True}
        self.assertEqual(delete(confirmed=True).status_code, 200)
        self.assertEqual(exchange.call_args.args[0], {"action": "retire", "exam": 37, "officer": self.id_manager.pk})
        self.assertEqual(self.browser.get(self.path, {"item": self.item.pk}).json()["exams"], [])
        self.assertEqual(self.client.get(path).json()["exams"], [])
        self.assertEqual(self.command(action="launch").status_code, 404)
        self.assertEqual(delete(confirmed=True).status_code, 200)
        self.assertTrue(DICAdminAuditEvent.objects.get(action="exam.registration").details["deleted"])

    @patch("dic.exams.exchange")
    def test_shared_hall_code_only_admin_and_never_in_camper_payloads(self, exchange):
        from .models import DICAdminAuditEvent
        path = "/api/v1/dic/operations/exams/"
        def hall(operation="status", **extra):
            return self.client.post(path, {"action": "hall_code", "exam": 37,
                "operation": operation, **extra}, content_type="application/json")
        self.assertEqual(self.command(action="hall_code").status_code, 400)
        self.client.force_login(self.id_manager)
        self.assertEqual(hall().status_code, 403)
        exchange.assert_not_called()
        self.id_manager.is_superuser = True
        self.id_manager.save(update_fields=["is_superuser"])
        self.assertEqual(hall(operation="forged").status_code, 400)
        self.assertEqual(hall(exam=38).status_code, 404)
        exchange.assert_not_called()
        exchange.return_value = {"hall_open": True, "hall_code": "01234",
                                 "hall_expires_at": "2026-12-31T10:00:00Z", "private": "internal"}
        response = hall("open", officer=999)
        self.assertEqual(response.status_code, 200, response.content)
        self.assertEqual(response.json()["hall_code"], "01234")
        self.assertNotIn("private", response.json())
        self.assertIn("no-store", response["Cache-Control"])
        exchange.assert_called_once_with({"action": "hall_code", "exam": 37,
                                         "operation": "open", "officer": self.id_manager.pk})
        audit = DICAdminAuditEvent.objects.get(action="exam.hall_code")
        self.assertNotIn("hall_code", audit.details)
        self.assertNotIn("01234", str(audit.details))
        self.assertNotIn("01234", str(self.browser.get(self.path, {"item": self.item.pk}).json()))
        exchange.return_value = {"state": "open", "hall_code": "01234", "hall_open": True,
                                 "availability": {"can_start": True, "hall_code": "01234"}}
        self.assertNotIn("01234", str(self.command(action="status").json()))
        exchange.return_value = {"ticket": "a"*43, "hall_code": "01234"}
        self.assertNotIn("01234", str(self.command(action="launch").json()))
        self.assertIs(exchange.call_args.args[0]["shared_hall"], True)
        exchange.return_value = {"hall_open": False, "hall_code": "01234", "hall_expires_at": None}
        self.assertEqual(hall("close").json(), {"hall_open": False, "hall_code": None, "hall_expires_at": None})
