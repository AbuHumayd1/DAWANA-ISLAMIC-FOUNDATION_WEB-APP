"""Passwordless exam-only admission. Never grants a camper portal session."""
import re

from django.db import transaction
from django.utils import timezone
from rest_framework import serializers
from rest_framework.exceptions import APIException, PermissionDenied, ValidationError
from rest_framework.parsers import JSONParser
from rest_framework.permissions import AllowAny
from rest_framework.response import Response
from rest_framework.views import APIView

from .exams import ExamUnavailable, exchange, offerings
from .exam_results import subject
from .launch_models import AcademicAssignment
from .models import CampEnrollment, DICAdminAuditEvent
from .recovery_views import RecoveryRateLimited, _consume_rate_limit, _rate_key
from .registration_scope import operational_eligibility


class InvalidExamOnlyEntry(PermissionDenied):
    default_detail = "Check your camper ID and hall code with the supervisor."
    default_code = "exam_only_invalid"


class ExamOnlyRateLimited(APIException):
    status_code = 429
    default_detail = "Too many attempts. Ask the exam supervisor before trying again."


def enabled(exam):
    latest = DICAdminAuditEvent.objects.filter(action="exam.exam_only_access",
        target_type="madaar_exam", target_id=str(exam)).order_by("-pk").values_list("details", flat=True).first()
    return bool(latest and latest.get("enabled") is True)


def limit(scope, identity, maximum):
    # Durable atomic counters shared across all workers. Keep the global and
    # network increments even when a later identity limit rejects the attempt.
    try:
        with transaction.atomic():
            _consume_rate_limit(_rate_key("exam-only-" + scope, identity), maximum, timezone.now())
    except RecoveryRateLimited:
        raise ExamOnlyRateLimited()


class ExamOnlyCommand(serializers.Serializer):
    exam = serializers.IntegerField(min_value=1, max_value=2**63-1)
    camper_id = serializers.RegexField(r"^DIC-[0-9]{4}-[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{10}$",
                                     max_length=19, trim_whitespace=False)
    hall_code = serializers.RegexField(r"^[0-9]{5}$", max_length=5, trim_whitespace=False)


class ExamOnlyEntry(APIView):
    authentication_classes = ()
    permission_classes = (AllowAny,)
    parser_classes = (JSONParser,)
    throttle_classes = ()
    http_method_names = ("post", "options")

    def finalize_response(self, request, response, *args, **kwargs):
        response = super().finalize_response(request, response, *args, **kwargs)
        response["Cache-Control"] = "private, no-store, max-age=0"
        return response

    def post(self, request):
        # A shared camp network must support the entire cohort. The high-entropy
        # ID has its own separate bounded retry budget across all IP addresses.
        limit("global", "entry", 3000)
        limit("network", request.META.get("REMOTE_ADDR", "unknown"), 1200)
        form = ExamOnlyCommand(data=request.data)
        if not form.is_valid():
            raise InvalidExamOnlyEntry()
        values = form.validated_data
        limit("identity", values["camper_id"], 10)
        exam = values["exam"]
        binding = offerings().get(exam)
        if not binding or not binding.get("open", True) or not enabled(exam):
            raise InvalidExamOnlyEntry()
        enrollment = CampEnrollment.objects.select_related(
            "participant", "source_item__order", "edition").filter(
                participant_number=values["camper_id"], edition_id=binding["edition"]).first()
        if (not enrollment or enrollment.source_item.order.registration_basis == "tutor"
                or not operational_eligibility(enrollment)["eligible"]
                or not AcademicAssignment.objects.filter(
                    edition_id=binding["edition"], participant_id=enrollment.participant_id,
                    academic_class_id=binding["class"], academic_class__edition_id=binding["edition"],
                    academic_class__active=True).exists()):
            raise InvalidExamOnlyEntry()
        # The remote hall code must be verified before provisioning an entry or
        # ticket. Identity is derived exclusively from the eligible enrollment.
        try:
            result = exchange({"action": "exam_only_enter", "exam": exam,
                "subject": subject(enrollment.edition_id, enrollment.participant_id),
                "name": enrollment.participant.full_name, "hall_code": values["hall_code"]})
        except (ValidationError, PermissionDenied):
            raise InvalidExamOnlyEntry()
        ticket = result.get("ticket")
        if not isinstance(ticket, str) or not re.fullmatch(r"[a-zA-Z0-9_-]{43}", ticket):
            raise ExamUnavailable()
        return Response({"ticket": ticket})
