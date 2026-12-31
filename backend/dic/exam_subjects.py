"""Versioned, explicitly mapped school report configuration and calculation."""
import hashlib
import json
import unicodedata
from collections import OrderedDict
from decimal import Decimal, ROUND_HALF_UP
from rest_framework.exceptions import ValidationError

DEFAULT_SCALE = {"A": "70", "B": "60", "C": "50", "D": "45", "E": "40", "F": "0"}


def config(papers):
    if isinstance(papers, list):
        return {"version": 1, "revision": 0, "selected": papers, "mappings": {}, "grade_scale": dict(DEFAULT_SCALE)}
    if not isinstance(papers, dict) or papers.get("version") != 2 or not isinstance(papers.get("selected"), list) or not isinstance(papers.get("mappings"), dict):
        raise ValidationError("Assessment setup is invalid. Contact the exam administrator.")
    return papers


def selected_papers(papers):
    return config(papers)["selected"]


def subject_name(value):
    if not isinstance(value, str) or not 1 <= len(value.strip()) <= 80:
        raise ValidationError("Enter a subject name (up to 80 characters).")
    return " ".join(value.strip().split())


def subject_key(value):
    return unicodedata.normalize("NFKC", value).replace("’", "'").replace("‘", "'").casefold()


def grade_scale(value):
    from .exam_results import numeric, fmt
    if not isinstance(value, dict) or set(value) != set(DEFAULT_SCALE):
        raise ValidationError("Enter all six grade boundaries A to F.")
    result = {letter: fmt(numeric(value[letter], maximum=Decimal(100))) for letter in DEFAULT_SCALE}
    thresholds = [Decimal(boundary) for boundary in result.values()]
    if thresholds[-1] != 0 or any(a <= b for a, b in zip(thresholds, thresholds[1:])):
        raise ValidationError("Grade boundaries must descend from A to F, with F beginning at zero.")
    return result


def question_metadata(data):
    from .exams import ExamUnavailable
    from .exam_results import numeric, fmt
    rows = data.get("questions")
    if not isinstance(rows, list) or not 1 <= len(rows) <= 200:
        raise ExamUnavailable()
    questions = []
    ids, numbers = set(), set()
    for row in rows:
        if (not isinstance(row, dict) or type(row.get("id")) is not int or row["id"] <= 0
                or type(row.get("number")) is not int or row["number"] < 0
                or row["id"] in ids or row["number"] in numbers
                or not isinstance(row.get("text"), str) or not row["text"].strip()):
            raise ExamUnavailable()
        try:
            total = fmt(numeric(row.get("total"), positive=True))
        except ValidationError:
            raise ExamUnavailable()
        question = {"id": row["id"], "number": row["number"], "text": row["text"], "total": total}
        if isinstance(row.get("section"), str) and 0 < len(row["section"].strip()) <= 80:
            question["section"] = row["section"].strip()
        questions.append(question)
        ids.add(row["id"])
        numbers.add(row["number"])
    questions.sort(key=lambda q: q["number"])
    digest = hashlib.sha256(json.dumps(questions, sort_keys=True, ensure_ascii=False,
                                      separators=(",", ":")).encode()).hexdigest()
    return questions, digest


def verified_mapping(data, submitted):
    """Confirm exact stable canonical question IDs; no inferred classification."""
    questions, digest = question_metadata(data)
    if (not isinstance(submitted, dict) or submitted.get("digest") != digest
            or not isinstance(submitted.get("ranges"), list) or not submitted["ranges"]):
        raise ValidationError("Review the current question list before assigning subject ranges.")
    ranges = submitted["ranges"]
    if len(ranges) > len(questions):
        raise ValidationError("Too many subject ranges.")
    mapped, normal = {}, []
    numbers = {q["number"] for q in questions}
    for r in ranges:
        if (not isinstance(r, dict) or type(r.get("start")) is not int or type(r.get("end")) is not int
                or r["start"] not in numbers or r["end"] not in numbers or r["end"] < r["start"]):
            raise ValidationError("Choose a valid inclusive question range.")
        name = subject_name(r.get("subject"))
        for q in (q for q in questions if r["start"] <= q["number"] <= r["end"]):
            key = str(q["id"])
            if key in mapped:
                raise ValidationError("Subject ranges overlap. Assign each question exactly once.")
            mapped[key] = name
        normal.append({"start": r["start"], "end": r["end"], "subject": name})
    if len(mapped) != len(questions):
        raise ValidationError("Assign a subject to every question. No gaps are allowed.")
    return {"digest": digest, "ranges": normal, "question_subjects": mapped}


