"""Review-only compiled examination data and bounded local OCR; never write Madaar."""
import io
import csv
import re
import shutil
import subprocess
import tempfile
import unicodedata
from decimal import Decimal
from difflib import SequenceMatcher

from rest_framework.exceptions import ValidationError


def name_key(value):
    value = unicodedata.normalize("NFKD", str(value or "")).casefold().replace("’", "").replace("‘", "").replace("'", "")
    return " ".join("".join(c if c.isalnum() else " " for c in value if not unicodedata.combining(c)).split())


def class_key(value):
    return name_key(value).replace(" ", "").replace("‘", "")


def phonetic_key(value):
    # A deliberately lossy consonant skeleton for suggestions only, never an
    # automatic identity match. Supports common Arabic/Latin spellings.
    letters = dict(zip("ابتثجحخدذرزسشصضطظعغفقكلمنهويىةء", ("a","b","t","th","j","h","kh","d","dh","r","z","s","sh","s","d","t","z","a","gh","f","q","k","l","m","n","h","w","y","a","h","a")))
    text = "".join(letters.get(c,c) for c in name_key(value))
    text = re.sub(r"[aeiou]", "", text)
    return " ".join(sorted(re.sub(r"(.)\1+", r"\1", token) for token in text.split()))


def suggested_matches(name, people):
    tokens = set(name_key(name).split())
    def similarity(candidate):
        other = set(name_key(candidate).split())
        phonetic = phonetic_key(name)
        return max(SequenceMatcher(None, name_key(name), name_key(candidate)).ratio(),
                   len(tokens & other) / max(1, min(len(tokens), len(other))),
                   SequenceMatcher(None, phonetic, phonetic_key(candidate)).ratio() if phonetic else 0)
    return [pk for score, pk in sorted(((similarity(n), pk) for pk, n in people.items()), reverse=True)[:8] if score >= .45]


def computed_header(header):
    key = name_key(header)
    return key in {"cbt 50", "quran weighted", "fiqh 20", "final 100", "overall 100", "final score", "overall score", "percentage", "overall grade", "class position", "grade", "position", "status", "remarks", "remark"}


def compiled_workbook_rows(raw, sheet):
    from openpyxl import load_workbook
    from .exam_bulk_marks import bounded_rows, reject, MAX_ROWS, MAX_COLS
    cached = load_workbook(io.BytesIO(raw), read_only=True, data_only=True, keep_links=False)
    try:
        values = cached[sheet.title]
        sheet.reset_dimensions()
        values.reset_dimensions()
        rows = []
        for index, (formula_row, cached_row) in enumerate(zip(sheet.iter_rows(), values.iter_rows(), strict=True)):
            if index > MAX_ROWS or len(formula_row) > MAX_COLS:
                reject("Too many compiled results.")
            result = []
            for col, (f, c) in enumerate(zip(formula_row, cached_row, strict=True)):
                if f.data_type == "e" or c.data_type == "e":
                    reject("Correct spreadsheet errors first.")
                if f.data_type == "f":
                    if index == 0 or not computed_header(rows[0][col]):
                        reject("Raw marks and identity columns must be plain values, not formulas.")
                    # Cached values are provisional, never execute spreadsheet formulas.
                    result.append(c.value)
                else:
                    result.append(f.value)
            # Ignore cached intermediate contributions; recompute on server.
            rows.append(result)
        return bounded_rows(rows)
    finally:
        cached.close()


def ranked_pdf_rows(reader, selected_class):
    """Read a class-specific repeated-header ranked table with explicit column boundaries."""
    from .exam_bulk_marks import bounded_rows, reject
    rows = []
    active = False
    header = None
    classes = {"dawah", "tahdheebupper", "tahdheeblower", "talim", class_key(selected_class)}
    for page in reader.pages:
        for line in (page.extract_text(extraction_mode="layout") or "").splitlines():
            if class_key(line.strip()) in classes:
                active = class_key(line.strip()) == class_key(selected_class)
                header = None
                continue
            if not active:
                continue
            if re.search(r"\bCamper\b", line, re.I) and re.search(r"\bFinal\b", line, re.I):
                fields = list(re.finditer(r"\S.*?(?=\s{2,}|$)", line))
                header = [m.group().strip() for m in fields]
                if len(header) < 5 or name_key(header[0]) not in {"pos","position","rank"} or name_key(header[1]) != "camper":
                    reject("PDF rank and camper columns are not clearly separated.")
                starts = [m.start() for m in fields]
                if not rows:
                    rows.append(header)
                elif rows[0] != header:
                    reject("PDF column headings changed across pages.")
                continue
            if header and re.match(r"^\s*(?:\d+|—|–|-)\s{2,}\S", line):
                # Centered numerical cells may begin before the header by one
                # character, so keep a small left margin before numeric columns.
                cuts = [0, starts[1]-1] + [x-3 for x in starts[2:]] + [len(line)]
                cells = [line[a:b].strip() for a,b in zip(cuts,cuts[1:])]
                rows.append(["" if value in {"—", "–", "-", "Pending"} else value for value in cells])
    if not rows or len(rows) == 1:
        reject("No ranked result table found for this class. Use the Excel version or paste the table.")
    return bounded_rows(rows)


