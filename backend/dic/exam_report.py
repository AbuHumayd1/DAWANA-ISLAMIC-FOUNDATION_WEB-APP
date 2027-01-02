"""One released Madaar result, scoped to the class linked by Operations."""
import base64
from io import BytesIO
from xml.sax.saxutils import escape
from zoneinfo import ZoneInfo

from django.utils import timezone
from rest_framework.exceptions import NotFound
from rest_framework.response import Response

from .identity_branding import official_logo_data
from .launch_models import AcademicClass
from .portrait_pdf import PDFUnavailable, image_data, require_pdf_dependencies


def report_response(binding, name, row, *, private=False):
    score = row.get("result")
    if (row.get("state") not in ("submitted", "expired") or not isinstance(score, dict)
            or any(score.get(k) in (None, "") for k in ("marks", "total", "percentage"))):
        raise NotFound()
    group = AcademicClass.objects.select_related("edition").filter(
        pk=binding["class"], edition_id=binding["edition"]).first()
    if not group:
        raise NotFound()
    logo = official_logo_data()
    if not logo:
        raise PDFUnavailable()
    require_pdf_dependencies()
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.styles import ParagraphStyle
    from reportlab.pdfgen.canvas import Canvas
    from reportlab.platypus import Paragraph

    output = BytesIO()
    page = Canvas(output, pagesize=A4)
    page.setTitle("Dawana | Examination report")
    green, gold, ink = "#104838", "#b38939", "#172f2a"

    def box(x, y, w, h, colour):
        page.setFillColor(colour)
        page.rect(x, y, w, h, fill=1, stroke=0)

    def label(x, y, text, size=10, colour=green, bold=False, width=480, height=42):
        for pt in range(size, 4, -1):
            style = ParagraphStyle("report", fontName="Helvetica-Bold" if bold else "Helvetica",
                                   textColor=colour, fontSize=pt, leading=pt * 1.19)
            paragraph = Paragraph(escape(str(text)), style)
            _, used = paragraph.wrap(width, height)
            if used <= height:
                paragraph.drawOn(page, x, y - used)
                return
        raise PDFUnavailable()

    box(0, 827, 596, 15, green)
    page.drawImage(image_data(logo), 48, 722, 94, 72, preserveAspectRatio=True, mask="auto")
    label(160, 778, "DAWANA ISLAMIC FOUNDATION", 19, green, True, 390)
    label(160, 748, f"DAARUL ISLAM CAMP   /   {group.edition.year}", 12, ink)
    box(48, 701, 499, 2, gold)
    label(48, 672, "CBT examination score", 28, ink, True)
    label(48, 609, "CAMPER", 10, green, True)
    label(48, 590, name, 18, ink, True, 498, 48)
    label(48, 530, "CLASS", 10, green, True)
    label(48, 511, group.name, 15, ink)
    label(48, 455, "EXAMINATION", 10, green, True)
    label(48, 436, binding["title"], 15, ink, False, 498, 59)
    box(48, 315, 499, 39, green)
    box(48, 241, 499, 74, "#edf5ef")
    for x, heading, value in (
        (63, "MARKS", f'{score["marks"]} / {score["total"]}'),
        (248, "PERCENTAGE", f'{score["percentage"]}%'),
        (410, "GRADE", score.get("grade") or "—"),
    ):
        label(x, 340, heading, 10, "#ffffff", True, 120)
        label(x, 290, value, 17, green, True, 130 if x == 410 else 152)
    label(48, 207, "Graded result · staff copy" if private else "Released result", 13, green, True)
    label(48, 182, "CBT only. For the full academic report, use the Academic Report Centre." if private else
          "This report shows the result released by the examination team. For corrections, please contact the camp secretariat with your camper ID and this report.", 11, ink)
    box(48, 98, 499, 1, gold)
    issued = timezone.localtime(timezone.now(), ZoneInfo("Africa/Lagos"))
    label(48, 81, f'Exam #{binding["exam"]}    /    Generated {issued:%d %B %Y, %H:%M} WAT', 10)
    label(421, 81, "PRIVATE COPY", 10, green, True, 125)
    page.save()
    return Response({"pdf": base64.b64encode(output.getvalue()).decode("ascii")},
                    headers={"Cache-Control": "private, no-store"})


