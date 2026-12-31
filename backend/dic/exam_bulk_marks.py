"""Staff-only, preview-bound import of manually assessed marks."""
import base64
import binascii
import csv
import hashlib
import io
import json
import re
from collections import defaultdict
from decimal import Decimal
import unicodedata
from pathlib import PurePosixPath
from zipfile import ZipFile, BadZipFile

from django.core import signing
from django.db import transaction
from django.utils import timezone
from rest_framework import serializers
from rest_framework.exceptions import ValidationError
from rest_framework.response import Response

from . import exam_results
from .exam_result_models import ExamProgramme, ExamProgrammeMark
from .launch_models import AcademicClass
from .models import CampEdition

MAX_BYTES = 512 * 1024
MAX_UNPACKED = 12 * 1024 * 1024
MAX_ROWS = 1000
MAX_COLS = 24
SALT = "dic-exam-bulk-marks-v1"


def reject(message):
    raise ValidationError({"detail": message})


def normalized(value):
    return " ".join(unicodedata.normalize("NFKC", str(value or "")).strip().split()).casefold()


def cell_text(value):
    if value is None:
        return ""
    if not isinstance(value, (str, int, float)) or isinstance(value, bool):
        reject("Use plain text names and numeric marks, not dates or other cell types.")
    value = str(value).strip()
    if len(value) > 400 or value.startswith(("=", "+", "@")):
        reject("Use plain values only; formulas are not accepted.")
    return value


