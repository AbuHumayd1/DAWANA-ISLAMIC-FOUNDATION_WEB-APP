"""Private staff gradebook and immutable, explicitly released camper summaries."""
import hashlib
import json
import secrets
from decimal import Decimal, InvalidOperation
from uuid import UUID, uuid4

from django.db import transaction
from django.utils import timezone
from rest_framework import serializers
from rest_framework.exceptions import NotFound, PermissionDenied, ValidationError
from rest_framework.response import Response

from .exam_result_models import ExamProgramme, ExamProgrammeMark
from .launch_models import AcademicAssignment, AcademicClass
from .models import CampEnrollment, CampEdition, DICAdminAuditEvent
from .operations_api import OperationsBaseView
from .registration_scope import batch_operational_eligibility

LIMIT = 12
MAX_MARK = Decimal("10000")


def subject(edition_id, participant_id):
    return hashlib.sha256(f"dic-v1:{edition_id}:{participant_id}".encode()).hexdigest()


def participant_uuid(value):
    """The participant primary key is a UUID, not an incremental integer."""
    if not isinstance(value, str):
        raise ValidationError("Choose a valid camper.")
    try:
        parsed = UUID(value)
    except (ValueError, AttributeError, TypeError):
        raise ValidationError("Choose a valid camper.")
    if str(parsed) != value:
        raise ValidationError("Choose a valid camper.")
    return parsed


def numeric(value, maximum=MAX_MARK, positive=False):
    if isinstance(value, bool):
        raise ValidationError("Enter a valid mark.")
    try:
        mark = Decimal(str(value))
        if not mark.is_finite() or mark < 0 or mark > maximum or (positive and not mark):
            raise InvalidOperation()
        if mark != mark.quantize(Decimal(".01")):
            raise InvalidOperation()
    except (InvalidOperation, ValueError, TypeError):
        raise ValidationError("Enter a valid mark (up to two decimals).")
    return mark


def fmt(value):
    return format(value.normalize(), "f")


def audit(request, action, programme, **details):
    DICAdminAuditEvent.objects.create(actor=request.user, action="exam." + action,
        target_type="exam_programme", target_id=str(programme.group_id), details=details)


def eligible_people(group):
    """Use exactly the camper gateway's lifecycle, source, payment and class boundary."""
    assigned = {row.participant_id: row.participant for row in
                AcademicAssignment.objects.filter(edition_id=group.edition_id, academic_class=group)
                .select_related("participant")}
    enrolments = {row.participant_id: row for row in
                  CampEnrollment.objects.filter(edition_id=group.edition_id, participant_id__in=assigned)}
    evaluate = batch_operational_eligibility(group.edition)
    people = {}
    for item in evaluate.active_items:
        if item.participant_id not in assigned or item.order.registration_basis == "tutor":
            continue
        person = assigned[item.participant_id]
        enrollment = enrolments.get(person.pk)
        if enrollment is None:
            enrollment = CampEnrollment(participant_id=person.pk, edition_id=group.edition_id, source_item_id=item.pk)
        if enrollment.source_item_id == item.pk and evaluate(enrollment)["eligible"]:
            people[person.pk] = person.full_name
    return dict(sorted(people.items(), key=lambda row: (row[1].casefold(), row[0])))


def scoped_papers(group):
    from .exams import offerings
    return {key: row for key, row in offerings().items()
            if row["class"] == group.pk and row["edition"] == group.edition_id}


def result_policy(request, exam, operation):
    from .exams import exchange, ExamUnavailable
    result = exchange({"action": "result_policy", "exam": exam, "officer": request.user.pk, "operation": operation})
    if type(result.get("held")) is not bool or operation == "hold" and not result["held"]:
        raise ExamUnavailable()
    if operation == "hold":
        # The camper gateway independently suppresses a held paper even if a
        # later remote/natively administered setting were to expose a result.
        DICAdminAuditEvent.objects.create(actor=request.user, action="exam.hold_result",
            target_type="madaar_exam", target_id=str(exam), details={"held": True})
    return result["held"]