def combined_report(rows, class_name, year, *, private=False, individual=False, title="Cumulative assessment results"):
    """Generate a real, paginated PDF; never depend on browser print styles."""
    require_pdf_dependencies()
    from reportlab.lib.pagesizes import A4, landscape
    from reportlab.lib.styles import ParagraphStyle
    from reportlab.lib import colors
    from reportlab.platypus import SimpleDocTemplate, Paragraph, Spacer, Table, TableStyle
    logo = official_logo_data()
    if not logo:
        raise PDFUnavailable()
    green, ink, gold = colors.HexColor("#103E30"), colors.HexColor("#172420"), colors.HexColor("#B79B58")
    if individual and rows[0]["result"].get("report_version") == 2:
        return _academic_sheet(rows[0], class_name, year, private, logo)
    page_size = A4 if individual else landscape(A4)
    output = BytesIO()
    doc = SimpleDocTemplate(output, pagesize=page_size, topMargin=110, bottomMargin=44,
                            leftMargin=32, rightMargin=32, title="Dawana | " + title)
    regular = ParagraphStyle("body", fontName="Helvetica", fontSize=9, leading=12, textColor=ink)
    small = ParagraphStyle("small", parent=regular, fontSize=8, leading=10)
    header = ParagraphStyle("header", parent=small, fontName="Helvetica-Bold", textColor=colors.white)
    bold = ParagraphStyle("bold", parent=regular, fontName="Helvetica-Bold")
    def p(value, style=regular):
        return Paragraph(escape(str(value)), style)
    def page(canvas, document):
        width, height = page_size
        canvas.setFillColor(green)
        canvas.rect(0, height-10, width, 10, stroke=0, fill=1)
        canvas.drawImage(image_data(logo), 32, height-82, 62, 60, preserveAspectRatio=True, mask="auto")
        canvas.setFont("Helvetica-Bold", 16)
        canvas.drawString(108, height-43, "DAWANA ISLAMIC FOUNDATION")
        canvas.setFont("Helvetica", 10)
        canvas.drawString(108, height-61, f"DAARUL ISLAM CAMP  /  {year}  /  {class_name}")
        canvas.setStrokeColor(gold)
        canvas.line(32, height-85, width-32, height-85)
        canvas.setFont("Helvetica", 8)
        canvas.drawString(32, 25, "CONFIDENTIAL STAFF COPY" if private else "RELEASED RESULT  /  PRIVATE CAMPER COPY")
        canvas.drawRightString(width-32, 25, f"Page {document.page}")
    heading = ParagraphStyle("heading", parent=bold, fontSize=20, leading=24, textColor=green)
    score_style = ParagraphStyle("score", parent=bold, fontSize=27, leading=32, textColor=green)
    content = [p(title, heading), Spacer(1, 12)]
    def shown(value):
        return value if value is not None else "—"
    def overall(result):
        score = result.get("score", result.get("percentage"))
        return f"{score} / 100" if score is not None else "—"
    def raw(result):
        return f"{result['marks']} / {result['total']}" if result.get("marks") is not None and result.get("total") is not None else "—"
    def subject_detail(c):
        value = f'{c.get("subject") or c["name"]}: {shown(c.get("marks"))} / {shown(c.get("total"))}'
        if c.get("score") is not None:
            value += f'  ·  {c["score"]}/100  ·  {c["grade"]}'
        return escape(value)
    if individual:
        row = rows[0]
        result = row["result"]
        name_style = ParagraphStyle("camper", parent=bold, fontSize=13, leading=17)
        content.append(p(row["name"], name_style))
        content.append(Spacer(1, 5))
        if result.get("camper_id"):
            content.extend([p(f"Camper ID: {result['camper_id']}  |  House: {result.get('house', 'Unassigned')}"),
                            p(f"Academic session: {year}  |  Class: {class_name}"),
                            Spacer(1, 9)])
        if result.get("percentage") is not None:
            summary = Table([[p("OVERALL SCORE", small), p("GRADE", small)],
                             [p(overall(result), score_style), p(shown(result.get("grade")), score_style)],
                             [p("Raw marks: " + raw(result), small), p({"subjects":"Weighted subject average","weighted":"Assessment weights","imported":"Reviewed imported final"}.get(result.get("grading_mode"),"Weighted by actual marks"), small)]],
                            colWidths=[doc.width * .61, doc.width * .39])
            summary.setStyle(TableStyle([("BACKGROUND", (0, 0), (-1, -1), colors.HexColor("#EAF1EC")),
                ("LINEBELOW", (0, -1), (-1, -1), 1, gold), ("LEFTPADDING", (0, 0), (-1, -1), 12),
                ("TOPPADDING", (0, 0), (-1, -1), 8), ("BOTTOMPADDING", (0, 0), (-1, -1), 8)]))
            content.extend([summary, Spacer(1, 15)])
        table = [[p("Assessment", header), p("Type", header), p("Marks", header), p("Possible", header)]]
        for comp in result.get("components", []):
            table.append([p(comp["name"]), p(comp["kind"]), p(shown(comp["marks"])), p(shown(comp["total"]))])
        table.append([p("Total", bold), p(""), p(shown(result.get("marks")), bold), p(shown(result.get("total")), bold)])
        widths = [doc.width*.52, doc.width*.18, doc.width*.15, doc.width*.15]
    else:
        table = [[p("Position", header), p("Camper", header), p("Assessment results", header), p("Score /100", header),
                  p("Grade", header), p("Remark / status", header)]]
        pending_started = False
        for row in rows:
            result = row["result"]
            components = result.get("components", [])
            if result.get("percentage") is None and not pending_started:
                table.append([p(""), p("Pending / incomplete", bold), p(""), p(""), p(""), p("")])
                pending_started = True
            detail = "<br/>".join(subject_detail(c) for c in components) or "—"
            if result.get("subjects"):
                detail += "<br/>" + "<br/>".join(subject_detail(c) for c in result["subjects"])
            if result.get("marks") is not None:
                detail += "<br/>" + escape("Total: " + raw(result))
            status = "Released" if row["released"] else ("Graded" if result.get("marks") is not None else "Pending")
            table.append([p(shown(result.get("position", row.get("class_position")))), p(row["name"]), Paragraph(detail, small),
                          p(overall(result), bold), p(shown(result.get("grade")), bold),
                          p((result.get("remarks") or "") + " / " + status)])
        widths = [doc.width*.07, doc.width*.20, doc.width*.42, doc.width*.11, doc.width*.07, doc.width*.13]
    report = Table(table, colWidths=widths, repeatRows=1, splitInRow=1, hAlign="LEFT")
    report.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, 0), green), ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("ROWBACKGROUNDS", (0, 1), (-1, -1), [colors.HexColor("#F7F8F5"), colors.white]),
        ("LINEBELOW", (0, 0), (-1, 0), 1, gold),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 4 if individual and len(table)>9 else 8), ("TOPPADDING", (0, 0), (-1, -1), 4 if individual and len(table)>9 else 8),
    ]))
    content.append(report)
    if individual and result.get("percentage") is not None:
        content.extend([Spacer(1, 13), p(f'Overall percentage: {result["percentage"]}%', bold)])
    if individual and result.get("camper_id"):
        content.extend([Spacer(1, 12), p("Academic remarks: " + (result.get("remarks") or "Pending"), bold),
                        p("Class position: " + str(shown(result.get("position"))), bold),
                        p("Reference: " + result.get("report_reference", "Draft"), small),
                        p("Issued: " + (result.get("released_at", "")[:10] or "Not issued"), small),
                        Spacer(1, 22)])
        signatures = Table([[p("____________________________"), p("____________________________")],
                            [p("Programmes Director", small), p("Camp Director", small)]], colWidths=[doc.width/2]*2)
        content.append(signatures)
    if private:
        content.extend([Spacer(1, 12), p("Pending marks are not zero. This staff copy does not publish results.", small)])
    doc.build(content, onFirstPage=page, onLaterPages=page)
    return Response({"pdf": base64.b64encode(output.getvalue()).decode("ascii")}, headers={"Cache-Control": "private, no-store"})