def read_rows(file_format, encoded, *, compiled_class=None):
    if not isinstance(encoded, str) or not encoded or len(encoded) > 4 * ((MAX_BYTES + 2) // 3):
        reject("Choose a file no larger than 512 KB.")
    try:
        raw = base64.b64decode(encoded, validate=True)
    except (ValueError, binascii.Error):
        reject("The upload is not valid. Choose the original file again.")
    if len(raw) > MAX_BYTES:
        reject("Choose a file no larger than 512 KB.")
    try:
        if file_format == "csv":
            source = csv.reader(io.StringIO(raw.decode("utf-8-sig"), newline=""), strict=True)
            return bounded_rows(source)
        if file_format == "xlsx":
            return workbook_rows(raw, compiled_class=compiled_class)
        if file_format == "docx":
            from docx import Document
            with ZipFile(io.BytesIO(raw)) as archive:
                if len(archive.infolist()) > 200 or sum(i.file_size for i in archive.infolist()) > MAX_UNPACKED:
                    reject("Word archive is too large.")
                for i in archive.infolist():
                    if i.flag_bits & 1 or i.filename.startswith("/") or ".." in PurePosixPath(i.filename).parts:
                        reject("Unsupported Word archive.")
                    if i.filename.endswith((".xml", ".rels")):
                        part = archive.read(i)
                        if b"<!DOCTYPE" in part.upper() or b"<!ENTITY" in part.upper() or (i.filename.endswith(".rels") and re.search(rb"TargetMode\s*=\s*['\"]External", part, re.I)):
                            reject("Unsupported Word XML or external link.")
            document = Document(io.BytesIO(raw))
            if len(document.tables) != 1:
                reject("Use a Word document with one marks table.")
            return bounded_rows([[cell.text for cell in row.cells] for row in document.tables[0].rows])
        if file_format in {"png", "jpg", "jpeg", "webp"}:
            from .exam_compiled_import import image_rows
            return image_rows(raw)
        if file_format == "pdf":
            from pypdf import PdfReader
            reader = PdfReader(io.BytesIO(raw))
            if reader.is_encrypted or len(reader.pages) > 30:
                reject("Use an unencrypted PDF with up to 30 pages.")
            if compiled_class:
                from .exam_compiled_import import ranked_pdf_rows
                return ranked_pdf_rows(reader, compiled_class)
            lines = []
            for page in reader.pages:
                extracted = page.extract_text(extraction_mode="layout")
                if not extracted.strip():
                    reject("Scanned PDFs require transcription into a marks table.")
                for line in extracted.splitlines():
                    if line.strip():
                        parts = re.split(r"\s{2,}|\t|\|", line.strip())
                        if lines and parts == lines[0]:
                            continue  # repeated page header
                        if lines and len(parts) != len(lines[0]):
                            reject("PDF rows have missing or inconsistent columns. Use CSV/Excel to preserve blank marks.")
                        lines.append(parts)
            if not lines or len(lines[0]) < 2:
                reject("Use a text PDF with separated table columns, or Excel.")
            return bounded_rows(lines)
    except (UnicodeError, csv.Error, BadZipFile, OSError):
        reject("Could not read this spreadsheet. Use a UTF-8 CSV or Excel .xlsx file.")
    except ValidationError:
        raise
    except Exception:
        reject("Could not read the marks document. Check its format.")
    reject("Use CSV, Excel .xlsx, Word .docx or a text PDF.")


def bounded_rows(source):
    rows = []
    for row in source:
        if not isinstance(row, (list, tuple)) or len(rows) >= MAX_ROWS + 1 or len(row) > MAX_COLS:
            reject("Use at most 1,000 camper rows and 24 columns.")
        rows.append([cell_text(v) for v in row])
    if not rows or not any(rows[0]):
        reject("The first row must contain column headings.")
    return rows


def workbook_rows(raw, *, compiled_class=None):
    from openpyxl import load_workbook
    # Reject zip bombs, hidden external connection parts, macros and traversal
    # before handing bounded input to the XML parser.
    with ZipFile(io.BytesIO(raw)) as archive:
        infos = archive.infolist()
        names = [item.filename for item in infos]
        if (len(infos) > 200 or len(set(names)) != len(names)
                or sum(item.file_size for item in infos) > MAX_UNPACKED
                or any(item.flag_bits & 1 for item in infos)):
            reject("Excel archive is too large or unsupported.")
        for item in infos:
            name = item.filename
            path = PurePosixPath(name)
            low = name.lower()
            if (path.is_absolute() or ".." in path.parts or "\\" in name
                    or re.search(r"externallinks|vbaproject|connections\.xml|querytables|embeddings|activex|oleobject", low)):
                reject("Excel external links, macros and embedded objects are not accepted.")
            if low.endswith((".xml", ".rels")):
                content = archive.read(item)
                if b"<!DOCTYPE" in content.upper() or b"<!ENTITY" in content.upper():
                    reject("Unsupported Excel XML.")
                if low.endswith(".rels") and re.search(rb"TargetMode\s*=\s*['\"]External['\"]", content, re.I):
                    reject("Excel external links are not accepted.")
    try:
        book = load_workbook(io.BytesIO(raw), read_only=True, data_only=False, keep_links=False)
        try:
            if compiled_class:
                from .exam_compiled_import import class_key, compiled_workbook_rows
                sheets = [sheet for sheet in book.worksheets if class_key(sheet.title) == class_key(compiled_class)]
                if not sheets and len(book.worksheets) == 1:
                    sheets = book.worksheets
                if len(sheets) != 1:
                    reject("Choose a workbook with exactly one worksheet named for the selected class.")
                return compiled_workbook_rows(raw, sheets[0])
            if len(book.worksheets) != 1 or len(book.sheetnames) != 1:
                reject("Use one worksheet containing the class marks.")
            sheet = book.worksheets[0]
            if (sheet.max_row or 0) > MAX_ROWS + 1 or (sheet.max_column or 0) > MAX_COLS:
                reject("Use at most 1,000 camper rows and 24 columns.")
            # Ignore potentially false worksheet dimensions; inspect every row.
            sheet.reset_dimensions()
            def values():
                for row in sheet.iter_rows():
                    if len(row) > MAX_COLS or any(c.data_type in ("f", "e") for c in row):
                        reject("Remove formulas and spreadsheet errors before import.")
                    yield [c.value for c in row]
            return bounded_rows(values())
        finally:
            book.close()
    except ValidationError:
        raise
    except Exception:
        reject("Could not read this Excel file. Use a standard .xlsx or CSV file.")


def components_for(plan, selected):
    all_components = {c["id"]: c for c in plan.oral_components}
    if (not isinstance(selected, list) or not selected or len(selected) > len(all_components)
            or any(not isinstance(key, str) or key not in all_components for key in selected)
            or len(set(selected)) != len(selected)):
        reject("Select the manual assessments already configured for this class.")
    return [all_components[key] for key in selected]


def header_for(component):
    return "{} (max {}) [{}]".format(component["name"], component["total"], component["id"])


def template(people, components):
    from openpyxl import Workbook
    from openpyxl.styles import Font
    if len(people) > MAX_ROWS:
        reject("This class exceeds the bulk import row limit.")
    book = Workbook()
    sheet = book.active
    sheet.title = "Class marks"
    sheet.append(["Camper UUID", "Camper name", *[header_for(c) for c in components]])
    for cell in sheet[1]:
        cell.font = Font(bold=True)
        cell.data_type = "s"
    for pk, name in people.items():
        sheet.append([str(pk), name, *[None for _ in components]])
        for cell in sheet[sheet.max_row][:2]:
            cell.data_type = "s"
    sheet.freeze_panes = "C2"
    sheet.column_dimensions["A"].width = 40
    sheet.column_dimensions["B"].width = 32
    output = io.BytesIO()
    book.save(output)
    return base64.b64encode(output.getvalue()).decode("ascii")


def identify_headers(headers, components, subset=False):
    # A generated template has stable component identifiers, but a teacher
    # sheet may use exact assessment names or a simple Name/Score header.
    name_aliases = {"name", "full name", "camper", "camper name", "participant", "participant name", "student", "student name"}
    id_aliases = {"uuid", "camper uuid", "participant uuid", "camper id", "participant id", "candidate id", "id"}
    scores = {}
    identity = {}
    for col, header in enumerate(headers):
        label = normalized(header)
        if not label:
            continue
        kind = "name" if label in name_aliases else ("uuid" if label in id_aliases else "house" if label in {"house", "camp house"} else "source" if label == "confirmed source name" else None)
        if kind:
            if kind in identity:
                reject("Remove duplicate identity columns.")
            identity[kind] = col
            continue
        matches = [c["id"] for c in components if label in {normalized(c["name"]), normalized(header_for(c)), normalized(c["id"])}]
        if label in {"s/n", "sn", "no", "serial", "serial number"}:
            continue
        for c in components:
            header_match = re.fullmatch(r"(.+?)\s*(?:/\s*|\(\s*(?:max\s*)?)([0-9.]+)(?:\s*marks?)?\s*\)?", label)
            explicit_max = bool(header_match and header_match.group(1).strip() in {normalized(c["name"]), normalized(c.get("subject", ""))}
                                and header_match.group(2) == c["total"])
            if explicit_max or label in {normalized(c.get("subject", "")), normalized(c["name"] + " /" + c["total"]),
                         normalized(c["name"] + " (" + c["total"] + ")")}:
                if c["id"] not in matches:
                    matches.append(c["id"])
        if len(components) == 1 and label in {"score", "scores", "mark", "marks", "grade", "oral score", "oral marks"}:
            matches = [components[0]["id"]]
        if len(matches) != 1 or matches[0] in scores:
            reject("Unrecognized or duplicate mark column: {}. Use the template or select matching assessments.".format(header[:100]))
        scores[matches[0]] = col
    if not ({"name", "uuid"} & set(identity)) or not scores or (not subset and set(scores) != {c["id"] for c in components}):
        reject("Include camper UUID or name and a column for every selected assessment.")
    return identity, scores


def mutable_change(plan, record, component_id, value):
    if not record or record.released is None:
        return True
    if record.marks.get(component_id) == value:
        return True  # no change to a prior release
    # The subject-report PR introduces these shared revision guards. Until it
    # is deployed, preserve the original behaviour: all released marks lock.
    protected = getattr(exam_results, "protected_components", None)
    released_revision = getattr(exam_results, "released_revision", None)
    if protected is None or released_revision is None:
        return False
    from .exam_subjects import config
    configuration = config(plan.papers)
    revision = configuration.get("revision", 1 if configuration["version"] == 2 else 0)
    return released_revision(record.released) < revision and component_id not in protected(plan.oral_components, record)


def prepare(plan, people, components, rows, records, identities=None, subset=False, compiled=False):
    from .exam_compiled_import import compiled_headers, name_key, suggested_matches
    identity, scores, metadata = compiled_headers(rows[0], components) if compiled else (*identify_headers(rows[0], components, subset=subset), {})
    aliases = defaultdict(list)
    for pk, record in records.items():
        if pk in people:
            for event in record.history:
                if event.get("confirmed_alias"):
                    aliases[name_key(event["confirmed_alias"])].append(pk)
    maxima = {c["id"]: Decimal(c["total"]) for c in components}
    by_name = defaultdict(list)
    identities = identities or {}
    by_id = {str(pk): pk for pk in people}
    by_id.update({exam_results.subject(plan.group.edition_id, pk): pk for pk in people})
    for pk, identity_fields in identities.items():
        for field in ("camper_id", "candidate_id"):
            if identity_fields.get(field):
                key = identity_fields[field].casefold()
                by_id[key] = pk if key not in by_id or by_id[key] == pk else None
    for pk, name in people.items():
        by_name[normalized(name)].append(pk)
    seen = set()
    preview, errors = [], []
    blanks = 0
    for index, row in enumerate(rows[1:], 2):
        if not any(row):
            continue
        def at(col):
            return row[col] if col < len(row) else ""
        suggestions = []
        try:
            if any(at(c) for c in range(len(row)) if c >= len(rows[0]) or not rows[0][c]):
                reject("A value is in a column without a heading.")
            name = at(identity["name"]) if "name" in identity else ""
            uid = at(identity["uuid"]) if "uuid" in identity else ""
            house = at(identity["house"]) if "house" in identity else ""
            source = at(identity["source"]) if "source" in identity else ""
            if source and not uid:
                reject("Confirm an alias with an explicit camper ID.")
            if uid:
                pk = by_id.get(uid.lower())
                if pk is None:
                    suggestions = [{"participant": str(p), "name": people[p], **identities.get(p, {})} for p in suggested_matches(name, people)]
                    reject("Camper UUID is not eligible in this class.")
                if name and normalized(name) != normalized(people[pk]) and pk not in aliases.get(name_key(name), []):
                    suggestions = [{"participant": str(pk), "name": people[pk], **identities.get(pk, {})}]
                    reject("Camper name does not match the provided UUID.")
            else:
                matches = list(set(by_name.get(normalized(name), []) + aliases.get(name_key(name), [])))
                if house:
                    matches = [pk for pk in matches if normalized(identities.get(pk, {}).get("house")) == normalized(house)]
                if len(matches) != 1 or not name:
                    suggested = matches or suggested_matches(name, people)
                    suggestions = [{"participant": str(pk), "name": people[pk], **identities.get(pk, {})} for pk in suggested[:8]]
                    reject("Name is missing, unmatched or ambiguous; include the camper UUID from the class template.")
                pk = matches[0]
            if house and normalized(identities.get(pk, {}).get("house")) != normalized(house):
                reject("House does not match the camper.")
            if pk in seen:
                reject("Duplicate camper row; keep exactly one row.")
            seen.add(pk)
            record = records.get(pk)
            old = record.marks if record else {}
            updates = {}
            previous = {}
            for key, col in scores.items():
                value = at(col)
                if value == "":
                    blanks += 1
                    continue  # blank never erases a recorded mark
                try:
                    if "/" in value:
                        earned, maximum = value.split("/", 1)
                        if exam_results.numeric(maximum.strip(), positive=True) != maxima[key]:
                            reject("The scoresheet maximum does not match the configured assessment.")
                        value = earned.strip()
                    value = exam_results.fmt(exam_results.numeric(value, maximum=maxima[key]))
                except ValidationError:
                    reject("Invalid mark for {} (0–{}, at most two decimal places).".format(
                        next(c["name"] for c in components if c["id"] == key), maxima[key]))
                if not mutable_change(plan, record, key, value):
                    reject("A published mark is locked; add a new assessment revision first.")
                if old.get(key) != value:
                    updates[key] = value
                    previous[key] = old.get(key)
            if source and source != name and any(other != pk for other in aliases.get(name_key(source), []) + by_name.get(normalized(source), [])):
                reject("This alias already belongs to another camper.")
            imported = {}
            if compiled:
                from .exam_compiled_import import parse_metadata
                imported = parse_metadata(metadata, at)
            if updates or imported or source:
                preview.append({"row": index, "participant": str(pk), "name": people[pk],
                                "changes": updates, "previous": previous, **({"alias": source} if source and source != name else {}), **({"compiled": imported} if compiled else {})})
        except ValidationError as exc:
            detail = exc.detail
            errors.append({"row": index, "message": str(detail.get("detail", "Invalid row.")) if isinstance(detail, dict) else "Invalid row.",
                           "suggestions": suggestions, "identity_columns": identity})
    return preview, errors, blanks


def proof(user, plan, selected, preview):
    data = [str(user.pk), plan.group_id, plan.version, selected, preview]
    return hashlib.sha256(json.dumps(data, sort_keys=True, ensure_ascii=False,
                                     separators=(",", ":")).encode()).hexdigest()


class ExamBulkMarks(exam_results.ExamResults):
    """Exports roster identifiers, previews imports, and commits only verified changes."""
    http_method_names = ["post", "options"]

    def post(self, request):
        group = self.group(request.data.get("group"))
        action = request.data.get("action")
        if action not in ("template", "preview", "save"):
            reject("Choose template, preview or save.")
        version = serializers.IntegerField(min_value=1).run_validation(request.data.get("version"))
        selected = request.data.get("components")
        if action == "template":
            plan = ExamProgramme.objects.filter(group=group).first()
            if not plan or version != plan.version:
                reject("The gradebook changed. Refresh before downloading.")
            components = components_for(plan, selected)
            return Response({"xlsx": template(exam_results.eligible_people(group), components),
                             "filename": "dic-class-marks.xlsx"}, headers={"Cache-Control": "private, no-store"})
        compiled = request.data.get("mode") == "compiled"
        strategy = request.data.get("strategy", "recalculate")
        if strategy not in ("recalculate", "preserve") or not compiled and strategy != "recalculate":
            reject("Choose a valid import strategy.")
        edited = request.data.get("edited_rows")
        files = request.data.get("files")
        if files is not None:
            if not isinstance(files, list) or not 1 <= len(files) <= 5 or any(not isinstance(f, dict) for f in files):
                reject("Upload one to five scoresheets at a time.")
            sources = [bounded_rows(f["edited_rows"]) if isinstance(f.get("edited_rows"), list)
                       else read_rows(f.get("format"), f.get("content"), compiled_class=group.name if compiled else None) for f in files]
        else:
            sources = [bounded_rows(edited) if isinstance(edited, list) else read_rows(request.data.get("format"), request.data.get("content"), compiled_class=group.name if compiled else None)]
        if sum(len(rows) for rows in sources) > MAX_ROWS + 1 + len(sources):
            reject("Use at most 1,000 total rows in one import.")
        image_source = any(f.get("format") in {"png","jpg","jpeg","webp"} for f in files) if files is not None else request.data.get("format") in {"png","jpg","jpeg","webp"}
        with transaction.atomic():
            # Use the same lock sequence as single entry, configuration and
            # publication. Re-resolve eligibility and all rows on confirmed save.
            CampEdition.objects.select_for_update().get(pk=group.edition_id)
            group = AcademicClass.objects.select_for_update().get(pk=group.pk, active=True)
            plan = ExamProgramme.objects.select_for_update().filter(group=group).first()
            if not plan or version != plan.version:
                reject("The gradebook changed. Refresh and preview again.")
            if compiled and exam_results.exam_subjects.config(plan.papers)["version"] != 2:
                reject("Configure the subject report and grade scale before importing compiled results.")
            components = components_for(plan, selected)
            people = exam_results.eligible_people(group)
            records = {record.participant_id: record for record in plan.marks.select_for_update()}
            identities = exam_results.report_identities(group, people)
            prepared, errors, blanks = [], [], 0
            merged = {}
            for index, rows in enumerate(sources, 1):
                part, issues, gaps = prepare(plan, people, components, rows, records, identities, subset=len(sources) > 1, compiled=compiled)
                errors.extend({**issue, "file": index} for issue in issues)
                blanks += gaps
                for row in part:
                    old = merged.get(row["participant"])
                    if not old:
                        merged[row["participant"]] = row
                    elif set(old["changes"]) & set(row["changes"]) or compiled or old.get("alias") and row.get("alias") and old["alias"] != row["alias"]:
                        errors.append({"file": index, "row": row["row"], "message": "Duplicate or conflicting mark across scoresheets."})
                    else:
                        old["changes"].update(row["changes"])
                        old["previous"].update(row["previous"])
                        if row.get("alias"):
                            old["alias"] = row["alias"]
            prepared = list(merged.values())
            alias_owners = {}
            from .exam_compiled_import import name_key
            for row in prepared:
                if row.get("alias"):
                    alias = name_key(row["alias"])
                    if alias in alias_owners and alias_owners[alias] != row["participant"]:
                        errors.append({"row": row["row"], "message": "One alias was assigned to multiple campers."})
                    alias_owners[alias] = row["participant"]
            if compiled:
                from .exam_compiled_import import review_compiled
                review_compiled(prepared, exam_results.get_workspace(request, group, plan), plan, strategy, errors)
            digest = proof(request.user, plan, [selected, compiled, strategy], prepared)
            count = sum(len(row["changes"]) for row in prepared)
            if action == "preview":
                token = signing.dumps(digest, salt=SALT) if prepared and not errors else None
                return Response({"rows": prepared, "errors": errors, "blanks": blanks,
                                 "cells": count, "token": token, "editable_rows": sources[0] if (errors or compiled or image_source) and len(sources) == 1 else None,
                                 "editable_files": sources if (errors or compiled or image_source) and len(sources) > 1 else None}, headers={"Cache-Control": "private, no-store"})
            supplied = request.data.get("token")
            if request.data.get("confirmed") is not True or not isinstance(supplied, str) or len(supplied) > 2048:
                reject("Review and confirm the spreadsheet before saving.")
            try:
                prior = signing.loads(supplied, salt=SALT, max_age=900)
            except signing.BadSignature:
                reject("Preview expired or invalid. Preview the file again.")
            if errors or not prepared or prior != digest:
                reject("The file, gradebook or eligible camper list changed. Preview again.")
            now = timezone.now().isoformat()
            from uuid import UUID
            for row in prepared:
                pk = UUID(row["participant"])
                record = records.get(pk)
                if record is None:
                    record = ExamProgrammeMark(programme=plan, participant_id=pk)
                before = dict(record.marks)
                record.marks = {**before, **row["changes"]}
                record.history.append({"actor": request.user.pk, "at": now, "before": before,
                                       "after": dict(record.marks), "source": "bulk_import",
                                       **({"confirmed_alias": row["alias"]} if row.get("alias") else {}),
                                       **({"compiled": {**row["compiled"], "strategy": strategy, "marks_snapshot": dict(record.marks), "configuration": plan.papers}} if compiled else {})})
                if record.pk:
                    record.save(update_fields=["marks", "history"])
                else:
                    record.save(force_insert=True)
            plan.version += 1
            plan.save(update_fields=["version", "updated_at"])
            exam_results.audit(request, "bulk_save_marks", plan, count=len(prepared), changed_components=count)
            return Response({"version": plan.version, "rows": len(prepared), "cells": count},
                            headers={"Cache-Control": "private, no-store"})
