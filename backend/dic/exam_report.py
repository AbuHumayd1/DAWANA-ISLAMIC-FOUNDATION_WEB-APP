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
    label(48, 672, "Examination report", 28, ink, True)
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
    label(48, 182, "Confidential staff copy. This does not publish the score." if private else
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
    content = [p(("Academic Performance Report" if rows[0]["result"].get("grading_mode") == "subjects" else "Academic report sheet") if individual and rows[0]["result"].get("report_version") == 2 else title, heading), Spacer(1, 12)]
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
        if result.get("report_version") == 2:
            content.extend([p("Subject results", name_style), Spacer(1, 5)])
            table = [[p("Subject", header), p("Earned", header), p("Possible", header), p("Score /100", header), p("Grade", header)]]
            for subject in result.get("subjects", []):
                table.append([p(subject["name"]), p(shown(subject["marks"])), p(shown(subject["total"])),
                              p(shown(subject["score"]), bold), p(shown(subject["grade"]), bold)])
            table.append([p("Overall", bold), p(shown(result.get("marks")), bold),
                          p(shown(result.get("total")), bold), p(shown(result.get("score")), bold),
                          p(shown(result.get("grade")), bold)])
            widths = [doc.width*.40, doc.width*.14, doc.width*.15, doc.width*.18, doc.width*.13]
        else:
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
    if individual and result.get("report_version") == 2:
        content.extend([Spacer(1, 12), p("Assessment components", bold), Spacer(1, 4)])
        detail = [[p(label, header) for label in ("Assessment / subject", "Type", "Marks", "%", "Grade", "Weighted /100")]]
        for c in result.get("components", []):
            label = c.get("subject") or c["name"]
            if c["name"] != label:
                label += " · " + c["name"]
            detail.append([p(label, small), p(c["kind"], small), p(f'{shown(c.get("marks"))} / {shown(c.get("total"))}', small),
                           p(shown(c.get("percentage")), small), p(shown(c.get("grade")), small), p(shown(c.get("contribution")), small)])
        detail_table = Table(detail, colWidths=[doc.width*x for x in (.37,.15,.15,.10,.09,.14)], repeatRows=1)
        detail_table.setStyle(TableStyle([("BACKGROUND",(0,0),(-1,0),green),("VALIGN",(0,0),(-1,-1),"TOP"),
            ("ROWBACKGROUNDS",(0,1),(-1,-1),[colors.HexColor("#F7F8F5"),colors.white])]))
        content.append(detail_table)
    if individual and result.get("percentage") is not None:
        if result.get("report_version") == 2:
            scale = result["grade_scale"]
            content.extend([Spacer(1, 14), p("Grade bands: " + "  ·  ".join(f"{letter} ≥ {scale[letter]}" for letter in ("A", "B", "C", "D", "E")) + f"  ·  F < {scale['E']}", small)])
        else:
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