def _programme_signature(year, released):
    """Only a released DIC 2026 report may embed the privately configured artwork."""
    if str(year) != "2026" or not released:
        return None
    import os
    from binascii import Error
    from PIL import Image, UnidentifiedImageError
    encoded = os.environ.get("DIC2026_PROGRAMMES_SIGNATURE_B64", "")
    if not encoded or len(encoded) > 350_000:
        return None
    try:
        raw = base64.b64decode(encoded, validate=True)
        with Image.open(BytesIO(raw)) as artwork:
            if artwork.format != "PNG" or not (1 <= artwork.width <= 1600 and 1 <= artwork.height <= 1600):
                return None
            artwork.verify()
        return BytesIO(raw)
    except (Error, ValueError, OSError, UnidentifiedImageError, Image.DecompressionBombError):
        return None


def _academic_sheet(row, class_name, year, private, logo):
    """Present the exact existing snapshot; never recalculate or mutate a release."""
    from datetime import datetime
    from reportlab.lib import colors
    from reportlab.lib.enums import TA_CENTER
    from reportlab.graphics.shapes import Drawing, Line
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.styles import ParagraphStyle
    from reportlab.platypus import Image as ReportImage, KeepTogether, Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle
    from .premium_badge_concepts import register_fonts
    from .exam_subjects import DEFAULT_SCALE, subject_key

    register_fonts()
    result = row["result"]
    green, gold, ink, muted, pale = map(colors.HexColor, ("#103E30", "#B79B58", "#172420", "#53665C", "#F0F4EF"))
    output = BytesIO()
    doc = SimpleDocTemplate(output, pagesize=A4, leftMargin=40, rightMargin=40,
                            topMargin=118, bottomMargin=47, title="Dawana | Academic Performance Report")
    body = ParagraphStyle("academic", fontName="PremiumSans", fontSize=9, leading=12, textColor=ink)
    small = ParagraphStyle("small", parent=body, fontSize=8, leading=10, textColor=muted)
    bold = ParagraphStyle("bold", parent=body, fontName="PremiumBold")
    section = ParagraphStyle("section", parent=bold, fontSize=11, leading=14, textColor=green, keepWithNext=True)
    heading = ParagraphStyle("title", parent=bold, fontName="PremiumSerif", fontSize=23, leading=29, textColor=green)
    score_style = ParagraphStyle("score", parent=bold, fontSize=23, leading=27, textColor=green)
    table_header = ParagraphStyle("header", parent=small, fontName="PremiumBold", textColor=colors.white)
    centre = ParagraphStyle("centre", parent=body, alignment=TA_CENTER)
    label = ParagraphStyle("label", parent=small, fontName="PremiumBold")
    def p(value, style=body):
        return Paragraph(escape(str(value if value is not None and value != "" else "—")), style)
    def table(rows, fractions, header=False, compact=False):
        t = Table(rows, colWidths=[doc.width*x for x in fractions], repeatRows=1 if header else 0,
                  splitInRow=1, hAlign="LEFT")
        styles = [("VALIGN", (0,0), (-1,-1), "TOP"), ("LEFTPADDING", (0,0), (-1,-1), 8),
                  ("RIGHTPADDING", (0,0), (-1,-1), 8), ("TOPPADDING", (0,0), (-1,-1), 4 if compact else 6),
                  ("BOTTOMPADDING", (0,0), (-1,-1), 4 if compact else 6)]
        if header:
            styles += [("BACKGROUND", (0,0), (-1,0), green), ("LINEBELOW", (0,0), (-1,0), 1, gold),
                       ("ROWBACKGROUNDS", (0,1), (-1,-1), [pale, colors.white]),
                       ("LINEBELOW", (0,-1), (-1,-1), .6, gold)]
        t.setStyle(TableStyle(styles))
        return t
    theme = result.get("theme") or ("The Outliers: Thriving in the Drift, Leading as the Best Nation" if str(year) == "2026" else "")
    released = row.get("released") is True and bool(result.get("report_reference")) and bool(result.get("released_at"))
    state = ("RELEASED • CONFIDENTIAL STAFF COPY" if private else "RELEASED • PRIVATE CAMPER COPY") if released else "DRAFT • NOT FOR PUBLICATION"
    def page(canvas, document):
        w, h = A4
        canvas.setFillColor(green)
        canvas.rect(0, h-10, w, 10, stroke=0, fill=1)
        canvas.drawImage(image_data(logo), 40, h-79, 64, 57, preserveAspectRatio=True, mask="auto")
        canvas.setFont("PremiumBold", 15)
        canvas.drawString(116, h-40, "DAWANA ISLAMIC FOUNDATION")
        canvas.setFont("PremiumSans", 10)
        canvas.drawString(116, h-57, f"DAARUL ISLAM CAMP  /  {year}")
        if theme:
            theme_line = p(theme, small)
            _, ht = theme_line.wrap(w-156, 24)
            theme_line.drawOn(canvas, 116, h-64-ht)
        canvas.setStrokeColor(gold)
        canvas.setLineWidth(1)
        canvas.line(40, h-95, w-40, h-95)
        canvas.line(40, 34, w-40, 34)
        canvas.setFillColor(muted)
        canvas.setFont("PremiumSans", 8)
        canvas.drawString(40, 20, state)
        canvas.drawRightString(w-40, 20, f"Page {document.page}")

    content = [p("Academic Performance Report", heading), p("Official academic report sheet" if released else "Academic report sheet · staff preview", label), Spacer(1, 10)]
    issued = result.get("released_at")
    try:
        date_label = datetime.fromisoformat(issued).astimezone(ZoneInfo("Africa/Lagos")).strftime("%d %B %Y") if issued else "Not issued"
    except (TypeError, ValueError):
        date_label = issued[:10] if isinstance(issued, str) else "Not issued"
    # Date row is part of the same identity panel.
    identity = table([[p("CAMPER", label), p("CAMPER ID", label)],
                      [p(row["name"], bold), p(result.get("camper_id"))],
                      [p("CLASS", label), p("HOUSE", label)],
                      [p(class_name, bold), p(result.get("house", "Unassigned"))],
                      [p("ACADEMIC SESSION", label), p("ISSUANCE DATE", label)],
                      [p(year), p(date_label)]], (.55,.45), compact=True)
    identity.setStyle(TableStyle([("BOX",(0,0),(-1,-1),.6,gold),("LINEBELOW",(0,1),(-1,1),.35,colors.HexColor("#DDE5DD")),
                                  ("LINEBELOW",(0,3),(-1,3),.35,colors.HexColor("#DDE5DD"))]))
    score = result.get("score", result.get("percentage"))
    summary=table([[p("OVERALL SCORE", label), p("OVERALL GRADE", label), p("CLASS POSITION", label)],
                   [p(f"{score} / 100" if score is not None else "Pending", score_style),
                    p(result.get("grade"), score_style), p(result.get("position"), score_style)]], (.46,.27,.27))
    summary.setStyle(TableStyle([("BACKGROUND",(0,0),(-1,-1),pale),("LINEBELOW",(0,-1),(-1,-1),1,gold)]))
    content += [identity, Spacer(1, 10), summary, Spacer(1, 12)]
    # Subject grades appear once in the component table for straightforward
    # one-component subjects; grouped/weighted subjects get a separate summary.
    components = result.get("components", [])
    subjects = result.get("subjects", [])
    by_subject = {}
    for component in components:
        by_subject.setdefault(subject_key(component.get("subject") or component["name"]), []).append(component)
    grouped = [s for s in subjects if len(by_subject.get(subject_key(s["name"]), [])) != 1]
    for s in subjects:
        parts = by_subject.get(subject_key(s["name"]), [])
        if len(parts) == 1 and (s.get("score"), s.get("grade")) != (parts[0].get("percentage"), parts[0].get("grade")):
            grouped.append(s)
    if grouped:
        content += [p("Subject results", section), Spacer(1, 3)]
        subject_rows = [[p(c, table_header) for c in ("Subject", "Marks obtained", "Maximum", "Score / 100", "Grade")]]
        for s in grouped:
            subject_rows.append([p(s["name"], bold), p(s.get("marks"), centre), p(s.get("total"), centre),
                                 p(s.get("score"), centre), p(s.get("grade"), centre)])
        content += [table(subject_rows, (.40,.16,.15,.17,.12), header=True, compact=True), Spacer(1, 8)]
    content += [p("Assessment and subject performance", section), Spacer(1, 3)]
    weighted = result.get("grading_mode") == "weighted" or any(c.get("contribution") is not None for c in components)
    cols = ["Subject / assessment", "Type", "Marks", "Max", "Score / 100", "Grade"]
    if weighted:
        cols += ["Weight %", "Weighted pts"]
    rows = [[p(c, table_header) for c in cols]]
    for c in components:
        name = c.get("subject") or c["name"]
        if subject_key(name) != subject_key(c["name"]) and not c["name"].casefold().startswith(name.casefold()):
            name += " / " + c["name"]
        else:
            name = c["name"]
        cells = [p(name, bold), p(c["kind"]), p(c.get("marks"), centre), p(c.get("total"), centre),
                 p(c.get("percentage"), centre), p(c.get("grade"), centre)]
        if weighted:
            cells += [p(c.get("weight"), centre), p(c.get("contribution"), centre)]
        rows.append(cells)
    fractions = (.28,.10,.10,.09,.12,.08,.10,.13) if weighted else (.37,.14,.12,.11,.16,.10)
    content += [table(rows, fractions, header=True, compact=True), Spacer(1, 8)]
    mode = {"weighted":"Weighted assessment total", "subjects":"Weighted subject average",
            "imported":"Reviewed imported final result"}.get(result.get("grading_mode"),"Total raw marks converted to 100")
    content += [p(mode + (f" | Raw marks: {result['marks']} / {result['total']}" if result.get("marks") is not None and result.get("total") is not None else ""), small),
                Spacer(1, 9), p("Academic remarks", section), p(result.get("remarks") or ("Pending" if score is None else "—"))]
    scale = result.get("grade_scale") or DEFAULT_SCALE
    bands = []
    for i, letter in enumerate("ABCDEF"):
        band = f"Below {scale['E']}" if letter == "F" else f"{scale[letter]}–100" if letter == "A" else f"{scale[letter]}–< {scale['ABCDEF'[i-1]]}"
        bands.append(p(f"{letter}  {band}", small))
    content += [Spacer(1, 9), p("Grading scale", section), table([bands], (1/6,)*6, compact=True)]
    reference = result.get("report_reference") or "Not issued"
    # Names identify the actual DIC 2026 officeholders. Do not simulate or
    # typeset the Camp Director's name as an autograph. Drafts stay unsigned.
    signature_art = _programme_signature(year, released)
    signature_rows = []
    if signature_art is not None:
        image = ReportImage(signature_art, width=82, height=50, kind="proportional", mask="auto", hAlign="CENTER")
        signature_rows.append([image, Spacer(1, 50)])
    signature_name = ParagraphStyle("signature_name", parent=bold, alignment=TA_CENTER)
    signature_role = ParagraphStyle("signature_role", parent=small, alignment=TA_CENTER)
    rule_row = len(signature_rows)
    def signature_rule():
        rule = Drawing(155, 3)
        rule.add(Line(0, 1.5, 155, 1.5, strokeColor=muted, strokeWidth=.65))
        return rule
    signature_rows.append([signature_rule(), signature_rule()])
    if str(year) == "2026":
        signature_rows.append([p("Akanbi Abdulbasit", signature_name), p("Abdullah Salman", signature_name)])
    signature_rows.append([p("Programmes Director", signature_role), p("Camp Director", signature_role)])
    signature = table(signature_rows, (.5,.5), compact=True)
    signature.setStyle(TableStyle([("ALIGN", (0, rule_row), (-1, rule_row), "CENTER"),
                                   ("TOPPADDING", (0, rule_row), (-1, rule_row), 1),
                                   ("BOTTOMPADDING", (0, rule_row), (-1, rule_row), 3)]))
    if signature_art is not None:
        signature.setStyle(TableStyle([("ALIGN", (0, 0), (0, 0), "CENTER"),
                                       ("BOTTOMPADDING", (0, 0), (-1, 0), 0)]))
    content += [KeepTogether([Spacer(1, 11), p("Report reference: " + reference, label), Spacer(1, 9), signature])]
    if private and not released:
        content += [Spacer(1, 5), p("Pending marks are not zero. This draft does not publish results.", small)]
    doc.build(content, onFirstPage=page, onLaterPages=page)
    return Response({"pdf": base64.b64encode(output.getvalue()).decode("ascii")},
                    headers={"Cache-Control": "private, no-store"})


