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
        self.assertEqual(response.json()["exams"], [{"exam": 37, "title": "Upper exam"}])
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
        post.return_value.json.return_value = {"title": "Upper exam", "rows": [
            {"name": "Test", "state": "submitted", "private": "internal", "result": None}]}
        response = self.client.get("/api/v1/dic/operations/exams/?exam=37")
        self.assertEqual(response.status_code, 200, response.content)
        self.assertEqual(response.json()["rows"], [{"name": "Test", "state": "submitted", "result": None}])
        self.assertEqual(json.loads(post.call_args.kwargs["data"]), {"exam": 37, "action": "roster"})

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
