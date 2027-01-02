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
from . import exam_subjects
from .launch_models import AcademicAssignment, AcademicClass
from .models import CampEnrollment, CampEdition, DICAdminAuditEvent, HouseAllocation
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


def report_identities(group, people):
    numbers = dict(CampEnrollment.objects.filter(edition_id=group.edition_id,
        participant_id__in=people).values_list("participant_id", "participant_number"))
    houses = dict(HouseAllocation.objects.filter(edition_id=group.edition_id,
        participant_id__in=people, status=HouseAllocation.Status.ALLOCATED).values_list("participant_id", "house__name"))
    return {pk: {"camper_id": numbers.get(pk) or str(pk), "house": houses.get(pk) or "Unassigned"} for pk in people}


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
        exam in exam_subjects.selected_papers(papers) for papers in ExamProgramme.objects.filter(group_id=class_id).values_list("papers", flat=True)))


def raw_roster(request, exam, *, breakdown=False):
    from .exams import exchange, ExamUnavailable
    data = exchange({"action": "assessment_roster", "exam": exam, "officer": request.user.pk,
                     **({"breakdown": True} if breakdown else {})})
    if not isinstance(data.get("rows"), list) or type(data.get("held")) is not bool:
        raise ExamUnavailable()
    return data


def publication_hash(group_id, participant_id, result):
    return hashlib.sha256(json.dumps([group_id, str(participant_id), result], sort_keys=True,
        ensure_ascii=False, separators=(",", ":")).encode()).hexdigest()


def released_revision(snapshot):
    return snapshot.get("revision", 0) if snapshot is not None else -1


def protected_components(components, record):
    if not record or record.released is None:
        return []
    return [c["id"] for c in components if c.get("added_revision", 0) <= released_revision(record.released)]