def _compact_class_register(rows, class_name, year):
    """Printable class matrix: one subject score, one overall, no extra PII."""
    require_pdf_dependencies()
    from reportlab.lib import colors
    from reportlab.lib.enums import TA_CENTER, TA_LEFT
    from reportlab.lib.pagesizes import A4, landscape
    from reportlab.lib.styles import ParagraphStyle
    from reportlab.platypus import PageBreak, Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle
    from .exam_subjects import subject_key
    from .premium_badge_concepts import register_fonts

    logo = official_logo_data()
    if not logo:
        raise PDFUnavailable()
    register_fonts()
    green, gold, ink, pale, muted = map(colors.HexColor, ("#103E30", "#B79B58", "#172420", "#F7F8F5", "#53665C"))
    pagesize = landscape(A4)
    output = BytesIO()
    doc = SimpleDocTemplate(output, pagesize=pagesize, topMargin=74, bottomMargin=34,
                            leftMargin=30, rightMargin=30, title="Dawana | Academic results")
    body = ParagraphStyle("register", fontName="PremiumSans", fontSize=9, leading=11, textColor=ink)
    head = ParagraphStyle("register-head", parent=body, fontName="PremiumBold", fontSize=8,
                          leading=10, textColor=colors.white, alignment=TA_CENTER)
    name_head = ParagraphStyle("register-name", parent=head, alignment=TA_LEFT)
    number = ParagraphStyle("register-score", parent=body, alignment=TA_CENTER)
    total = ParagraphStyle("register-total", parent=number, fontName="PremiumBold", textColor=green)
    title = ParagraphStyle("register-title", parent=body, fontName="PremiumSerif", fontSize=19,
                           leading=23, textColor=green)
    caption = ParagraphStyle("register-caption", parent=body, fontSize=8, textColor=muted)
    def p(value, style=body):
        return Paragraph(escape(str(value if value is not None and value != "" else "—")), style)
    def draw_page(canvas, document):
        width, height = pagesize
        canvas.setFillColor(green)
        canvas.rect(0, height-7, width, 7, stroke=0, fill=1)
        canvas.drawImage(image_data(logo), 30, height-62, 54, 45, preserveAspectRatio=True, mask="auto")
        canvas.setFont("PremiumBold", 13)
        canvas.drawString(95, height-29, "DAWANA ISLAMIC FOUNDATION")
        canvas.setFont("PremiumSans", 9)
        canvas.drawString(95, height-44, f"DAARUL ISLAM CAMP  /  {year}  /  {class_name}")
        canvas.setStrokeColor(gold)
        canvas.line(30, height-64, width-30, height-64)
        canvas.setFillColor(muted)
        canvas.setFont("PremiumSans", 8)
        canvas.drawString(30, 18, "CONFIDENTIAL STAFF COPY  •  — = pending or not available")
        canvas.drawRightString(width-30, 18, f"Page {document.page}")

    # Use the already calculated canonical subject score, never regenerate
    # grades from component totals. Older records without subject summaries
    # retain their raw marks/max in separately identified assessment columns.
    columns, values = {}, []
    for row in rows:
        result = row["result"]
        scores = {}
        subjects = result.get("subjects") or []
        for subject in subjects:
            key = ("subject", subject_key(subject["name"]))
            columns.setdefault(key, subject["name"] + " /100")
            scores[key] = subject.get("score")
        if not subjects:
            for component in result.get("components", []):
                key = ("legacy", component["name"], component["kind"])
                columns.setdefault(key, component["name"] + " (marks)")
                if component.get("marks") is not None and component.get("total") is not None:
                    scores[key] = f'{component["marks"]}/{component["total"]}'
        values.append((row, scores))

    # Keep each column readable even for unusually wide future gradebooks.
    # Normal DIC gradebooks fit in one matrix; only overflow wraps into
    # additional separately labelled subject panels with the identity repeated.
    keys = list(columns)
    panels = [keys[i:i+8] for i in range(0, len(keys), 8)] or [[]]
    content = []
    for panel_index, panel in enumerate(panels):
        if panel_index:
            content.append(PageBreak())
        content.append(p(class_name + (f"  ·  {panel_index+1}/{len(panels)}" if len(panels)>1 else ""), title))
        content.append(p(f"Academic results  ·  {len(rows)} exam participants", caption))
        content.append(Spacer(1, 6))
        table = [[p("Pos.", head), p("Camper name", name_head),
                  *[p(columns[key], head) for key in panel], p("Overall /100", head), p("Grade", head)]]
        for row, scores in values:
            result = row["result"]
            score = result.get("score", result.get("percentage"))
            position = result.get("position", row.get("class_position")) if score is not None else None
            table.append([p(position, number), p(row["name"]),
                          *[p(scores.get(key), number) for key in panel],
                          p(score if score is not None else "Pending", total), p(result.get("grade") if score is not None else None, total)])
        if not rows:
            table.append([p(""), p("No exam participants"), *[p("") for _ in panel], p(""), p("")])
        score_width = doc.width * .53 / max(len(panel), 1)
        # Empty legacy classes have no subject columns and extra name space.
        widths = [doc.width*.055, doc.width*(.27 if panel else .80),
                  *[score_width for _ in panel], doc.width*.095, doc.width*.05]
        register = Table(table, colWidths=widths, repeatRows=1, hAlign="LEFT", splitInRow=1)
        register.setStyle(TableStyle([
            ("BACKGROUND", (0,0), (-1,0), green), ("VALIGN", (0,0), (-1,-1), "MIDDLE"),
            ("ROWBACKGROUNDS", (0,1), (-1,-1), [pale, colors.white]),
            ("LINEBELOW", (0,0), (-1,0), 1, gold),
            ("LEFTPADDING", (0,0), (-1,-1), 4), ("RIGHTPADDING", (0,0), (-1,-1), 4),
            ("TOPPADDING", (0,0), (-1,-1), 3.5), ("BOTTOMPADDING", (0,0), (-1,-1), 3.5),
        ]))
        content.append(register)
    doc.build(content, onFirstPage=draw_page, onLaterPages=draw_page)
    return output.getvalue()


