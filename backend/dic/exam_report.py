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


def report_response(binding, name, row):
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
    label(48, 207, "Released result", 13, green, True)
    label(48, 182, "This report shows the result released by the examination team. "
          "For corrections, please contact the camp secretariat with your camper ID and this report.", 11, ink)
    box(48, 98, 499, 1, gold)
    issued = timezone.localtime(timezone.now(), ZoneInfo("Africa/Lagos"))
    label(48, 81, f'Exam #{binding["exam"]}    /    Generated {issued:%d %B %Y, %H:%M} WAT', 10)
    label(421, 81, "PRIVATE COPY", 10, green, True, 125)
    page.save()
    return Response({"pdf": base64.b64encode(output.getvalue()).decode("ascii")},
                    headers={"Cache-Control": "private, no-store"})