def paper_held(exam):
    return DICAdminAuditEvent.objects.filter(action="exam.hold_result", target_type="madaar_exam",
        target_id=str(exam)).exists()


def paper_hidden(exam, class_id):
    return paper_held(exam) or bool(class_id and any(
        exam in papers for papers in ExamProgramme.objects.filter(group_id=class_id).values_list("papers", flat=True)))


def raw_roster(request, exam):
    from .exams import exchange, ExamUnavailable
    data = exchange({"action": "assessment_roster", "exam": exam, "officer": request.user.pk})
    if not isinstance(data.get("rows"), list) or type(data.get("held")) is not bool:
        raise ExamUnavailable()
    return data


def publication_hash(group_id, participant_id, result):
    return hashlib.sha256(json.dumps([group_id, str(participant_id), result], sort_keys=True,
        ensure_ascii=False, separators=(",", ":")).encode()).hexdigest()


def get_workspace(request, group, plan):
    papers = scoped_papers(group)
    selected = plan.papers if plan else []
    oral = plan.oral_components if plan else []
    saved = {row.participant_id: row for row in plan.marks.all()} if plan else {}
    people = eligible_people(group)
    from .exams import ExamUnavailable
    rosters = {}
    unavailable = []
    for exam in selected:
        if exam not in papers:
            unavailable.append(str(exam))
            continue
        try:
            data = raw_roster(request, exam)
        except ExamUnavailable:
            # An unavailable partner must never be mistaken for a zero grade.
            unavailable.append(papers[exam]["title"])
            continue
        if not data["held"]:
            unavailable.append(papers[exam]["title"])
            continue
        results, duplicates = {}, set()
        for row in data["rows"]:
            if not isinstance(row, dict) or not isinstance(row.get("subject"), str):
                continue
            key = row["subject"]
            score = row.get("result")
            if key in results:
                duplicates.add(key)
            if (not isinstance(key, str) or not isinstance(score, dict) or
                    row.get("state") not in ("submitted", "expired") or key in results):
                continue
            # Both raw marks and possible marks must be valid, never trust a
            # supplied percentage.
            try:
                total = numeric(score.get("total"), positive=True)
                mark = numeric(score.get("marks"), maximum=total)
            except ValidationError:
                continue
            results[key] = (mark, total)
        rosters[exam] = {key: score for key, score in results.items() if key not in duplicates}

    rows = []
    for pk, name in people.items():
        record = saved.get(pk)
        if record and record.released is not None:
            rows.append({"participant": str(pk), "name": record.released["name"], "result": record.released,
                         "released": True, "oral_marks": record.marks})
            continue
        components = []
        for exam in selected:
            score = rosters.get(exam, {}).get(subject(group.edition_id, pk))
            components.append({"name": papers.get(exam, {}).get("title", f"Paper #{exam}"), "kind": "CBT",
                "marks": fmt(score[0]) if score else None, "total": fmt(score[1]) if score else None})
        marks = record.marks if record else {}
        for component in oral:
            components.append({"name": component["name"], "kind": "Oral",
                "marks": marks.get(component["id"]), "total": component["total"]})
        complete = bool(components) and all(c["marks"] is not None and c["total"] is not None for c in components)
        earned = sum((Decimal(c["marks"]) for c in components if c["marks"] is not None), Decimal(0))
        total = sum((Decimal(c["total"]) for c in components if c["total"] is not None), Decimal(0))
        result = {"name": name, "class": group.name, "year": group.edition.year,
                  "components": components, "marks": fmt(earned) if complete else None,
                  "total": fmt(total) if complete else None,
                  "percentage": fmt((earned * 100 / total).quantize(Decimal(".01"))) if complete else None}
        rows.append({"participant": str(pk), "name": name, "result": result, "released": False,
                     "oral_marks": marks, "ready": complete,
                     "preview": publication_hash(group.pk, pk, result) if complete else None})
    # Retain released history for staff even after a class change. Camper access
    # remains checked against the camper's current authorized identity/source.
    for pk, record in saved.items():
        if pk not in people and record.released is not None:
            rows.append({"participant": str(pk), "name": record.released["name"], "result": record.released,
                         "released": True, "oral_marks": record.marks, "historical": True})
    return {"group": group.pk, "class": group.name, "year": group.edition.year, "version": plan.version if plan else 0,
            "papers": [{"exam": exam, "title": row["title"]} for exam, row in papers.items()],
            "selected": selected, "oral_components": oral, "rows": rows, "unavailable": unavailable,
            "locked": any(r.released is not None for r in saved.values())}


