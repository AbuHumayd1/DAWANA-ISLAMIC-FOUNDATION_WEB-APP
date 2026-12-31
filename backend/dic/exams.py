"""Camper exam gateway. Never take identity, contact details or a destination from the client."""
import hashlib
import hmac
import json
import os
import re
import time

import requests
from django.db import transaction
from rest_framework import serializers
from rest_framework.exceptions import APIException, NotFound, PermissionDenied, ValidationError
from rest_framework.response import Response

from .exam_report import report_response
from .launch_models import AcademicAssignment, AcademicClass
from .models import CampEnrollment, RegistrationOrderItem, CampEdition, DICAdminAuditEvent
from .operations_api import OperationsBaseView
from rest_framework.throttling import SimpleRateThrottle
from .participant_api import COOKIE, PortalView, authorized_grant
from .registration_scope import operational_eligibility


class ExamUnavailable(APIException):
    status_code = 503
    default_detail = "Exams are temporarily unavailable. Please retry."


def offerings(*, include_deleted=False):
    try:
        rows = json.loads(os.environ.get("DIC_MADAAR_EXAMS", "[]"))
        if not isinstance(rows, list):
            raise ValueError()
        exams = {}
        for row in rows:
            if (not isinstance(row, dict) or any(type(row[key]) is not int or row[key] < 1
                    for key in ("exam", "edition", "class")) or row["exam"] in exams
                    or not isinstance(row["title"], str) or not row["title"].strip()):
                raise ValueError()
            exams[row["exam"]] = {key: row[key] for key in ("exam", "edition", "class", "title")}
        # The latest immutable decision for each paper is the complete binding.
        decisions = DICAdminAuditEvent.objects.filter(
            action="exam.registration", target_type="madaar_exam").order_by("pk")
        for decision in decisions.values_list("details", flat=True):
            exams[decision["exam"]] = decision
        return exams if include_deleted else {k: row for k, row in exams.items() if not row.get("deleted")}
    except (TypeError, KeyError, ValueError):
        raise ExamUnavailable()


def origin(key):
    value = os.environ.get(key, "").rstrip("/")
    if not re.fullmatch(r"https://[a-zA-Z0-9.-]+", value):
        raise ExamUnavailable()
    return value


def exchange(command):
    key = os.environ.get("DIC_MADAAR_KEY", "")
    if len(key) < 32:
        raise ExamUnavailable()
    url = origin("DIC_MADAAR_API") + "/api/v1/quick-exam/portal/"
    body = json.dumps(command, separators=(",", ":")).encode()
    stamp = str(int(time.time()))
    signature = hmac.digest(key.encode(), f"portal-v1.dic.{stamp}.".encode()+body, "sha256").hex()
    try:
        response = requests.post(url, data=body, timeout=(3, 48 if command["action"] == "paper" else 8), allow_redirects=False, headers={
            "X-Portal": "dic", "X-Time": stamp, "X-Signature": signature, "Content-Type": "application/json"})
        if command["action"] in ("paper", "retire", "enter", "hall_code", "result_policy", "assessment_roster", "reinstate") and response.status_code == 400:
            error = response.json()
            detail = error.get("detail") if isinstance(error, dict) else None
            raise ValidationError({"detail": detail if isinstance(detail, str) else "Check the paper and settings."})
        if command["action"] == "exam_only_enter":
            from .exam_only import ExamOnlyRateLimited, InvalidExamOnlyEntry
            if response.status_code == 429:
                raise ExamOnlyRateLimited()
            if response.status_code in (400, 403, 404):
                raise InvalidExamOnlyEntry()
        if command["action"] == "admit" and response.status_code in (400, 403):
            raise ValidationError("Check the camper and current hall code.")
        if response.status_code == 400 and command["action"] == "register":
            raise ValidationError("Registration is unavailable. Contact the exam supervisor.")
        if response.status_code != 200:
            raise ExamUnavailable()
        data = response.json()
        if not isinstance(data, dict):
            raise ExamUnavailable()
        return data
    except (requests.RequestException, ValueError):
        raise ExamUnavailable()