def question_marks(row, questions, score):
    from .exam_results import numeric
    scores = row.get("question_marks")
    expected = {q["id"]: Decimal(q["total"]) for q in questions}
    if not isinstance(scores, list) or len(scores) != len(expected):
        return None
    marks = {}
    try:
        for obj in scores:
            if not isinstance(obj, dict) or type(obj.get("id")) is not int:
                return None
            key = obj["id"]
            if key not in expected or key in marks:
                return None
            total = numeric(obj.get("total"), positive=True)
            if total != expected[key]:
                return None
            marks[key] = numeric(obj.get("marks"), maximum=total)
    except ValidationError:
        return None
    if sum(marks.values()) != score[0] or sum(expected.values()) != score[1]:
        return None
    return marks


def paper_components(title, questions, mapping, marks):
    from .exam_results import fmt
    totals = OrderedDict()
    for question in questions:
        name = mapping[str(question["id"])]
        key = subject_key(name)
        item = totals.setdefault(key, {"name": title, "subject": name, "kind": "CBT", "total": Decimal(0),
                                      "marks": None if marks is None else Decimal(0)})
        item["total"] += Decimal(question["total"])
        if marks is not None:
            item["marks"] += marks[question["id"]]
    return [{**item, "marks": fmt(item["marks"]) if item["marks"] is not None else None,
             "total": fmt(item["total"])} for item in totals.values()]


def normalized_grade(earned, total, scale):
    from .exam_results import fmt
    score = (earned * 100 / total).quantize(Decimal(".01"), rounding=ROUND_HALF_UP)
    grade = next(letter for letter in DEFAULT_SCALE if score >= Decimal(scale[letter]))
    return fmt(score), grade


def summarize_subjects(components, scale, assessment_weights=None):
    from .exam_results import fmt
    totals = OrderedDict()
    assessment_weights = assessment_weights or {}
    for c in components:
        name = c["subject"]
        key = subject_key(name)
        item = totals.setdefault(key, {"name": name, "earned": Decimal(0), "possible": Decimal(0), "complete": True, "kinds": {}})
        if c["marks"] is None or c["total"] is None:
            item["complete"] = False
        if c["marks"] is not None:
            item["earned"] += Decimal(c["marks"])
        if c["total"] is not None:
            item["possible"] += Decimal(c["total"])
        if c["marks"] is not None and c["total"] is not None:
            kind = item["kinds"].setdefault(c["kind"], [Decimal(0), Decimal(0)])
            kind[0] += Decimal(c["marks"])
            kind[1] += Decimal(c["total"])
    subjects = []
    for item in totals.values():
        complete = item["complete"] and item["possible"] > 0
        weights = assessment_weights.get(subject_key(item["name"]), {})
        if complete and weights:
            weighted, total_weight = Decimal(0), Decimal(0)
            for kind, (earned, possible) in item["kinds"].items():
                weight = Decimal(weights.get(kind, possible))
                weighted += earned / possible * weight
                total_weight += weight
            score, grade = normalized_grade(weighted, total_weight, scale)
        else:
            score, grade = normalized_grade(item["earned"], item["possible"], scale) if complete else (None, None)
        subjects.append({"name": item["name"], "marks": fmt(item["earned"]) if complete else None,
                         "total": fmt(item["possible"]) if item["possible"] else None, "score": score, "grade": grade})
    return subjects


REMARKS = {"A": "Excellent", "B": "Very Good", "C": "Good", "D": "Fair", "E": "Pass", "F": "Fail"}