class ExamResults(OperationsBaseView):
    def initial(self, request, *args, **kwargs):
        super().initial(request, *args, **kwargs)
        if not request.user.is_superuser or not request.user.is_active or not request.user.is_staff:
            raise PermissionDenied()

    def group(self, value):
        pk = serializers.IntegerField(min_value=1, max_value=2**63-1).run_validation(value)
        group = AcademicClass.objects.select_related("edition").filter(pk=pk, active=True).first()
        if not group:
            raise NotFound()
        return group

    def get(self, request):
        group = self.group(request.query_params.get("group"))
        plan = ExamProgramme.objects.filter(group=group).first()
        return Response(get_workspace(request, group, plan))

    def post(self, request):
        group = self.group(request.data.get("group"))
        action = request.data.get("action")
        if action == "pdf":
            from .exam_report import combined_report
            plan = ExamProgramme.objects.filter(group=group).first()
            workspace = get_workspace(request, group, plan)
            person = request.data.get("participant")
            if person is not None:
                person = str(participant_uuid(person))
                row = next((r for r in workspace["rows"] if r["participant"] == person), None)
                if not row:
                    raise NotFound()
                return combined_report([row], group.name, group.edition.year, private=True, individual=True)
            return combined_report(workspace["rows"], group.name, group.edition.year, private=True)
        with transaction.atomic():
            # Consistent order with class bindings. Serialize all draft and
            # release mutations, including concurrent first creation.
            CampEdition.objects.select_for_update().get(pk=group.edition_id)
            group = AcademicClass.objects.select_for_update().get(pk=group.pk, active=True)
            plan = ExamProgramme.objects.select_for_update().filter(group=group).first()
            version = serializers.IntegerField(min_value=0).run_validation(request.data.get("version"))
            if version != (plan.version if plan else 0):
                raise ValidationError("The gradebook changed. Refresh before saving again.")
            if action == "configure":
                return self.configure(request, group, plan)
            if not plan:
                raise ValidationError("Save the assessment components first.")
            if action == "save_marks":
                return self.save_marks(request, group, plan)
            if action == "release":
                return self.release(request, group, plan)
            raise ValidationError("Choose a valid gradebook action.")

    def configure(self, request, group, plan):
        if plan and plan.marks.filter(released__isnull=False).exists():
            raise ValidationError("Released assessment components are locked.")
        papers, oral = request.data.get("papers"), request.data.get("oral")
        scoped = scoped_papers(group)
        if (not isinstance(papers, list) or len(papers) > LIMIT or any(type(pk) is not int or pk not in scoped for pk in papers)
                or len(set(papers)) != len(papers)):
            raise ValidationError("Choose linked papers belonging to this class.")
        if not isinstance(oral, list) or len(oral) + len(papers) > LIMIT or not (oral or papers):
            raise ValidationError("Choose one to twelve assessment components.")
        existing = {c["id"]: c for c in plan.oral_components} if plan else {}
        components = []
        for row in oral:
            if not isinstance(row, dict):
                raise ValidationError("Enter a valid oral assessment.")
            name = row.get("name")
            if not isinstance(name, str) or not 1 <= len(name.strip()) <= 80:
                raise ValidationError("Enter an oral assessment name (up to 80 characters).")
            key = row.get("id")
            if key is not None and (not isinstance(key, str) or key not in existing):
                raise ValidationError("Refresh the gradebook before editing components.")
            components.append({"id": key or uuid4().hex, "name": name.strip(),
                               "total": fmt(numeric(row.get("total"), positive=True))})
        if (len({c["id"] for c in components}) != len(components)
                or len({c["name"].casefold() for c in components}) != len(components)):
            raise ValidationError("Give each oral assessment a unique name.")
        if plan:
            next_components = {c["id"]: c for c in components}
            for mark in plan.marks.values_list("marks", flat=True):
                for key in mark:
                    if next_components.get(key) != existing.get(key):
                        raise ValidationError("A component with saved marks cannot be changed or removed.")
        # No local activation until every selected remote paper is verified held.
        for exam in papers:
            result_policy(request, exam, "hold")
        if plan is None:
            plan = ExamProgramme.objects.create(group=group, papers=papers, oral_components=components)
        else:
            plan.papers, plan.oral_components = papers, components
            plan.version += 1
            plan.save()
        audit(request, "configure_results", plan, papers=papers, oral_components=components)
        return Response({"version": plan.version, "selected": papers, "oral_components": components})

    def save_marks(self, request, group, plan):
        pk = participant_uuid(request.data.get("participant"))
        if pk not in eligible_people(group):
            raise NotFound()
        incoming = request.data.get("marks")
        components = {c["id"]: Decimal(c["total"]) for c in plan.oral_components}
        if not isinstance(incoming, dict) or not incoming or set(incoming) - set(components):
            raise ValidationError("Enter marks for the configured oral assessments.")
        record, _ = ExamProgrammeMark.objects.get_or_create(programme=plan, participant_id=pk)
        if record.released is not None:
            raise ValidationError("This result has already been released and is locked.")
        previous = dict(record.marks)
        for key, value in incoming.items():
            if value is None:
                record.marks.pop(key, None)
            else:
                record.marks[key] = fmt(numeric(value, maximum=components[key]))
        record.history.append({"actor": request.user.pk, "at": timezone.now().isoformat(),
                               "before": previous, "after": dict(record.marks)})
        record.save(update_fields=["marks", "history"])
        plan.version += 1
        plan.save(update_fields=["version", "updated_at"])
        audit(request, "save_oral_marks", plan, changed_components=len(incoming))
        return Response({"version": plan.version, "oral_marks": record.marks})

    def release(self, request, group, plan):
        if request.data.get("confirmed") is not True:
            raise ValidationError("Confirm publication of the completed results.")
        previews = request.data.get("previews")
        if not isinstance(previews, dict) or not previews or len(previews) > 2000:
            raise ValidationError("Preview the completed results before publishing.")
        workspace = get_workspace(request, group, plan)
        if workspace["unavailable"]:
            raise ValidationError("Hold individual CBT results and refresh unavailable papers before publication.")
        ready = {str(row["participant"]): row for row in workspace["rows"] if row.get("ready") and not row["released"]}
        if any(pk not in ready or not isinstance(token, str) or
               not secrets.compare_digest(token, ready[pk]["preview"]) for pk, token in previews.items()):
            raise ValidationError("The scores changed or are incomplete. Refresh the preview and try again.")
        now = timezone.now()
        for pk in previews:
            record, _ = ExamProgrammeMark.objects.get_or_create(programme=plan, participant_id=participant_uuid(pk))
            result = ready[pk]["result"]
            result["released_at"] = now.isoformat()
            record.released, record.released_at, record.released_by = result, now, request.user
            record.save(update_fields=["released", "released_at", "released_by"])
        plan.version += 1
        plan.save(update_fields=["version", "updated_at"])
        audit(request, "release_results", plan, count=len(previews))
        return Response({"version": plan.version, "released": len(previews)})


def camper_combined(item, class_id):
    if class_id is None:
        return None
    # A camper who changes class can still obtain his or her released report
    # through the same authorized registration identity for the same edition.
    current = ExamProgramme.objects.filter(group_id=class_id).first()
    if current:
        row = current.marks.filter(participant_id=item.participant_id, released__isnull=False).first()
        if row:
            return {"state": "released", "result": row.released}
    historical = ExamProgrammeMark.objects.filter(participant_id=item.participant_id,
        programme__group__edition_id=item.order.edition_id, released__isnull=False).order_by("-released_at").first()
    if historical:
        return {"state": "released", "result": historical.released, **({"current_pending": True} if current else {})}
    return {"state": "pending", "result": None} if current else None