def exam_identity(request, item_id):
    grant = authorized_grant(request)
    item = RegistrationOrderItem.objects.select_related("participant", "order__edition").filter(
        pk=item_id, order_id__in=[order.pk for order in grant.authorized_orders]
    ).exclude(order__registration_basis="tutor").first()
    if not item:
        raise NotFound()
    edition = item.order.edition
    enrollment = CampEnrollment.objects.filter(participant=item.participant, edition=edition).first()
    if enrollment is None:
        enrollment = CampEnrollment(participant=item.participant, edition=edition, source_item=item)
    if enrollment.source_item_id != item.pk or not operational_eligibility(enrollment)["eligible"]:
        return item, None
    class_id = AcademicAssignment.objects.filter(edition=edition, participant=item.participant,
        academic_class__edition=edition, academic_class__active=True).values_list("academic_class_id", flat=True).first()
    return item, class_id


def eligible(request, item_id):
    item, class_id = exam_identity(request, item_id)
    return item, {k: row for k, row in offerings().items()
                  if row["class"] == class_id and row["edition"] == item.order.edition_id}


class ExamCommand(serializers.Serializer):
    item = serializers.IntegerField(min_value=1, max_value=2**63-1)
    exam = serializers.IntegerField(min_value=1, max_value=2**63-1, required=False)
    action = serializers.ChoiceField(choices=("status", "register", "launch", "report", "combined_report"))


def projection(data):
    result = data.get("result")
    return {"state": data.get("state"), "result": {
        key: result.get(key) for key in ("marks", "total", "percentage", "grade")
    } if isinstance(result, dict) else None}


def reinstatement_projection(row):
    offer = row.get("reinstatement")
    if (row.get("state") != "submitted" or not isinstance(offer, dict)
            or type(offer.get("attempt")) is not int or not 0 < offer["attempt"] <= 2**63-1
            or type(offer.get("remaining_seconds")) is not int or offer["remaining_seconds"] <= 0):
        return None
    return {k: offer[k] for k in ("attempt", "remaining_seconds")}


class ExamNetworkThrottle(SimpleRateThrottle):
    scope = "camper_exam_network"
    rate = "1200/minute"

    def get_cache_key(self, request, view):
        return self.cache_format % {"scope": self.scope, "ident": self.get_ident(request)}


class ExamSessionThrottle(SimpleRateThrottle):
    scope = "camper_exam_session"
    rate = "30/minute"

    def get_cache_key(self, request, view):
        token = request.COOKIES.get(COOKIE, "")
        identity = hashlib.sha256(token.encode()).hexdigest() if token else self.get_ident(request)
        return self.cache_format % {"scope": self.scope, "ident": identity}


