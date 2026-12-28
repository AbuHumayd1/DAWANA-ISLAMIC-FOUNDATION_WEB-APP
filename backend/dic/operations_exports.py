import io
from pathlib import Path

from django.utils import timezone

from .models import HouseAllocation, PaymentAttempt, RegistrationOrder
from .pricing import (
    PricingConfigurationError,
    current_order_prices,
    revision_matches_current,
)

def spreadsheet_safe(value):
    text = "" if value is None else str(value)
    if text.lstrip().startswith(("=", "+", "-", "@")) or text.startswith(
        ("\t", "\r", "\n")
    ):
        return "'" + text
    return text


def registration_export_rows(queryset, include_contacts=False):
    from .tutor_registration import authorization_state
    headers = [
        "Booking reference",
        "Camp",
        "Registered on (Lagos)",
        "Booking status",
        "Payment status",
        "Payment verification",
        "Amount (NGN)",
        "Participants",
        "Categories",
        "Houses",
        "Fee review",
        "Registration type",
        "Tutor approval",
    ]
    if include_contacts:
        headers.extend(("Participant names", "Participant emails", "Participant phones"))

    rows = []
    if hasattr(queryset, "select_related"):
        queryset = queryset.select_related(
            "edition",
            "primary_registrant",
            "current_price_revision",
        ).prefetch_related(
            "items__participant",
            "items__category__edition",
            "items__participant__house_allocations__house",
            "items__participant__house_allocations__edition",
            "payment_attempts",
            "current_price_revision__items",
        )
    for order in queryset:
        participants = list(order.items.all())
        verified = (
            order.status == RegistrationOrder.Status.CONFIRMED
            and order.payment_status == RegistrationOrder.PaymentStatus.PAID
            and any(
                attempt.status == PaymentAttempt.Status.SUCCESSFUL
                for attempt in order.payment_attempts.all()
            )
        )
        houses = sorted(
            {
                allocation.house.name
                for item in participants
                for allocation in item.participant.house_allocations.all()
                if allocation.edition_id == order.edition_id
                and allocation.status == HouseAllocation.Status.ALLOCATED
            }
        )
        try:
            revision = order.current_price_revision
            repricing_required = order.payment_status != RegistrationOrder.PaymentStatus.PAID and not revision_matches_current(
                revision, current_order_prices(order, items=participants),
                edition=order.edition, lines=revision.items.all() if revision else None,
            )
        except PricingConfigurationError:
            repricing_required = order.payment_status != RegistrationOrder.PaymentStatus.PAID
        if order.registration_basis == 'tutor':
            repricing_required = False
            houses = []
        row = [
            str(order.public_id),
            order.edition.name,
            timezone.localtime(order.created_at).strftime('%d %b %Y %H:%M'),
            order.get_status_display(),
            order.get_payment_status_display(),
            "not required (complimentary tutor)" if order.registration_basis == 'tutor' else "verified" if verified else "not verified",
            (order.current_price_revision.total_amount_ngn if order.current_price_revision_id else sum(item.fee_snapshot_ngn for item in participants)),
            len(participants),
            ", ".join(sorted({item.category_name_snapshot for item in participants})),
            ", ".join(houses),
            "Required" if repricing_required else "Current",
            order.registration_basis,
            authorization_state(order) or '',
        ]
        if include_contacts:
            row.extend(
                (
                    ", ".join(item.participant.full_name for item in participants),
                    ", ".join(item.participant.email for item in participants),
                    ", ".join(item.participant.phone for item in participants),
                )
            )
        rows.append(row)
    return headers, rows