def validate_weights(value, *, assessment=False):
    from .exam_results import numeric, fmt
    if not isinstance(value, dict) or len(value) > 200:
        raise ValidationError("Enter valid subject weights.")
    result = {}
    for name, weight in value.items():
        key = subject_key(subject_name(name))
        if key in result:
            raise ValidationError("Duplicate subject weights.")
        if assessment:
            if not isinstance(weight, dict) or not weight or set(weight) - {"CBT", "Oral", "Written", "Practical", "Manual"}:
                raise ValidationError("Choose valid assessment types and weights.")
            result[key] = {kind: fmt(numeric(w, positive=True)) for kind, w in weight.items()}
        else:
            result[key] = fmt(numeric(weight, positive=True))
    return result


def overall_subject_grade(subjects, scale, weights=None):
    if not subjects or any(s["score"] is None for s in subjects):
        return None, None
    weights = weights or {}
    weighted = [(Decimal(s["score"]), Decimal(weights.get(subject_key(s["name"]), "1"))) for s in subjects]
    return normalized_grade(sum(score * weight for score, weight in weighted),
                            sum(weight for _, weight in weighted) * 100, scale)


def component_weights(value, papers, manual):
    """Explicit percentage allocation; each paper counts once, not each section."""
    from .exam_results import numeric, fmt
    expected = {"paper:" + str(p) for p in papers} | {"manual:" + c["name"] for c in manual}
    if not isinstance(value, dict) or set(value) != expected:
        raise ValidationError("Enter a weight for every assessment.")
    weights = {key: fmt(numeric(weight, maximum=Decimal(100), positive=True)) for key, weight in value.items()}
    if sum(map(Decimal, weights.values())) != 100:
        raise ValidationError("Assessment weights must total exactly 100%.")
    return weights


def weighted_grade(components, weights, scale):
    """Allocate a paper's weight proportionally to its classified question maxima."""
    from .exam_results import fmt
    groups = {}
    for c in components:
        groups.setdefault(c["weight_key"], []).append(c)
    if set(groups) != set(weights):
        return None, None
    total_score = Decimal(0)
    complete = True
    for key, parts in groups.items():
        weight = Decimal(weights[key])
        possible = sum((Decimal(c["total"]) for c in parts if c["total"] is not None), Decimal(0))
        for c in parts:
            if c["marks"] is None or c["total"] is None or not possible:
                complete = False
                continue
            marks, maximum = Decimal(c["marks"]), Decimal(c["total"])
            c["percentage"], c["grade"] = normalized_grade(marks, maximum, scale)
            contribution = marks / possible * weight
            c["contribution"] = fmt(contribution.quantize(Decimal(".01"), rounding=ROUND_HALF_UP))
            c["weight"] = fmt((maximum / possible * weight).quantize(Decimal(".01"), rounding=ROUND_HALF_UP))
            total_score += contribution
    return normalized_grade(total_score, Decimal(100), scale) if complete else (None, None)


def rank_rows(rows, group_id, hash_result):
    """Competition ranks (1, 1, 3), calculated only among complete active campers."""
    def score(row):
        result = row["result"]
        value = result.get("score", result.get("percentage"))
        return Decimal(value) if value is not None else None
    complete = sorted([r for r in rows if not r.get("historical") and score(r) is not None],
                      key=lambda r: (-score(r), r["name"].casefold(), r["participant"]))
    previous, position = None, 0
    for i, row in enumerate(complete, 1):
        value = score(row)
        if value != previous:
            position = i
        previous = value
        if not row["released"]:
            result = row["result"]
            result["position"] = result.get("imported_position") or position
            review = result.get("import_review")
            if review and review.get("claimed_position") is not None and review["claimed_position"] != position:
                review["warnings"].append("Imported position differs from the current class ranking.")
            if row.get("ready"):
                row["preview"] = hash_result(group_id, row["participant"], row["result"])
        row["class_position"] = position
    ranked = {r["participant"] for r in complete}
    return complete + [r for r in rows if r["participant"] not in ranked]