def get_workspace(request, group, plan):
    papers = scoped_papers(group)
    configuration = exam_subjects.config(plan.papers if plan else [])
    selected = configuration["selected"]
    mapped = configuration["version"] == 2
    revision = configuration.get("revision", 1 if mapped else 0)
    oral = plan.oral_components if plan else []
    saved = {row.participant_id: row for row in plan.marks.all()} if plan else {}
    people = eligible_people(group)
    identities = report_identities(group, people)
    from .exams import ExamUnavailable
    rosters = {}
    states = {}
    sat_subjects = set()
    question_lists = {}
    unavailable = []
    for exam in selected:
        if exam not in papers:
            unavailable.append(str(exam))
            continue
        try:
            mapping = configuration["mappings"].get(str(exam), {})
            breakdown = mapped and not mapping.get("combined")
            data = raw_roster(request, exam, breakdown=breakdown)
            if breakdown:
                questions, digest = exam_subjects.question_metadata(data)
                mapping = configuration["mappings"].get(str(exam), {})
                if digest != mapping.get("digest") or set(mapping.get("question_subjects", {})) != {str(q["id"]) for q in questions}:
                    raise ExamUnavailable()
                if questions is not None:
                    question_lists[exam] = questions
        except ExamUnavailable:
            # An unavailable partner must never be mistaken for a zero grade.
            unavailable.append(papers[exam]["title"])
            continue
        if not data["held"]:
            unavailable.append(papers[exam]["title"])
            continue
        results, duplicates, seen = {}, set(), set()
        states[exam] = {}
        for row in data["rows"]:
            if not isinstance(row, dict) or not isinstance(row.get("subject"), str):
                continue
            key = row["subject"]
            score = row.get("result")
            if row.get("state") in ("submitted", "expired"):
                sat_subjects.add(key)
            states[exam][key] = ("pending" if row.get("state") in ("submitted", "expired") else row.get("state") or "pending")
            if key in seen:
                duplicates.add(key)
            seen.add(key)
            if not isinstance(score, dict) or row.get("state") not in ("submitted", "expired") or key in duplicates:
                continue
            # Both raw marks and possible marks must be valid, never trust a
            # supplied percentage.
            try:
                total = numeric(score.get("total"), positive=True)
                mark = numeric(score.get("marks"), maximum=total)
            except ValidationError:
                continue
            score = (mark, total)
            results[key] = exam_subjects.question_marks(row, questions, score) if breakdown else score
        rosters[exam] = {key: score for key, score in results.items() if key not in duplicates}

    rows = []
    for pk, name in people.items():
        record = saved.get(pk)
        identity = identities[pk]
        key = subject(group.edition_id, pk)
        cbt_states = {str(exam): ("completed" if rosters.get(exam, {}).get(key) is not None else
            "unavailable" if exam not in states else states[exam].get(key, "absent")) for exam in selected}
        previous = record is not None and record.released is not None
        # A recorded manual mark (including zero) or a submitted/expired CBT
        # attempt is evidence of sitting an assessment, not mere registration.
        sat = key in sat_subjects or previous or bool(record and any(
            value is not None for value in record.marks.values()))
        if previous and released_revision(record.released) == revision:
            rows.append({"participant": str(pk), "name": record.released["name"], "result": record.released,
                         "released": True, "sat_exam": sat, "oral_marks": record.marks, "cbt_states": cbt_states, **identity, "protected_manual": protected_components(oral, record)})
            continue
        # Later manual assessments never cause a previously published CBT
        # score to be recalculated. The exact canonical subject scores on a
        # v2 published snapshot are authoritative for that camper's revision.
        prior_cbt = [c for c in record.released.get("components", []) if c["kind"] == "CBT"] if previous else []
        frozen_cbt = bool(previous and record.released.get("report_version") == 2)
        components = [dict(c) for c in prior_cbt] if frozen_cbt else []
        for index, exam in enumerate(selected if not frozen_cbt else []):
            score = rosters.get(exam, {}).get(subject(group.edition_id, pk))
            title = papers.get(exam, {}).get("title", f"Paper #{exam}")
            if mapped and exam in question_lists:
                parts = exam_subjects.paper_components(title, question_lists[exam],
                    configuration["mappings"][str(exam)]["question_subjects"], score)
                if previous:
                    # Legacy releases only retained paper totals. A newly
                    # classified revision may proceed only if the aggregate
                    # exactly matches that old published evidence.
                    prior = prior_cbt[index] if index < len(prior_cbt) else {}
                    if (len(prior_cbt) != len(selected) or any(c["marks"] is None for c in parts)
                            or Decimal(prior.get("marks") or "-1") != sum(Decimal(c["marks"]) for c in parts)
                            or Decimal(prior.get("total") or "-1") != sum(Decimal(c["total"]) for c in parts)):
                        parts = [{**c, "marks": None} for c in parts]
                components.extend([{**part, "weight_key": "paper:" + str(exam)} for part in parts])
            else:
                components.append({"name": title, "kind": "CBT", **({"subject": configuration["mappings"].get(str(exam), {}).get("label", "Combined CBT")} if mapped else {}),
                    "weight_key": "paper:" + str(exam),
                    "marks": fmt(score[0]) if score else None, "total": fmt(score[1]) if score else None})
        marks = record.marks if record else {}
        for component in oral:
            components.append({"name": component["name"], "kind": component.get("kind", "Oral"),
                **({"subject": component.get("subject", component["name"])} if mapped else {}),
                "marks": marks.get(component["id"]), "total": component["total"], "weight_key": "manual:" + component["name"]})
        complete = bool(components) and all(c["marks"] is not None and c["total"] is not None for c in components)
        earned = sum((Decimal(c["marks"]) for c in components if c["marks"] is not None), Decimal(0))
        total = sum((Decimal(c["total"]) for c in components if c["total"] is not None), Decimal(0))
        result = {"name": name, "class": group.name, "year": group.edition.year,
                  "components": components, **identity, "marks": fmt(earned) if complete else None,
                  "total": fmt(total) if complete else None,
                  "percentage": fmt((earned * 100 / total).quantize(Decimal(".01"))) if complete else None}
        if mapped:
            scale = configuration["grade_scale"]
            score100, grade = exam_subjects.normalized_grade(earned, total, scale) if complete else (None, None)
            subjects = exam_subjects.summarize_subjects(components, scale, configuration.get("assessment_weights"))
            if configuration.get("grading_mode") == "subjects":
                score100, grade = exam_subjects.overall_subject_grade(subjects, scale, configuration.get("subject_weights"))
            if configuration.get("grading_mode") == "weighted":
                # Canonical paper maxima must agree with the reviewed configuration.
                for paper_id, maximum in configuration.get("paper_maxima", {}).items():
                    parts = [c for c in components if c.get("weight_key") == "paper:" + paper_id]
                    if not parts or any(c["total"] is None for c in parts) or sum(Decimal(c["total"]) for c in parts) != Decimal(maximum):
                        for c in parts:
                            c["marks"] = None
                        complete = False
                score100, grade = exam_subjects.weighted_grade(components, configuration["component_weights"], scale)
                complete = complete and score100 is not None
                subjects = exam_subjects.summarize_subjects(components, scale, configuration.get("assessment_weights"))
                if not complete:
                    result.update(marks=None, total=None)
            for c in components:
                if c["marks"] is not None and c["total"] is not None:
                    c["percentage"], c["grade"] = exam_subjects.normalized_grade(Decimal(c["marks"]), Decimal(c["total"]), scale)
            result.update(report_version=2, revision=revision, score=score100, percentage=score100, grade=grade,
                          grade_scale=scale, subjects=subjects, grading_mode=configuration.get("grading_mode", "raw"),
                          remarks=exam_subjects.REMARKS.get(grade))
            if record:
                imported = next((h["compiled"] for h in reversed(record.history) if "compiled" in h), None)
                if imported:
                    evidence = [[c.get("weight_key"), c["marks"], c["total"]] for c in components if c["kind"] == "CBT"]
                    valid_import = imported.get("marks_snapshot") == record.marks and imported.get("cbt_evidence") == evidence and imported.get("configuration") == plan.papers
                    result["import_review"] = {"strategy": imported["strategy"], "warnings": imported.get("warnings", []),
                        "claimed_score": imported.get("score"), "claimed_grade": imported.get("grade"), "claimed_position": imported.get("position")}
                    if not valid_import:
                        result["import_review"]["warnings"] = [*result["import_review"]["warnings"], "Assessment evidence changed; imported final is no longer applied."]
                    elif complete and imported["strategy"] == "preserve" and imported.get("score") is not None:
                        result.update(score=imported["score"], percentage=imported["score"], grade=imported["grade"],
                                      remarks=imported.get("remark") or exam_subjects.REMARKS.get(imported["grade"]),
                                      grading_mode="imported", imported_position=imported.get("position"))
                override = next((h["remarks"] for h in reversed(record.history) if "remarks" in h), None)
                if override:
                    result["remarks"] = override
        rows.append({"participant": str(pk), "name": name, "result": result, "released": False, "sat_exam": sat,
                     "oral_marks": marks, "cbt_states": cbt_states, **identity, "has_history": bool(record and any("released_snapshot" in h for h in record.history)), "ready": complete, "previous_released": previous,
                     "protected_manual": protected_components(oral, record),
                     "preview": publication_hash(group.pk, pk, result) if complete else None})
    # Retain released history for staff even after a class change. Camper access
    # remains checked against the camper's current authorized identity/source.
    for pk, record in saved.items():
        if pk not in people and record.released is not None:
            rows.append({"participant": str(pk), "name": record.released["name"], "result": record.released,
                         "released": True, "sat_exam": True, "oral_marks": record.marks, "historical": True})
    rows = exam_subjects.rank_rows(rows, group.pk, publication_hash)
    return {"group": group.pk, "class": group.name, "year": group.edition.year, "version": plan.version if plan else 0,
            "papers": [{"exam": exam, "title": row["title"]} for exam, row in papers.items()],
            "selected": selected, "oral_components": oral, "rows": rows, "unavailable": unavailable,
            "subject_mode": mapped, "grade_scale": configuration["grade_scale"],
            "grading_mode": configuration.get("grading_mode", "raw") if plan else "subjects",
            "subject_weights": configuration.get("subject_weights", {}), "assessment_weights": configuration.get("assessment_weights", {}),
            "component_weights": configuration.get("component_weights", {}), "paper_maxima": configuration.get("paper_maxima", {}),
            "paper_mappings": {key: {"combined": True, "label": value["label"]} if value.get("combined") else {"digest": value["digest"], "ranges": value["ranges"]}
                               for key, value in configuration["mappings"].items()},
            "locked": any(r.released is not None and released_revision(r.released) == revision for r in saved.values()),
            "has_published": any(r.released is not None for r in saved.values()), "revision": revision,
            "published_revision": max((released_revision(r.released) for r in saved.values()), default=-1)}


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
        if request.query_params.get("history") is not None:
            pk = participant_uuid(request.query_params["history"])
            record = plan.marks.filter(participant_id=pk).first() if plan else None
            if not record:
                raise NotFound()
            events = [{key: item[key] for key in ("released_at", "released_by", "withdrawn_at", "withdrawn_by", "reason")
                       if key in item} | {"reference": item["released_snapshot"].get("report_reference")}
                      for item in record.history if "released_snapshot" in item]
            if record.released is not None:
                events.append({"released_at": record.released_at.isoformat(), "released_by": record.released_by_id,
                               "reference": record.released.get("report_reference")})
            return Response({"events": events}, headers={"Cache-Control": "private, no-store"})
        if request.query_params.get("paper") is not None:
            exam = serializers.IntegerField(min_value=1, max_value=2**63-1).run_validation(request.query_params["paper"])
            if exam not in scoped_papers(group):
                raise NotFound()
            questions, digest = exam_subjects.question_metadata(raw_roster(request, exam, breakdown=True))
            return Response({"exam": exam, "questions": questions, "digest": digest})
        workspace = get_workspace(request, group, plan)
        if not plan:
            # Read-only suggestions: metadata with full section coverage can
            # prefill setup; historical papers still need explicit mapping.
            suggestions = {}
            from .exams import ExamUnavailable
            for paper in workspace["papers"][:LIMIT]:
                exam = paper["exam"]
                try:
                    questions, digest = exam_subjects.question_metadata(raw_roster(request, exam, breakdown=True))
                except (ExamUnavailable, ValidationError):
                    continue
                if all(q.get("section") for q in questions):
                    ranges = []
                    for q in questions:
                        if ranges and ranges[-1]["subject"] == q["section"]:
                            ranges[-1]["end"] = q["number"]
                        else:
                            ranges.append({"start": q["number"], "end": q["number"], "subject": q["section"]})
                    suggestions[str(exam)] = {"digest": digest, "ranges": ranges}
            workspace["suggested_mappings"] = suggestions
        return Response(workspace)

    def all_class_pdf(self, request):
        """One edition-wide staff export, without a class selection or publication."""
        year = serializers.IntegerField(min_value=1900, max_value=9999).run_validation(request.data.get("year"))
        edition = CampEdition.objects.filter(year=year).first()
        if not edition:
            raise NotFound()
        groups = list(AcademicClass.objects.filter(edition=edition, active=True)
                      .select_related("edition").order_by("name", "pk"))
        if not groups:
            raise NotFound()
        plans = {plan.group_id: plan for plan in ExamProgramme.objects.filter(group__in=groups)}
        sections = []
        for group in groups:
            plan = plans.get(group.pk)
            if plan is None and scoped_papers(group):
                raise ValidationError(f"Configure the academic report for {group.name} before exporting all results.")
            workspace = get_workspace(request, group, plan)
            if workspace["unavailable"]:
                # A partial export could silently omit candidates who sat a
                # currently unreachable paper; require a complete source read.
                from .exams import ExamUnavailable
                raise ExamUnavailable(f"Results for {group.name} are unavailable. Retry the all-class download.")
            rows = [row for row in workspace["rows"] if row.get("sat_exam")]
            sections.append((group.name, rows))
        if not any(rows for _, rows in sections):
            raise ValidationError("No campers have recorded exam participation for this edition.")
        from .exam_report import all_class_report
        return all_class_report(sections, year)

    def post(self, request):
        action = request.data.get("action")
        if action == "all_class_pdf":
            return self.all_class_pdf(request)
        group = self.group(request.data.get("group"))
        if action in ("pdf", "pdf_bundle", "xlsx"):
            from .exam_report import combined_report
            plan = ExamProgramme.objects.filter(group=group).first()
            workspace = get_workspace(request, group, plan)
            if action in ("pdf_bundle", "xlsx"):
                from .exam_report import report_bundle, class_workbook
                rows = workspace["rows"]
                selection = request.data.get("participants")
                if selection is not None:
                    if not isinstance(selection, list) or not selection or len(selection) > 2000:
                        raise ValidationError("Select campers to download.")
                    ids = {str(participant_uuid(pk)) for pk in selection}
                    rows = [row for row in rows if row["participant"] in ids]
                    if len(rows) != len(ids):
                        raise NotFound()
                if selection is None:
                    rows = [row for row in rows if not row.get("historical")]
                return (report_bundle if action == "pdf_bundle" else class_workbook)(rows, group.name, group.edition.year)
            person = request.data.get("participant")
            if person is not None:
                person = str(participant_uuid(person))
                row = next((r for r in workspace["rows"] if r["participant"] == person), None)
                if not row:
                    raise NotFound()
                return combined_report([row], group.name, group.edition.year, private=True, individual=True)
            return combined_report([row for row in workspace["rows"] if not row.get("historical")], group.name, group.edition.year, private=True)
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
            if action == "withdraw":
                return self.withdraw(request, group, plan)
            if action == "remarks":
                return self.remarks(request, group, plan)
            raise ValidationError("Choose a valid gradebook action.")

    def configure(self, request, group, plan):
        existing_config = exam_subjects.config(plan.papers if plan else [])
        old_revision = existing_config.get("revision", 1 if existing_config["version"] == 2 else 0)
        published = list(plan.marks.filter(released__isnull=False).values_list("released", flat=True)) if plan else []
        latest_published = max((released_revision(snapshot) for snapshot in published), default=-1)
        locked = latest_published == old_revision
        revise = request.data.get("revise") is True
        if locked and not revise:
            raise ValidationError("Released assessment components are locked. Start an explicit revision to add later assessments.")
        if revise and (not locked or request.data.get("subject_mode") is not True):
            raise ValidationError("Start a revision only after release, using the subject report setup.")
        papers, oral = request.data.get("papers"), request.data.get("oral")
        scoped = scoped_papers(group)
        if (not isinstance(papers, list) or len(papers) > LIMIT or any(type(pk) is not int or pk not in scoped for pk in papers)
                or len(set(papers)) != len(papers)):
            raise ValidationError("Choose linked papers belonging to this class.")
        if not isinstance(oral, list) or len(oral) + len(papers) > LIMIT or not (oral or papers):
            raise ValidationError("Choose one to twelve assessment components.")
        mapped = request.data.get("subject_mode") is True
        revision = old_revision + 1 if revise else max(old_revision, 1) if mapped else 0
        if existing_config["version"] == 2 and not mapped:
            raise ValidationError("Subject report setup cannot be replaced with an older configuration.")
        if mapped and request.data.get("mapping_confirmed") is not True:
            raise ValidationError("Confirm every subject assignment before saving.")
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
            component = {"id": key or uuid4().hex, "name": name.strip(),
                         "total": fmt(numeric(row.get("total"), positive=True))}
            if mapped:
                component["subject"] = exam_subjects.subject_name(row.get("subject"))
                component["kind"] = serializers.ChoiceField(choices=("Oral", "Written", "Practical", "Manual")).run_validation(row.get("kind"))
                component["added_revision"] = existing[key].get("added_revision", old_revision) if key else revision
            components.append(component)
        if (len({c["id"] for c in components}) != len(components)
                or len({c["name"].casefold() for c in components}) != len(components)):
            raise ValidationError("Give each oral assessment a unique name.")
        if plan:
            next_components = {c["id"]: c for c in components}
            for mark in plan.marks.values_list("marks", flat=True):
                for key in mark:
                    before, after = existing.get(key), next_components.get(key)
                    if not before or not after or any(before[field] != after[field] for field in ("name", "total")):
                        raise ValidationError("A component with saved marks cannot be renamed, removed or have its maximum changed.")
        if published:
            if papers != existing_config["selected"]:
                raise ValidationError("A revision cannot alter previously approved CBT paper selection.")
            if revise and not any(c["id"] not in existing for c in components):
                raise ValidationError("Add a new oral, written or manual assessment for this revision.")
            by_id = {c["id"]: c for c in components}
            for key, before in existing.items():
                if before.get("added_revision", old_revision) > latest_published:
                    continue
                after = by_id.get(key)
                fields = ("name", "total", "subject", "kind") if existing_config["version"] == 2 else ("name", "total")
                if not after or any(before[field] != after[field] for field in fields):
                    raise ValidationError("Previously released assessment definitions cannot be changed.")
        paper_config = papers
        if mapped:
            scale = exam_subjects.grade_scale(request.data.get("grade_scale"))
            supplied = request.data.get("paper_mappings")
            if not isinstance(supplied, dict) or set(supplied) != {str(paper) for paper in papers}:
                raise ValidationError("Assign subjects to each selected CBT paper.")
            mappings = {}
            for exam in papers:
                mapping = supplied[str(exam)]
                if isinstance(mapping, dict) and mapping.get("combined") is True:
                    mappings[str(exam)] = {"combined": True, "label": exam_subjects.subject_name(mapping.get("label", "Combined CBT"))}
                else:
                    mappings[str(exam)] = exam_subjects.verified_mapping(raw_roster(request, exam, breakdown=True), mapping)
            if published and existing_config["version"] == 2:
                if scale != existing_config["grade_scale"] or mappings != existing_config["mappings"]:
                    raise ValidationError("Grade bands and CBT subject mappings are locked after first release.")
            grading_mode = serializers.ChoiceField(choices=("subjects", "raw", "weighted")).run_validation(
                request.data.get("grading_mode", existing_config.get("grading_mode", "raw") if published else "subjects"))
            subject_weights = exam_subjects.validate_weights(request.data.get("subject_weights", existing_config.get("subject_weights", {})))
            assessment_weights = exam_subjects.validate_weights(request.data.get("assessment_weights", existing_config.get("assessment_weights", {})), assessment=True)
            component_weights = exam_subjects.component_weights(request.data.get("component_weights", {}), papers, components) if grading_mode == "weighted" else {}
            supplied_maxima = request.data.get("paper_maxima", {})
            if grading_mode == "weighted" and (not isinstance(supplied_maxima, dict) or set(supplied_maxima) != {str(p) for p in papers}):
                raise ValidationError("Enter the maximum marks for every selected CBT paper.")
            paper_maxima = {key: fmt(numeric(value, positive=True)) for key, value in supplied_maxima.items()} if grading_mode == "weighted" else {}
            if published and (component_weights != existing_config.get("component_weights", {}) or paper_maxima != existing_config.get("paper_maxima", {})):
                raise ValidationError("Assessment weights are locked after publication.")
            if published and (grading_mode != existing_config.get("grading_mode", "raw")
                    or subject_weights != existing_config.get("subject_weights", {})
                    or assessment_weights != existing_config.get("assessment_weights", {})):
                raise ValidationError("Grading rules are locked after publication; withdraw affected reports first.")
            paper_config = {"version": 2, "revision": revision, "selected": papers, "mappings": mappings, "grade_scale": scale,
                            "grading_mode": grading_mode, "subject_weights": subject_weights, "assessment_weights": assessment_weights,
                            "component_weights": component_weights, "paper_maxima": paper_maxima}
        # No local activation until every selected remote paper is verified held.
        for exam in papers:
            result_policy(request, exam, "hold")
        if plan is None:
            plan = ExamProgramme.objects.create(group=group, papers=paper_config, oral_components=components)
        else:
            plan.papers, plan.oral_components = paper_config, components
            plan.version += 1
            plan.save()
        audit(request, "configure_results", plan, papers=papers, oral_components=components,
              **({"question_subjects": {key: value.get("ranges", []) for key, value in mappings.items()}, "grade_scale": scale} if mapped else {}))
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
        configuration = exam_subjects.config(plan.papers)
        if record.released is not None and released_revision(record.released) == configuration.get("revision", 1 if configuration["version"] == 2 else 0):
            raise ValidationError("This result has already been released and is locked.")
        protected = set(protected_components(plan.oral_components, record))
        previous = dict(record.marks)
        for key, value in incoming.items():
            normalized = fmt(numeric(value, maximum=components[key])) if value is not None else None
            if key in protected and normalized != previous.get(key):
                raise ValidationError("Previously published marks cannot be changed. Enter only the new assessment marks.")
            if normalized is None:
                record.marks.pop(key, None)
            else:
                record.marks[key] = normalized
        record.history.append({"actor": request.user.pk, "at": timezone.now().isoformat(),
                               "before": previous, "after": dict(record.marks)})
        record.save(update_fields=["marks", "history"])
        plan.version += 1
        plan.save(update_fields=["version", "updated_at"])
        audit(request, "save_oral_marks", plan, changed_components=len(incoming))
        return Response({"version": plan.version, "oral_marks": record.marks})

    def withdraw(self, request, group, plan):
        if request.data.get("confirmed") is not True:
            raise ValidationError("Confirm withdrawal.")
        reason = serializers.CharField(min_length=3, max_length=300).run_validation(request.data.get("reason"))
        values = request.data.get("participants")
        if not isinstance(values, list) or not values or len(values) > 2000:
            raise ValidationError("Select released reports.")
        ids = {participant_uuid(pk) for pk in values}
        records = list(plan.marks.select_for_update().filter(participant_id__in=ids, released__isnull=False))
        if len(records) != len(ids):
            raise ValidationError("Select existing released reports in this class.")
        for record in records:
            record.history.append({"released_snapshot": record.released, "released_at": record.released_at.isoformat(),
                "released_by": record.released_by_id, "withdrawn_at": timezone.now().isoformat(),
                "withdrawn_by": request.user.pk, "reason": reason})
            record.released = record.released_at = record.released_by = None
            record.save(update_fields=["released", "released_at", "released_by", "history"])
        plan.version += 1
        plan.save(update_fields=["version", "updated_at"])
        audit(request, "withdraw_results", plan, count=len(records), reason=reason)
        return Response({"version": plan.version, "withdrawn": len(records)})

    def remarks(self, request, group, plan):
        pk = participant_uuid(request.data.get("participant"))
        if pk not in eligible_people(group):
            raise NotFound()
        text = serializers.CharField(max_length=300, allow_blank=True).run_validation(request.data.get("remarks"))
        record, _ = ExamProgrammeMark.objects.get_or_create(programme=plan, participant_id=pk)
        if record.released is not None:
            raise ValidationError("Withdraw the report before changing its remarks.")
        record.history.append({"actor": request.user.pk, "at": timezone.now().isoformat(), "remarks": text})
        record.save(update_fields=["history"])
        plan.version += 1
        plan.save(update_fields=["version", "updated_at"])
        audit(request, "save_remarks", plan, participant=str(pk))
        return Response({"version": plan.version})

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
            result = dict(ready[pk]["result"])
            result.pop("import_review", None)
            result["released_at"] = now.isoformat()
            result["report_reference"] = "DIC-{}-{}".format(group.edition.year, uuid4().hex[:16].upper())
            if record.released is not None:
                record.history.append({"released_snapshot": record.released, "released_at": record.released_at.isoformat(),
                                       "released_by": record.released_by_id})
            record.released, record.released_at, record.released_by = result, now, request.user
            record.save(update_fields=["released", "released_at", "released_by", "history"])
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
            revision = exam_subjects.config(current.papers).get("revision", 0)
            return {"state": "released", "result": row.released,
                    **({"revision_pending": True} if released_revision(row.released) < revision else {})}
    historical = ExamProgrammeMark.objects.filter(participant_id=item.participant_id,
        programme__group__edition_id=item.order.edition_id, released__isnull=False).order_by("-released_at").first()
    if historical:
        return {"state": "released", "result": historical.released, **({"current_pending": True} if current else {})}
    return {"state": "pending", "result": None} if current else None
