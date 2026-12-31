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
    heading = ParagraphStyle("heading", parent=bold, fontSize=18, leading=22, textColor=green)
    content = [p(title, heading), Spacer(1, 12)]
    if individual:
        row = rows[0]
        result = row["result"]
        content.append(p(row["name"], bold))
        content.append(Spacer(1, 10))
        table = [[p("Assessment", header), p("Type", header), p("Marks", header), p("Possible", header)]]
        for comp in result.get("components", []):
            table.append([p(comp["name"]), p(comp["kind"]), p(comp["marks"] if comp["marks"] is not None else "—"),
                          p(comp["total"] if comp["total"] is not None else "—")])
        table.append([p("Total", bold), p(""), p(result["marks"] if result.get("marks") is not None else "—", bold),
                      p(result["total"] if result.get("total") is not None else "—", bold)])
        widths = [doc.width*.52, doc.width*.18, doc.width*.15, doc.width*.15]
    else:
        # Keep the class report printable even with many components; one
        # readable assessment breakdown cell avoids microscopic columns.
        table = [[p("Camper", header), p("Assessment breakdown", header), p("Total", header), p("Status", header)]]
        for row in rows:
            result = row["result"]
            components = result.get("components", [])
            detail = "<br/>".join(escape(str(c["name"])) + ": " + escape(str(c["marks"] if c["marks"] is not None else "—"))
                                 + " / " + escape(str(c["total"] if c["total"] is not None else "—")) for c in components) or "—"
            total = f'{result["marks"]} / {result["total"]}' if result.get("marks") is not None and result.get("total") is not None else "—"
            status = "Released" if row["released"] else ("Graded" if result.get("marks") is not None else "Pending")
            table.append([p(row["name"]), Paragraph(detail, small), p(total, bold), p(status)])
        widths = [doc.width*.26, doc.width*.49, doc.width*.14, doc.width*.11]
    report = Table(table, colWidths=widths, repeatRows=1, hAlign="LEFT")
    report.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, 0), green), ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("ROWBACKGROUNDS", (0, 1), (-1, -1), [colors.HexColor("#F7F8F5"), colors.white]),
        ("LINEBELOW", (0, 0), (-1, 0), 1, gold),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 8), ("TOPPADDING", (0, 0), (-1, -1), 8),
    ]))
    content.append(report)
    if individual and result.get("percentage") is not None:
        content.extend([Spacer(1, 13), p(f'Overall percentage: {result["percentage"]}%', bold)])
    if private:
        content.extend([Spacer(1, 12), p("Pending marks are not zero. This staff copy does not publish results.", small)])
    doc.build(content, onFirstPage=page, onLaterPages=page)
    return Response({"pdf": base64.b64encode(output.getvalue()).decode("ascii")}, headers={"Cache-Control": "private, no-store"})