def all_class_report(sections, year):
    """Merge the existing full class registers into one printable PDF."""
    from pypdf import PdfReader, PdfWriter
    writer = PdfWriter()
    for class_name, rows in sections:
        writer.append(PdfReader(BytesIO(_compact_class_register(rows, class_name, year))),
                      outline_item=class_name)
    output = BytesIO()
    writer.write(output)
    return Response({"pdf": base64.b64encode(output.getvalue()).decode("ascii")},
                    headers={"Cache-Control": "private, no-store"})


def report_bundle(rows, class_name, year):
    from pypdf import PdfReader, PdfWriter
    writer = PdfWriter()
    for row in rows:
        response = combined_report([row], class_name, year, private=True, individual=True)
        writer.append(PdfReader(BytesIO(base64.b64decode(response.data["pdf"]))))
    output = BytesIO()
    writer.write(output)
    return Response({"pdf": base64.b64encode(output.getvalue()).decode("ascii")},
                    headers={"Cache-Control": "private, no-store"})


def class_workbook(rows, class_name, year):
    from openpyxl import Workbook
    from openpyxl.styles import Font
    from .exam_subjects import subject_key
    subjects = {}
    for row in rows:
        for item in row["result"].get("subjects", []):
            subjects.setdefault(subject_key(item["name"]), item["name"])
    components = {}
    for row in rows:
        for c in row["result"].get("components", []):
            key = (c["name"], c.get("subject", ""), c["kind"])
            components.setdefault(key, f'{c.get("subject") or c["name"]} · {c["kind"]}')
    book = Workbook()
    sheet = book.active
    sheet.title = "Academic results"
    headings = ["Camper ID", "Camper name", "House", *[label for name in subjects.values()
                  for label in (name + " /100", name + " grade")], *[label for name in components.values()
                  for label in (name + " marks", name + " max")], "Overall /100", "Overall grade", "Position", "Remarks", "Status"]
    sheet.append(headings)
    pending = None
    for row in rows:
        result = row["result"]
        by_subject = {subject_key(item["name"]): item for item in result.get("subjects", [])}
        values = []
        for key in subjects:
            item = by_subject.get(key, {})
            values.extend([float(item["score"]) if item.get("score") is not None else None, item.get("grade")])
        by_component = {(c["name"], c.get("subject", ""), c["kind"]): c for c in result.get("components", [])}
        for key in components:
            c = by_component.get(key, {})
            values.extend([float(c[field]) if c.get(field) is not None else None for field in ("marks","total")])
        score = result.get("score", result.get("percentage"))
        target = sheet
        if score is None:
            if pending is None:
                pending = book.create_sheet("Pending")
                pending.append(headings)
            target = pending
        target.append([result.get("camper_id", row["participant"]), row["name"], result.get("house"), *values,
                      float(score) if score is not None else None, result.get("grade"), result.get("position", row.get("class_position")), result.get("remarks"),
                      "Released" if row["released"] else "Ready" if row.get("ready") else "Incomplete"])
    # Explicit strings prevent spreadsheet formula injection from names, remarks or headings.
    for tab in book.worksheets:
        for cells in tab.iter_rows():
            for cell in cells:
                if isinstance(cell.value, str):
                    cell.data_type = "s"
                if cell.row == 1:
                    cell.font = Font(bold=True)
        tab.freeze_panes = "D2"
        tab.auto_filter.ref = tab.dimensions
    output = BytesIO()
    book.save(output)
    return Response({"xlsx": base64.b64encode(output.getvalue()).decode("ascii"), "filename": "dic-academic-results.xlsx"},
                    headers={"Cache-Control": "private, no-store"})