class CamperExams(PortalView):
    throttle_classes = (ExamNetworkThrottle, ExamSessionThrottle)

    def get(self, request):
        try:
            item_id = int(request.query_params.get("item", ""))
            if not 0 < item_id < 2**63:
                raise ValueError()
        except ValueError:
            raise NotFound()
        from .exam_results import camper_combined
        item, class_id = exam_identity(request, item_id)
        exams = {k: row for k, row in offerings().items()
                 if row["class"] == class_id and row["edition"] == item.order.edition_id}
        payload = {"exams": [{"exam": k, "title": row["title"], "open": row.get("open", True),
            "results_held": True} for k, row in exams.items()]}
        combined = camper_combined(item, class_id)
        if combined is not None:
            payload["combined"] = combined
        return Response(payload)

    def post(self, request):
        form = ExamCommand(data=request.data)
        form.is_valid(raise_exception=True)
        values = form.validated_data
        from .exam_results import camper_combined, subject
        item, class_id = exam_identity(request, values["item"])
        if values["action"] == "combined_report":
            from .exam_report import combined_report
            combined = camper_combined(item, class_id)
            if not combined or combined["state"] != "released":
                raise NotFound()
            result = combined["result"]
            return combined_report([{"name": result["name"], "result": result, "released": True}],
                                   result["class"], result["year"], individual=True)
        exams = {k: row for k, row in offerings().items()
                 if row["class"] == class_id and row["edition"] == item.order.edition_id}
        if values.get("exam") not in exams:
            raise NotFound()
        # DIC results are published only via approved cumulative snapshots.
        # Fail closed even for historical linked papers not yet in a programme.
        held = True
        command = {"subject": subject(item.order.edition_id, item.participant_id), "exam": values["exam"], "action": values["action"]}
        if command["action"] == "report":
            if held:
                raise NotFound()
            row = exchange({**command, "action": "status"})
            return report_response(exams[values["exam"]], item.participant.full_name, row)
        if command["action"] == "register":
            if not exams[values["exam"]].get("open", True):
                raise ValidationError("Registration is closed.")
            command["name"] = item.participant.full_name
        if command["action"] == "status" and exams[values["exam"]].get("open", True):
            command["action"] = "access"
        if command["action"] == "launch":
            command["shared_hall"] = True
            # New campers receive their private credential only on entry. A
            # closed sitting may still resume for previously admitted campers.
            if exams[values["exam"]].get("open", True):
                command.update(action="enter", name=item.participant.full_name)
            player = origin("DIC_MADAAR_PLAYER")
            ticket = exchange(command).get("ticket")
            if not isinstance(ticket, str) or not re.fullmatch("[a-zA-Z0-9_-]{43}", ticket):
                raise ExamUnavailable()
            return Response({"url": player + "/take-exam/portal#" + ticket})
        data = exchange(command)
        if held:
            data = {**data, "result": None}
        if data.get("state") == "open" and not exams[values["exam"]].get("open", True):
            data["state"] = "closed"
        availability = data.get("availability") or {}
        return Response({**projection(data), **{k: data.get(k) for k in ("title", "minutes", "starts", "ends")},
                         "availability": {k: availability.get(k) for k in ("can_start", "can_resume", "message")}})


class EntryCommand(serializers.Serializer):
    action = serializers.ChoiceField(choices=("admit", "report"))
    exam = serializers.IntegerField(min_value=1, max_value=2**63-1)
    entry = serializers.IntegerField(min_value=1, max_value=2**63-1)
    code = serializers.RegexField(r"^[0-9]{8}$", required=False)


class LinkCommand(serializers.Serializer):
    exam = serializers.IntegerField(min_value=1, max_value=2**63-1)
    group = serializers.IntegerField(min_value=1, max_value=2**63-1)
    action = serializers.ChoiceField(choices=("open", "close"))


def catalogue():
    papers = exchange({"action": "catalogue"}).get("exams")
    if not isinstance(papers, list):
        raise ExamUnavailable()
    return papers


