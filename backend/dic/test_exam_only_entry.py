"""Isolated exam-only entry regressions. No real campers or remote requests."""
import json
import os
from unittest.mock import patch

from django.test import Client, TestCase, override_settings

from .exam_results import subject
from .launch_models import AcademicAssignment, AcademicClass
from .models import DICAdminAuditEvent, ParticipantPortalGrant
from .participant_services import ensure_enrollment
from .test_participant_portal import PortalFixtures, TEST_DELIVERY


@override_settings(**TEST_DELIVERY)
class ExamOnlyEntryTests(PortalFixtures, TestCase):
    path = "/api/v1/dic/exam-only-entry/"
    ops = "/api/v1/dic/operations/exams/"
    player = "https://madaar.pages.dev"

    def setUp(self):
        super().setUp()
        self.group = AcademicClass.objects.create(edition=self.edition, name="Upper")
        self.assignment = AcademicAssignment.objects.create(edition=self.edition,
            participant=self.item.participant, academic_class=self.group)
        self.enrollment = ensure_enrollment(self.item.pk)
        self.enterContext(patch.dict(os.environ, DIC_MADAAR_EXAMS=json.dumps([{
            "exam": 37, "edition": self.edition.pk, "class": self.group.pk, "title": "Upper"}]),
            DIC_MADAAR_API="https://api.example.test", DIC_MADAAR_PLAYER=self.player,
            DIC_MADAAR_KEY="k"*40))
        self.anon = Client(enforce_csrf_checks=True)

    def enter(self, **changes):
        payload = {"exam": 37, "camper_id": self.enrollment.participant_number,
                   "hall_code": "01234", **changes}
        return self.anon.post(self.path, payload, content_type="application/json", HTTP_ORIGIN=self.player)

    def enable(self):
        DICAdminAuditEvent.objects.create(actor=self.id_manager, action="exam.exam_only_access",
            target_type="madaar_exam", target_id="37", details={"enabled": True})

    @patch("dic.exams.requests.post")
    def test_one_time_ticket_and_exact_existing_identity(self, remote):
        self.enable()
        remote.return_value.status_code = 200
        remote.return_value.json.return_value = {"ticket": "a"*43, "private": "never-return"}
        grants = ParticipantPortalGrant.objects.count()
        result = self.enter(subject="forged", name="other")
        self.assertEqual(result.status_code, 200, result.content)
        self.assertEqual(result.json(), {"ticket": "a"*43})
        self.assertEqual(ParticipantPortalGrant.objects.count(), grants)
        self.assertFalse(result.cookies)
        self.assertIn("no-store", result.headers["Cache-Control"])
        self.assertEqual(result.headers["Access-Control-Allow-Origin"], self.player)
        self.assertNotIn("Access-Control-Allow-Credentials", result.headers)
        command = json.loads(remote.call_args.kwargs["data"])
        self.assertEqual(command, {"action": "exam_only_enter", "exam": 37,
            "subject": subject(self.edition.pk, self.item.participant_id),
            "name": self.item.participant.full_name, "hall_code": "01234"})
        self.assertEqual(self.enter().json(), {"ticket": "a"*43})
        self.assertEqual(json.loads(remote.call_args.kwargs["data"])["subject"], command["subject"])

    @patch("dic.exams.requests.post")
    def test_denials_are_generic_and_not_remote(self, remote):
        disabled = self.enter()
        self.assertEqual(disabled.status_code, 403)
        self.enable()
        for changes in ({"exam": 38}, {"camper_id": "DIC-2026-AAAAAAAAAA"},
                        {"camper_id": "not-id"}, {"hall_code": "1234"}):
            result = self.enter(**changes)
            self.assertEqual(result.status_code, 403)
            self.assertEqual(result.json(), disabled.json())
        self.assignment.delete()
        self.assertEqual(self.enter().json(), disabled.json())
        remote.assert_not_called()

    @patch("dic.exams.requests.post")
    def test_partner_code_denial_throttle_and_opaque_identity_limit(self, remote):
        self.enable()
        remote.return_value.status_code = 403
        remote.return_value.json.return_value = {"detail": "private"}
        denial = self.enter()
        self.assertEqual(denial.status_code, 403)
        self.assertNotIn("private", str(denial.content))
        remote.return_value.status_code = 429
        self.assertEqual(self.enter().status_code, 429)
        for _ in range(8):
            self.assertEqual(self.enter().status_code, 429)
        self.assertEqual(remote.call_count, 10)
        self.assertEqual(self.enter().status_code, 429)
        self.assertEqual(remote.call_count, 10)

    @patch("dic.exams.requests.post")
    def test_unpaid_or_closed_binding_cannot_enter(self, remote):
        self.enable()
        self.enrollment.restriction_reason = "review"
        self.enrollment.save(update_fields=["restriction_reason"])
        self.assertEqual(self.enter().status_code, 403)
        self.enrollment.restriction_reason = ""
        self.enrollment.save(update_fields=["restriction_reason"])
        DICAdminAuditEvent.objects.create(actor=self.id_manager, action="exam.registration",
            target_type="madaar_exam", target_id="37", details={"exam": 37, "edition": self.edition.pk,
               "class": self.group.pk, "title": "Upper", "open": False})
        self.assertEqual(self.enter().status_code, 403)
        remote.assert_not_called()

    @patch("dic.exams.exchange")
    def test_admin_opt_in_holds_individual_results_and_close_revokes(self, remote):
        self.client.force_login(self.id_manager)
        payload = {"action": "exam_only_access", "exam": 37, "operation": "enable", "confirmed": True}
        self.assertEqual(self.client.post(self.ops, payload, content_type="application/json").status_code, 403)
        self.id_manager.is_superuser = True
        self.id_manager.save(update_fields=["is_superuser"])
        self.client.force_login(self.id_manager)
        remote.return_value = {"held": True}
        answer = self.client.post(self.ops, payload, content_type="application/json")
        self.assertEqual(answer.status_code, 200, answer.content)
        self.assertEqual(answer.json(), {"enabled": True, "url": self.player + "/take-exam/dic?exam=37"})
        self.assertEqual(remote.call_args.args[0]["operation"], "hold")
        self.assertTrue(DICAdminAuditEvent.objects.filter(action="exam.hold_result").exists())
        self.assertTrue(self.client.get(self.ops).json()["exams"][0]["exam_only_enabled"])
        remote.return_value = {"hall_open": False}
        self.assertEqual(self.client.post(self.ops, {"action": "close", "exam": 37,
            "group": self.group.pk}, content_type="application/json").status_code, 200)
        self.assertEqual(self.enter().status_code, 403)
        self.assertFalse(self.client.get(self.ops).json()["exams"][0].get("exam_only_enabled", False))

    def test_narrow_cors_and_no_credentials(self):
        response = self.anon.options(self.path, HTTP_ORIGIN=self.player,
            HTTP_ACCESS_CONTROL_REQUEST_METHOD="POST", HTTP_ACCESS_CONTROL_REQUEST_HEADERS="content-type")
        self.assertEqual(response.status_code, 204)
        self.assertEqual(response.headers["Access-Control-Allow-Origin"], self.player)
        self.assertNotIn("Access-Control-Allow-Credentials", response.headers)
        for origin, headers in (("https://other.example.test", "content-type"),
                                (self.player, "authorization")):
            response = self.anon.options(self.path, HTTP_ORIGIN=origin,
                HTTP_ACCESS_CONTROL_REQUEST_METHOD="POST", HTTP_ACCESS_CONTROL_REQUEST_HEADERS=headers)
            self.assertEqual(response.status_code, 403)
            if origin != self.player:
                self.assertNotIn("Access-Control-Allow-Origin", response.headers)
        other = self.anon.options(self.ops, HTTP_ORIGIN=self.player,
            HTTP_ACCESS_CONTROL_REQUEST_METHOD="POST")
        self.assertNotIn("Access-Control-Allow-Origin", other.headers)
        self.assertEqual(self.anon.get(self.path, HTTP_ORIGIN=self.player).status_code, 405)