def image_rows(raw):
    from PIL import Image
    from .exam_bulk_marks import bounded_rows, reject
    if not shutil.which("tesseract"):
        reject("Image OCR is unavailable on this server. Paste the transcribed names and scores.")
    with Image.open(io.BytesIO(raw)) as image:
        if image.width * image.height > 8_000_000 or getattr(image, "n_frames", 1) != 1:
            reject("Choose one image up to eight megapixels.")
        with tempfile.TemporaryDirectory() as folder:
            path = folder + "/sheet.png"
            image.convert("RGB").save(path)
            try:
                result = subprocess.run(["tesseract", path, "stdout", "--psm", "6", "-l", "eng", "tsv"], capture_output=True, timeout=15, check=True)
            except (subprocess.SubprocessError, OSError):
                reject("Could not extract this image. Paste the transcribed table.")
    # Use word coordinates, rather than splitting on arbitrary OCR spaces.
    # The header and row column gaps must be visible; uncertain layouts fail closed.
    lines = {}
    for word in csv.DictReader(io.StringIO(result.stdout.decode("utf8")), delimiter="\t"):
        if word.get("level") == "5" and word.get("text", "").strip():
            key = tuple(word[k] for k in ("block_num", "par_num", "line_num"))
            lines.setdefault(key, []).append((int(word["left"]), int(word["width"]), word["text"]))
    grouped = []
    for line in lines.values():
        fields = []
        for left,width,word in sorted(line):
            if fields and left - fields[-1][1] < max(14, width // max(1, len(word)) * 3):
                fields[-1] = (fields[-1][0], left + width, fields[-1][2] + " " + word)
            else:
                fields.append((left, left + width, word))
        grouped.append(fields)
    if not grouped or len(grouped[0]) < 2:
        reject("OCR could not identify consistent columns. Paste the transcribed table.")
    header = grouped[0]
    # Column boundaries between well-separated header cells; blank or uncertain
    # values are shown for explicit review rather than converted to zero.
    cuts = [(a[1]+b[0])//2 for a,b in zip(header,header[1:])]
    rows = [[c[2] for c in header]]
    for line in grouped[1:]:
        row = [""] * len(header)
        for left,right,word in line:
            col = sum(left >= cut for cut in cuts)
            if col < len(cuts) and right > cuts[col]:
                reject("OCR column boundaries overlap. Paste the transcribed table.")
            row[col] = (row[col] + " " + word).strip()
        rows.append(row)
    return bounded_rows(rows)


def compiled_headers(headers, components):
    from .exam_bulk_marks import identify_headers, reject
    identity_aliases = {"camper", "camper name", "name", "full name", "student", "participant", "camper uuid", "camper id", "candidate id", "participant id", "house", "confirmed source name"}
    aliases = {"pos": "position", "position": "position", "rank": "position", "grade": "grade",
               "final 100": "score", "overall 100": "score", "final score": "score", "overall score": "score", "percentage": "score", "overall grade": "grade", "class position": "position", "remark": "remark", "remarks": "remark",
               "cbt raw": "cbt", "cbt max": "cbt_max", "status": "status"}
    clean = list(headers)
    metadata = {}
    for i, header in enumerate(headers):
        key = name_key(header)
        if key in aliases:
            meta = aliases[key]
        elif re.fullmatch(r"cbt \d+", key) and key != "cbt 50":
            meta = "cbt"
            metadata["cbt_header_max"] = int(key.split()[-1])
        elif key == "cbt 50" and not any(name_key(h) == "cbt raw" for h in headers):
            meta = "cbt"
            metadata["cbt_header_max"] = 50
        elif computed_header(header) or key.endswith("source name") and key != "confirmed source name":
            clean[i] = ""
            continue
        else:
            # Recognise exact subject/max pairs, allowing apostrophes and accents.
            matches = [c for c in components if key in {name_key(c["name"]), name_key(c["name"]) + " " + c["total"], name_key(c.get("subject", "")) + " " + c["total"]}]
            if len(matches) == 1:
                clean[i] = matches[0]["name"]
                continue
            if not matches and re.fullmatch(r".+ \d+", key) and key not in identity_aliases:
                # The consolidated workbook includes an empty Fiqh column for
                # some classes. Never silently discard a populated assessment.
                metadata["unused_" + str(i)] = i
                clean[i] = ""
            continue
        if meta in metadata:
            reject("Duplicate compiled result column.")
        metadata[meta] = i
        clean[i] = ""
    # Remove ignored headings and metadata without changing column indices.
    identity, scores = identify_headers(clean, components, subset=True)
    return identity, scores, metadata


def parse_metadata(metadata, at):
    from .exam_results import numeric, fmt
    from .exam_bulk_marks import reject
    result = {}
    for field, col in metadata.items():
        value = str(col) if field == "cbt_header_max" else at(col)
        if not value or value in {"—", "-", "Pending"}:
            continue
        if field.startswith("unused_"):
            reject("An unconfigured assessment contains a mark. Configure it before importing.")
        if field in {"score", "cbt", "cbt_max", "cbt_header_max"}:
            result[field] = fmt(numeric(value, maximum=Decimal(100) if field == "score" else Decimal(10000)))
        elif field == "position":
            if not value.isdigit() or not 1 <= int(value) <= 2000:
                reject("Invalid position.")
            result[field] = int(value)
        elif field == "grade":
            if value.upper() not in "ABCDEF" or len(value) != 1:
                reject("Invalid grade.")
            result[field] = value.upper()
        else:
            result[field] = value[:300]
    return result


def review_compiled(prepared, workspace, plan, strategy, errors):
    """Compare claimed CBT and final values to current authoritative CBT and proposed manual marks."""
    from .exam_subjects import config, weighted_grade, normalized_grade
    from copy import deepcopy
    cfg = config(plan.papers)
    by_id = {row["participant"]: row for row in workspace["rows"]}
    projected = {r["participant"]: r["result"].get("score", r["result"].get("percentage")) for r in workspace["rows"] if not r.get("historical")}
    for row in prepared:
        current = by_id[row["participant"]]
        supplied = row["compiled"]
        warnings = ["Imported assessment differs from an existing manual mark." for value in row["previous"].values() if value is not None]
        components = deepcopy(current["result"]["components"])
        cbt = [c for c in components if c["kind"] == "CBT"]
        evidence = [[c.get("weight_key"), c["marks"], c["total"]] for c in cbt]
        supplied["cbt_evidence"] = evidence
        if "cbt" in supplied:
            if not cbt or any(c["marks"] is None for c in cbt):
                warnings.append("Imported CBT is not yet available from Madaar; never substituted.")
            elif sum(Decimal(c["marks"]) for c in cbt) != Decimal(supplied["cbt"]):
                warnings.append("Imported CBT differs from Madaar. Madaar remains authoritative.")
        claimed_max = supplied.get("cbt_max", supplied.get("cbt_header_max"))
        if claimed_max and cbt and all(c["total"] is not None for c in cbt) and sum(Decimal(c["total"]) for c in cbt) != Decimal(claimed_max):
            warnings.append("Imported CBT maximum differs from Madaar.")
        for c in components:
            for manual in plan.oral_components:
                if c.get("weight_key") == "manual:" + manual["name"] and manual["id"] in row["changes"]:
                    c["marks"] = row["changes"][manual["id"]]
        calculated = None
        if components and all(c["marks"] is not None and c["total"] is not None for c in components):
            if cfg.get("grading_mode") == "weighted":
                calculated, _ = weighted_grade(components, cfg["component_weights"], cfg["grade_scale"])
            elif cfg.get("grading_mode") == "raw" or cfg["version"] == 1:
                calculated, _ = normalized_grade(sum(Decimal(c["marks"]) for c in components), sum(Decimal(c["total"]) for c in components), cfg["grade_scale"])
            else:
                from .exam_subjects import summarize_subjects, overall_subject_grade
                calculated, _ = overall_subject_grade(summarize_subjects(components, cfg["grade_scale"], cfg.get("assessment_weights")), cfg["grade_scale"], cfg.get("subject_weights"))
        if supplied.get("score") is not None and calculated != supplied["score"]:
            warnings.append("Imported final score differs from the calculated result or remains incomplete.")
        if strategy == "preserve" and current["released"]:
            errors.append({"row": row["row"], "message": "Withdraw the released report before preserving imported results."})
        if strategy == "preserve" and supplied.get("score") is not None and not supplied.get("grade"):
            errors.append({"row": row["row"], "message": "Provide an imported grade when preserving a final score."})
        if supplied.get("score") is not None and supplied.get("grade") and normalized_grade(Decimal(supplied["score"]), Decimal(100), cfg["grade_scale"])[1] != supplied["grade"]:
            warnings.append("Imported grade differs from configured grade bands.")
        projected[row["participant"]] = supplied["score"] if strategy == "preserve" and calculated is not None and supplied.get("score") is not None else calculated
        supplied["calculated_score"] = calculated
        supplied["warnings"] = warnings
    for row in prepared:
        supplied = row["compiled"]
        value = projected.get(row["participant"])
        position = 1 + sum(Decimal(other) > Decimal(value) for other in projected.values() if other is not None) if value is not None else None
        supplied["calculated_position"] = position
        if supplied.get("position") is not None and supplied["position"] != position:
            supplied["warnings"].append("Imported position differs from the projected class ranking.")