def create_word_report(title, edition_name, filters, headers, rows):
    try:
        from docx import Document
        from docx.enum.table import WD_TABLE_ALIGNMENT, WD_CELL_VERTICAL_ALIGNMENT
        from docx.enum.text import WD_ALIGN_PARAGRAPH
        from docx.enum.section import WD_ORIENT
        from docx.oxml import OxmlElement
        from docx.oxml.ns import qn
        from docx.shared import Inches, Pt, RGBColor
    except ImportError as exc:
        raise RuntimeError("python-docx is required for Word exports.") from exc

    document = Document()
    section = document.sections[0]
    # Prefer portrait, even for wide extracts: those become labelled records.
    section.top_margin = Inches(0.65)
    section.bottom_margin = Inches(0.65)
    section.left_margin = Inches(0.7)
    section.right_margin = Inches(0.7)
    normal = document.styles["Normal"]
    normal.font.name = "Aptos"
    normal.font.size = Pt(9)
    normal.font.color.rgb = RGBColor(45, 55, 52)
    section.header.paragraphs[0].text = "DAWANA ISLAMIC FOUNDATION | DIC Operations"
    logo_path = Path(__file__).resolve().parent / "assets" / "dawana-logo.png"
    if logo_path.is_file():
        section.header.paragraphs[0].add_run().add_picture(str(logo_path), width=Inches(0.4))
    heading = document.add_paragraph()
    heading.alignment = WD_ALIGN_PARAGRAPH.CENTER
    run = heading.add_run("DAWANA ISLAMIC FOUNDATION")
    run.bold = True
    run.font.name = "Aptos Display"
    run.font.size = Pt(15)
    run.font.color.rgb = RGBColor(15, 77, 56)
    subtitle = document.add_paragraph()
    subtitle.alignment = WD_ALIGN_PARAGRAPH.CENTER
    run = subtitle.add_run(title)
    run.bold = True
    run.font.size = Pt(13)
    run.font.color.rgb = RGBColor(0, 53, 36)
    document.add_paragraph(f"Edition: {edition_name or 'All editions'}")
    document.add_paragraph(
        f"Generated: {timezone.localtime().strftime('%d %B %Y, %H:%M %Z')}"
    )
    document.add_paragraph(f"Filters: {filters or 'None'}")
    document.add_paragraph(f"Records: {len(rows)}")
    # Wide exports like registrations carry 13–16 fields: a landscape table
    # makes the text unreadable. Display each authorized record as a compact,
    # labelled two-column panel instead, retaining every original field.
    wide = len(headers) > 7
    if wide:
        document.add_heading("Records", level=2)
        document.add_paragraph(
            "Each record is presented with its original fields and values. "
            "The information below is an operational extract, not a narrative camp assessment."
        )
        for number, row in enumerate(rows, start=1):
            heading = document.add_paragraph(style="Heading 3")
            heading.add_run(f"Record {number}")
            if row and row[0]:
                reference = str(row[0])
                if len(reference) <= 60:
                    heading.add_run(" · " + reference)
            record_table = document.add_table(rows=0, cols=2)
            record_table.style = "Light Shading Accent 1"
            record_table.autofit = False
            record_table.columns[0].width = Inches(2.3)
            record_table.columns[1].width = Inches(4.6)
            for label, value in zip(headers, row):
                if value is None or str(value).strip() == "":
                    continue
                cells = record_table.add_row().cells
                cells[0].text = str(label)
                cells[1].text = str(value)
                for run in cells[0].paragraphs[0].runs:
                    run.bold = True
                    run.font.color.rgb = RGBColor(15, 77, 56)
                for cell in cells:
                    cell.vertical_alignment = WD_CELL_VERTICAL_ALIGNMENT.CENTER
            document.add_paragraph()
    else:
        table = document.add_table(rows=1, cols=len(headers))
        table.alignment = WD_TABLE_ALIGNMENT.CENTER
        table.style = "Light Shading Accent 1"
        header_cells = table.rows[0].cells
        for index, label in enumerate(headers):
            header_cells[index].text = str(label)
            header_cells[index].vertical_alignment = WD_CELL_VERTICAL_ALIGNMENT.CENTER
            for run in header_cells[index].paragraphs[0].runs:
                run.bold = True
                run.font.color.rgb = RGBColor(255, 255, 255)
            shading = OxmlElement("w:shd")
            shading.set(qn("w:fill"), "0F4D38")
            header_cells[index]._tc.get_or_add_tcPr().append(shading)
        repeat_header = OxmlElement("w:tblHeader")
        repeat_header.set(qn("w:val"), "true")
        table.rows[0]._tr.get_or_add_trPr().append(repeat_header)
        for row in rows:
            cells = table.add_row().cells
            for index, value in enumerate(row):
                cells[index].text = str(value)
                cells[index].vertical_alignment = WD_CELL_VERTICAL_ALIGNMENT.CENTER
    footer = section.footer.paragraphs[0]
    footer.alignment = WD_ALIGN_PARAGRAPH.CENTER
    footer.add_run("Dawana Islamic Foundation — Confidential operational report")
    page_field = OxmlElement("w:fldSimple")
    page_field.set(qn("w:instr"), "PAGE")
    footer._p.append(page_field)
    buffer = io.BytesIO()
    document.save(buffer)
    return buffer.getvalue()