class ExamRoster(OperationsBaseView):
    def initial(self, request, *args, **kwargs):
        super().initial(request, *args, **kwargs)
        if not request.user.is_superuser or not request.user.is_active or not request.user.is_staff:
            raise PermissionDenied()

    def post(self, request):
        if isinstance(request.data, dict) and request.data.get("action") in ("result_policy", "print_scores"):
            exam = serializers.IntegerField(min_value=1, max_value=2**63-1).run_validation(request.data.get("exam"))
            binding = offerings().get(exam)
            if not binding:
                raise NotFound()
            from .exam_results import result_policy, raw_roster
            if request.data["action"] == "result_policy":
                operation = serializers.ChoiceField(choices=("status", "hold")).run_validation(request.data.get("operation"))
                return Response({"held": result_policy(request, exam, operation)})
            from .exam_report import combined_report
            group = AcademicClass.objects.select_related("edition").get(pk=binding["class"], edition_id=binding["edition"])
            roster = raw_roster(request, exam)
            rows = []
            for row in roster["rows"]:
                grade = row.get("result") or {}
                score = {"components": [{"name": binding["title"], "kind": "CBT", "marks": grade.get("marks"), "total": grade.get("total")}],
                         **{key: grade.get(key) for key in ("marks", "total", "percentage")}}
                rows.append({"name": row["name"], "result": score, "released": False})
            return combined_report(rows, group.name, group.edition.year, private=True, title=binding["title"])
        if isinstance(request.data, dict) and request.data.get("action") == "reinstate":
            return self.reinstate(request)
        if isinstance(request.data, dict) and request.data.get("action") == "exam_only_access":
            return self.exam_only_access(request)
        if isinstance(request.data, dict) and request.data.get("action") == "hall_code":
            return self.hall_code(request)
        if isinstance(request.data, dict) and request.data.get("action") == "delete":
            return self.delete_paper(request)
        if isinstance(request.data, dict) and request.data.get("action") in ("preview", "publish"):
            return self.paper(request)
        if isinstance(request.data, dict) and request.data.get("action") in ("admit", "report"):
            return self.entry_command(request)
        form = LinkCommand(data=request.data)
        form.is_valid(raise_exception=True)
        data = form.validated_data
        exam = data["exam"]
        opened = data["action"] == "open"
        if opened:
            paper = next((row for row in catalogue() if row["exam"] == exam), None)
            if not paper:
                raise ValidationError("This paper is unavailable for registration.")
        with transaction.atomic():
            # Serialize class binding and shared hall closure across editions.
            list(CampEdition.objects.order_by("pk").select_for_update().values_list("pk", flat=True))
            existing = offerings(include_deleted=True).get(exam)
            if existing and existing.get("deleted"):
                raise ValidationError("This exam has been deleted.")
            if existing and existing["class"] != data["group"]:
                raise ValidationError("This exam is already assigned to another class.")
            if opened:
                group = AcademicClass.objects.select_for_update().filter(pk=data["group"], active=True).first()
                if not group:
                    raise ValidationError("Choose an active camp class.")
                row = {"exam": exam, "edition": group.edition_id, "class": group.pk,
                       "title": paper["title"], "open": True}
            elif existing:
                # Serialize shared hall rotation/opening against closing new entry.
                # Admitted attempts retain their original deadlines.
                result = exchange({"action": "hall_code", "exam": exam, "operation": "close",
                                   "officer": request.user.pk})
                if result.get("hall_open") is not False:
                    raise ExamUnavailable()
                # Closing registration also revokes direct exam-only entry,
                # so a later reopen requires a fresh explicit opt-in.
                from .exam_only import enabled
                if enabled(exam):
                    DICAdminAuditEvent.objects.create(actor=request.user, action="exam.exam_only_access",
                        target_type="madaar_exam", target_id=str(exam), details={"enabled": False})
                row = {**existing, "open": False}
            else:
                raise NotFound()
            if existing != row:
                DICAdminAuditEvent.objects.create(actor=request.user, action="exam.registration",
                    target_type="madaar_exam", target_id=str(exam), details=row)
        return Response(row)

    def exam_only_access(self, request):
        from .exam_only import enabled
        from .exam_results import result_policy
        exam = serializers.IntegerField(min_value=1, max_value=2**63-1).run_validation(request.data.get("exam"))
        operation = serializers.ChoiceField(choices=("status", "enable", "disable")).run_validation(request.data.get("operation"))
        binding = offerings().get(exam)
        if not binding:
            raise NotFound()
        if operation != "status":
            if request.data.get("confirmed") is not True:
                raise ValidationError("Confirm the exam-only access change.")
            with transaction.atomic():
                CampEdition.objects.select_for_update().get(pk=binding["edition"])
                binding = offerings().get(exam)
                if not binding:
                    raise NotFound()
                if operation == "enable":
                    if not binding.get("open", True):
                        raise ValidationError("Reopen exam entry first.")
                    # This is a one-way hold of raw CBT results; combined
                    # camper reports remain separately releasable by staff.
                    result_policy(request, exam, "hold")
                if enabled(exam) != (operation == "enable"):
                    DICAdminAuditEvent.objects.create(actor=request.user, action="exam.exam_only_access",
                        target_type="madaar_exam", target_id=str(exam), details={"enabled": operation == "enable"})
        active = enabled(exam) and binding.get("open", True)
        return Response({"enabled": active, "url": origin("DIC_MADAAR_PLAYER") +
                         "/take-exam/dic?exam=" + str(exam) if active else None},
                        headers={"Cache-Control": "private, no-store"})

    def hall_code(self, request):
        exam = serializers.IntegerField(min_value=1, max_value=2**63-1).run_validation(request.data.get("exam"))
        operation = serializers.ChoiceField(choices=("status", "open", "rotate", "close")).run_validation(request.data.get("operation"))
        binding = offerings().get(exam)
        if not binding:
            raise NotFound()
        with transaction.atomic():
            CampEdition.objects.select_for_update().get(pk=binding["edition"])
            binding = offerings().get(exam)
            if not binding:
                raise NotFound()
            if operation in ("open", "rotate") and not binding.get("open", True):
                raise ValidationError("Reopen exam access before opening the hall.")
            # The active staff/superuser guard applies before this method.
            # Never accept officer identity or hall-code values from the browser.
            result = exchange({"action": "hall_code", "exam": exam, "operation": operation,
                               "officer": request.user.pk})
        opened, code, expiry = (result.get(key) for key in ("hall_open", "hall_code", "hall_expires_at"))
        if type(opened) is not bool or (opened and (not isinstance(code, str)
                or not re.fullmatch(r"[0-9]{5}", code) or not isinstance(expiry, str))):
            raise ExamUnavailable()
        if operation != "status":
            DICAdminAuditEvent.objects.create(actor=request.user, action="exam.hall_code",
                target_type="madaar_exam", target_id=str(exam),
                details={"operation": operation, "hall_open": opened, "expires": expiry if opened else None})
        return Response({"hall_open": opened, "hall_code": code if opened else None,
                         "hall_expires_at": expiry if opened else None},
                        headers={"Cache-Control": "private, no-store"})

    def delete_paper(self, request):
        exam = serializers.IntegerField(min_value=1, max_value=2**63-1).run_validation(request.data.get("exam"))
        if request.data.get("confirmed") is not True:
            raise ValidationError("Confirm deletion of the unused exam.")
        binding = offerings(include_deleted=True).get(exam)
        if not binding:
            raise NotFound()
        if binding.get("deleted"):
            return Response({"deleted": True})
        from .exam_result_models import ExamProgramme
        from .exam_subjects import selected_papers
        if any(exam in selected_papers(papers) for papers in ExamProgramme.objects.filter(group_id=binding["class"]).values_list("papers", flat=True)):
            raise ValidationError("Remove this unused paper from the combined result configuration first.")
        # Madaar holds the authoritative attempt lock and refuses deletion if
        # anyone has started. Keep the audit record, then hide the binding.
        result = exchange({"action": "retire", "exam": exam, "officer": request.user.pk})
        if result.get("deleted") is not True:
            raise ExamUnavailable()
        with transaction.atomic():
            CampEdition.objects.select_for_update().get(pk=binding["edition"])
            if offerings().get(exam):
                DICAdminAuditEvent.objects.create(actor=request.user, action="exam.registration",
                    target_type="madaar_exam", target_id=str(exam),
                    details={**binding, "open": False, "deleted": True})
        return Response({"deleted": True})

    def paper(self, request):
        if request.data["action"] == "preview":
            paper = {k: request.data.get(k) for k in ("format", "content", "action")}
            result = exchange({"action": "paper", "paper": paper})
            if not isinstance(result.get("questions"), list):
                raise ExamUnavailable()
            return Response({"questions": result["questions"], "warnings": result.get("warnings", [])},
                            headers={"Cache-Control": "private, no-store"})
        group_id = serializers.IntegerField(min_value=1, max_value=2**63-1).run_validation(request.data.get("group"))
        group = AcademicClass.objects.filter(pk=group_id, active=True).first()
        if not group or request.data.get("reviewed") is not True:
            raise ValidationError({"detail": "Choose an active class and confirm your review."})
        paper = {key: request.data.get(key) for key in (
            "action", "title", "questions", "minutes", "starts", "ends", "release", "request_id", "reviewed")}
        # Include the binding and officer in Madaar's retry fingerprint, never accept client identity.
        paper.update(group=group.pk, edition=group.edition_id, officer=request.user.pk, release="manual")
        result = exchange({"action": "paper", "paper": paper})
        exam = result.get("exam")
        if (type(exam) is not int or exam <= 0 or not isinstance(result.get("title"), str)
                or type(result.get("count")) is not int or not result["count"]):
            raise ExamUnavailable()
        with transaction.atomic():
            CampEdition.objects.select_for_update().get(pk=group.edition_id)
            if not AcademicClass.objects.select_for_update().filter(
                    pk=group.pk, edition_id=group.edition_id, active=True).exists():
                raise ValidationError({"detail": "This class changed. Check the exam list before continuing."})
            row = {"exam": exam, "edition": group.edition_id, "class": group.pk,
                   "title": result["title"], "open": True}
            existing = offerings(include_deleted=True).get(exam)
            if existing and existing != row:
                raise ValidationError({"detail": "This paper already exists. Review the register."})
            if not existing:
                DICAdminAuditEvent.objects.create(actor=request.user, action="exam.registration",
                    target_type="madaar_exam", target_id=str(exam), details=row)
            # DIC paper publication explicitly uses the partner's manual/held
            # policy; retain a local fail-closed audit even before configuration.
            from .exam_results import paper_held
            if not paper_held(exam):
                DICAdminAuditEvent.objects.create(actor=request.user, action="exam.hold_result",
                    target_type="madaar_exam", target_id=str(exam), details={"held": True})
        return Response({**row, "count": result["count"]})

    def reinstate(self, request):
        """A supervised continuation must not change a released school report."""
        from .exam_result_models import ExamProgramme, ExamProgrammeMark
        from .exam_results import eligible_people, raw_roster, subject
        exam = serializers.IntegerField(min_value=1, max_value=2**63-1).run_validation(request.data.get("exam"))
        entry = serializers.IntegerField(min_value=1, max_value=2**63-1).run_validation(request.data.get("entry"))
        expected = serializers.IntegerField(min_value=1, max_value=2**63-1).run_validation(request.data.get("expected_attempt"))
        reason = serializers.ChoiceField(choices=("accidental_submit", "accidental_exit", "device_failure")).run_validation(request.data.get("reason"))
        if request.data.get("confirmed") is not True:
            raise ValidationError("Confirm that the camper is present and ready to resume.")
        binding = offerings().get(exam)
        if not binding:
            raise NotFound()
        with transaction.atomic():
            # Same lock order as class gradebook publication and class bindings.
            CampEdition.objects.select_for_update().get(pk=binding["edition"])
            group = AcademicClass.objects.select_for_update().filter(
                pk=binding["class"], edition_id=binding["edition"], active=True).first()
            if not group or offerings().get(exam) != binding:
                raise NotFound()
            roster = raw_roster(request, exam)
            if not roster["held"]:
                raise ValidationError("Hold individual CBT results before reinstating an exam.")
            row = next((r for r in roster["rows"] if r.get("entry") == entry), None)
            if not row:
                raise NotFound()
            offer = reinstatement_projection(row)
            if not offer or expected != offer["attempt"]:
                raise ValidationError("This camper is not eligible for reinstatement. Refresh the roster.")
            person = next((pk for pk in eligible_people(group)
                           if subject(group.edition_id, pk) == row.get("subject")), None)
            if person is None:
                raise PermissionDenied("This camper is not eligible for this class exam.")
            if ExamProgrammeMark.objects.filter(participant_id=person,
                    programme__group__edition_id=group.edition_id, released__isnull=False).exists():
                raise ValidationError("This camper already has a published report. Do not reinstate the exam.")
            response = exchange({"action": "reinstate", "exam": exam, "entry": entry,
                "expected_attempt": expected, "officer": request.user.pk, "reason": reason, "confirmed": True})
            if (type(response.get("attempt")) is not int or response["attempt"] <= 0
                    or response["attempt"] == expected
                    or type(response.get("remaining_seconds")) is not int
                    or not 0 < response["remaining_seconds"] <= offer["remaining_seconds"]
                    or not isinstance(response.get("expires_at"), str)):
                raise ExamUnavailable()
            DICAdminAuditEvent.objects.create(actor=request.user, action="exam.reinstate",
                target_type="madaar_exam", target_id=str(exam), details={"entry": entry,
                    "previous_attempt": expected, "continuation_attempt": response["attempt"],
                    "remaining_seconds": response["remaining_seconds"], "reason": reason})
            # Invalidate any stale combined-report preview without changing marks.
            plan = ExamProgramme.objects.select_for_update().filter(group=group).first()
            if plan:
                plan.version += 1
                plan.save(update_fields=["version", "updated_at"])
            return Response({k: response[k] for k in ("attempt", "remaining_seconds", "expires_at")})

    def entry_command(self, request):
        form = EntryCommand(data=request.data)
        form.is_valid(raise_exception=True)
        data = form.validated_data
        exam, entry = data["exam"], data["entry"]
        binding = offerings().get(exam)
        if not binding:
            raise NotFound()
        if data["action"] == "report":
            from .exam_results import raw_roster
            roster = raw_roster(request, exam)
            row = next((r for r in roster.get("rows", []) if r.get("entry") == entry), None)
            if not row:
                raise NotFound()
            return report_response(binding, row["name"], row, private=True)
        if request.data.get("confirmed") is not True or not data.get("code"):
            raise ValidationError("Verify the camper ID and device in person.")
        until = exchange({**data, "officer": request.user.pk}).get("until")
        if not until:
            raise ExamUnavailable()
        DICAdminAuditEvent.objects.create(actor=request.user, action="exam.admit",
            target_type="madaar_exam", target_id=str(exam), details={"entry": entry, "until": until})
        return Response({"until": until})

    def get(self, request):
        if "catalogue" in request.query_params:
            return Response({"papers": catalogue()})
        exams = offerings()
        if "exam" not in request.query_params:
            groups = AcademicClass.objects.filter(active=True).select_related("edition").order_by("-edition__year", "name")
            from .exam_only import enabled
            return Response({"exams": [{**row, **({"exam_only_enabled": True} if row.get("open", True) and enabled(row["exam"]) else {})} for row in exams.values()], "classes": [
                {"id": group.pk, "name": group.name, "year": group.edition.year} for group in groups]})
        try:
            exam = int(request.query_params["exam"])
        except ValueError:
            raise NotFound()
        if exam not in exams:
            raise NotFound()
        from .exam_results import raw_roster
        data = raw_roster(request, exam)
        return Response({"title": data.get("title"), "held": data.get("held"), "can_delete": data.get("can_delete") is True, "rows": [
            {"name": row["name"], **({"entry": row["entry"]} if row.get("entry") else {}),
             **({"reinstatement": reinstatement_projection(row)} if data["held"] and reinstatement_projection(row) else {}),
             **projection(row)} for row in data["rows"]]})
