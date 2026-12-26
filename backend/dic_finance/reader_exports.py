"""Reader-friendly, permission-gated exports from the authoritative finance snapshot.

The calling view owns the date range, financial calculations, edition scope and
permissions.  Funding allocations are a memorandum schedule, never extra income
or spending.
"""
from datetime import datetime
from decimal import Decimal
from io import BytesIO
from pathlib import Path
from math import ceil
import re
from xml.sax.saxutils import escape
from zoneinfo import ZoneInfo

TITLES = {
    'registration': 'Registration revenue', 'income': 'Other income',
    'expenses': 'Expenses', 'summary': 'Comprehensive financial report',
}

GREEN = '103E30'
GOLD = 'B79B58'
IVORY = 'F7F8F5'
INK = '172420'
PALE_GREEN = 'E8F0E9'
MUTED = '526B60'
SUMMARY = 'Financial summary'
ALLOCATIONS = 'Linked income allocations'
# XML 1.0 illegal characters (also invalid in spreadsheet XML).
INVALID_TEXT = re.compile(r'[\x00-\x08\x0b\x0c\x0e-\x1f\ud800-\udfff\ufffe\uffff]')


def safe_text(value):
    """Render strings literally; callers escape XML or set spreadsheet cell type."""
    return INVALID_TEXT.sub('', '' if value is None else str(value))


def generated_label(generated_at=None):
    now = generated_at or datetime.now(ZoneInfo('Africa/Lagos'))
    return 'Generated: ' + now.astimezone(ZoneInfo('Africa/Lagos')).strftime('%d %b %Y, %H:%M WAT')


def _source(row):
    key = row.get('source_category') or row.get('category') or 'other'
    return {'donation': 'Donation', 'sponsorship': 'Sponsorship', 'other': 'Other income'}.get(key, key)


def sections(data, report):
    s = data['summary']
    total_income = s.get('total_income_kobo', s['registration_revenue_kobo'] + s['other_income_kobo'])
    opening = s.get('opening_balance_kobo', 0)
    closing = s.get('closing_balance_kobo', s.get('available_balance_kobo', s.get('net_position_kobo')))
    summary = [
        ('Opening balance', opening),
        ('Registration revenue (net)', s['registration_revenue_kobo']),
        ('Other income', s['other_income_kobo']),
        ('Total income', total_income),
        ('Total expenditure', s['expenditure_kobo']),
        ('Closing balance', closing),
        ('Approved unpaid expenses (excluded)', s.get('approved_unpaid_kobo', 0)),
    ]
    payments = [r for r in data['payments'] if r['gross_verified_kobo'] or r['adjustment_kobo']]
    active = [r for r in data['entries'] if not r.get('is_deleted') and not r.get('deleted_at')]
    income = [r for r in active if r['kind'] == 'income' and r['status'] == 'approved']
    expenses = [r for r in active if r['kind'] == 'expense' and r['status'] == 'paid']
    sources = data.get('income_sources', [])
    # Do not total allocations with the ledger. These are cumulative amounts
    # supplied by the snapshot, and may describe an income from a previous period.
    linked_ids = {str(e['funding_income_id']) for e in expenses if e.get('funding_income_id')}
    allocated = [r for r in sources if r.get('allocated_kobo', 0) or str(r.get('id')) in linked_ids]
    result = {
        'registration': (
            'Registration revenue', ['Date', 'Booking', 'Gross (NGN)', 'Adjustments (NGN)', 'Net (NGN)'],
            [[r['date'], r['order'], r['gross_verified_kobo'], r['adjustment_kobo'], r['verified_kobo']] for r in payments],
            [2, 3, 4]),
        'income': (
            'Other income', ['Date', 'Source', 'Description', 'Received from', 'Reference', 'Notes', 'Amount (NGN)'],
            [[r['date'], _source(r), r['title'], r.get('payee', ''), r.get('reference', ''),
              r.get('description', ''), r['amount_kobo']] for r in income],
            [6]),
        'expenses': (
            'Paid expenses', ['Date', 'Expenditure', 'Paid to', 'Funding source', 'Reference', 'Notes', 'Amount (NGN)'],
            [[r['date'], r['title'], r.get('payee', ''),
              r.get('funding_income_label') or r.get('funding_income_id') or 'General camp funds',
              r.get('reference', ''), r.get('description', ''), r['amount_kobo']] for r in expenses],
            [6]),
    }
    if report != 'summary':
        return [result[report]]
    allocation_section = (
        ALLOCATIONS, ['Income reference', 'Received date', 'Description', 'Received (NGN)', 'Allocated before (NGN)', 'Allocated in period (NGN)', 'Total allocated (NGN)', 'Remaining (NGN)'],
        [[r.get('reference') or r.get('id'), r.get('date', ''), r.get('title', ''),
          r['amount_kobo'], r.get('allocated_before_kobo', 0),
          r.get('allocated_in_period_kobo', r['allocated_kobo']), r['allocated_kobo'],
          r['remaining_kobo']] for r in allocated], [3, 4, 5, 6, 7])
    return [(SUMMARY, ['Measure', 'Amount (NGN)'], [list(r) for r in summary], [1])] + list(result.values()) + [allocation_section]


def prepared(data, report):
    for title, headers, rows, money_cols in sections(data, report):
        if len(rows) > 5000:
            from rest_framework.exceptions import ValidationError
            raise ValidationError('Narrow the report to 5,000 records per section.')
        if title != SUMMARY:
            totals = ['Total'] + [''] * (len(headers) - 1)
            for i in money_cols:
                totals[i] = sum(row[i] for row in rows)
            rows = rows + [totals]
        yield title, headers, rows, money_cols


def workbook(data, report, edition, period, *, generated_at=None):
    from openpyxl import Workbook
    from openpyxl.styles import Font, PatternFill, Alignment
    from openpyxl.utils import get_column_letter
    from openpyxl.worksheet.page import PageMargins

    wb = Workbook()
    wb.remove(wb.active)
    for title, headers, rows, money_cols in prepared(data, report):
        ws = wb.create_sheet(title)
        for line in ('DAWANA ISLAMIC FOUNDATION', edition.name, period,
                     generated_label(generated_at), title,
                     'Allocations show balances as of the report end date, or latest records; not additional transactions.'
                     if title == ALLOCATIONS else
                     'Verified receipts (current documented adjustments attributed to receipt date) and approved/paid manual entries only. Amounts in Nigerian naira (NGN).'):
            ws.append([safe_text(line)])
            ws.cell(ws.max_row, 1).data_type = 's'
            ws.merge_cells(start_row=ws.max_row, start_column=1, end_row=ws.max_row, end_column=len(headers))
        ws['A1'].font = Font(bold=True, size=14, color=GREEN)
        ws['A5'].font = Font(bold=True, size=13, color=GREEN)
        ws['A6'].font = Font(italic=True, size=10, color=MUTED)
        ws['A6'].alignment = Alignment(wrap_text=True, vertical='center')
        ws.row_dimensions[6].height = 30
        ws.append(headers)
        header_row = ws.max_row
        widths = [21 if i in money_cols else {'Date': 14, 'Received date': 14, 'Notes': 40,
                   'Measure': 46, 'Reference': 29, 'Income reference': 29}.get(header, 30)
                  for i, header in enumerate(headers)]
        for row in rows:
            ws.append([Decimal(value) / 100 if i in money_cols else safe_text(value)
                       for i, value in enumerate(row)])
            row_number = ws.max_row
            for i, cell in enumerate(ws[row_number]):
                if i in money_cols:
                    cell.number_format = '#,##0.00;[Red](#,##0.00)'
                    cell.alignment = Alignment(horizontal='right', vertical='top')
                else:
                    # Even formula-looking input and text beginning with =,+,-,@
                    # are exported as literal strings, never executable formulas.
                    cell.data_type = 's'
                    cell.alignment = Alignment(vertical='top', wrap_text=True)
                if row_number % 2 == 0:
                    cell.fill = PatternFill('solid', fgColor=IVORY)
            if title == SUMMARY and row[0] == 'Closing balance':
                for cell in ws[row_number]:
                    cell.font = Font(bold=True, color='FFFFFF')
                    cell.fill = PatternFill('solid', fgColor=GREEN)
            else:
                lines = max((sum(max(1, ceil(len(line) / max(8, widths[i] - 3)))
                                 for line in safe_text(value).splitlines() or [''])
                             for i, value in enumerate(row) if i not in money_cols), default=1)
                ws.row_dimensions[row_number].height = min(409, max(24, 14 * lines + 8))
        if title != SUMMARY:
            for cell in ws[ws.max_row]:
                cell.font = Font(bold=True, color=GREEN)
                cell.fill = PatternFill('solid', fgColor=PALE_GREEN)
        for cell in ws[header_row]:
            cell.font = Font(bold=True, color='FFFFFF')
            cell.fill = PatternFill('solid', fgColor=GREEN)
            cell.alignment = Alignment(vertical='center', wrap_text=True)
        ws.row_dimensions[header_row].height = 27
        for i, width in enumerate(widths):
            ws.column_dimensions[get_column_letter(i + 1)].width = width
        ws.freeze_panes = f'A{header_row + 1}'
        ws.print_title_rows = f'1:{header_row}'
        if title != SUMMARY and ws.max_row > header_row + 1:
            ws.auto_filter.ref = f'A{header_row}:{get_column_letter(len(headers))}{ws.max_row - 1}'
        ws.sheet_view.showGridLines = False
        ws.page_setup.orientation = 'landscape' if len(headers) > 5 else 'portrait'
        ws.page_setup.paperSize = ws.PAPERSIZE_A4
        ws.sheet_properties.pageSetUpPr.fitToPage = True
        ws.page_setup.fitToWidth = 1
        ws.page_setup.fitToHeight = 0
        ws.page_margins = PageMargins(left=.35, right=.35, top=.45, bottom=.45)
        ws.oddFooter.right.text = 'Page &P of &N'
    out = BytesIO()
    wb.save(out)
    return out.getvalue()


MANUAL_REFERENCE = re.compile(
    r'(?<![a-z0-9])manual-([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})(-\d{2})?(?![a-z0-9-])',
    re.IGNORECASE)


def _pdf_references(blocks):
    """Shorten machine-generated identifiers only in PDF reference fields.

    Distinct IDs with a common prefix get wider aliases, independent of row
    ordering. Batch item suffixes are preserved. The spreadsheet and audit
    ledger continue to carry the exact full references.
    """
    mapping = {}
    other = set()
    fields = {'Other income': (4,), 'Paid expenses': (3, 4), ALLOCATIONS: (0,)}
    for title, _, rows, _ in blocks:
        for row in rows:
            for column in fields.get(title, ()):
                value = safe_text(row[column])
                for match in MANUAL_REFERENCE.finditer(value):
                    mapping[match[0]] = (match[1].replace('-', '').upper(), match[2] or '')
                if value and not MANUAL_REFERENCE.search(value):
                    other.add(value.casefold())
    width = 8
    while mapping:
        aliases = {ref: 'M-' + token[:width] + suffix for ref, (token, suffix) in mapping.items()}
        values = [alias.casefold() for alias in aliases.values()]
        if len(set(values)) == len(values) and not set(values) & other:
            break
        if width == 32:
            # Explicit full references are safer than a non-unique alias.
            aliases = {ref: ref for ref in mapping}
            break
        width = min(32, width + 2)
    else:
        aliases = {}

    def shorten(value):
        return MANUAL_REFERENCE.sub(lambda m: aliases.get(m[0], m[0]), safe_text(value))
    return shorten


def _income_details(row):
    source, title = safe_text(row[1]), safe_text(row[2])
    lines = [source] if source else []
    if title and title.casefold().strip() != source.casefold().strip():
        lines.append(title)
    if row[5]:
        lines.append(safe_text(row[5]))
    return '\n'.join(lines)


def _pdf_sections(data, report):
    """Combine optional metadata into readable portrait-width detail columns."""
    blocks = list(prepared(data, report))
    compact_reference = _pdf_references(blocks)
    for title, headers, rows, money_cols in blocks:
        if title == SUMMARY:
            # Compact two-up balance and summary, matching the approved layout.
            headers = ['Measure', 'Amount (NGN)', 'Measure', 'Amount (NGN)']
            rows = [rows[i] + (rows[i + 1] if i + 1 < len(rows) else ['', ''])
                    for i in range(0, len(rows), 2)]
            money_cols = [1, 3]
        elif title == 'Other income':
            # Group source/title/notes but retain each value (and a literal ref).
            headers = ['Date', 'Income source and details', 'Received from', 'Reference', 'Amount (NGN)']
            rows = [[r[0], _income_details(r), r[3], compact_reference(r[4]), r[6]]
                    for r in rows]
            money_cols = [4]
        elif title == 'Paid expenses':
            headers = ['Date', 'Expenditure and notes', 'Paid to', 'Funding source / ref.', 'Amount (NGN)']
            rows = [[r[0], '\n'.join(safe_text(x) for x in (r[1], r[5]) if x), r[2],
                     '\n'.join(compact_reference(x) for x in (r[3], r[4]) if x), r[6]] for r in rows]
            money_cols = [4]
        elif title == ALLOCATIONS:
            headers = ['Income / date / description', 'Received (NGN)', 'Allocated before (NGN)', 'Allocated in period (NGN)', 'Total allocated (NGN)', 'Remaining (NGN)']
            rows = [['\n'.join(safe_text(x) for x in (compact_reference(r[0]), r[1], r[2]) if x), *r[3:]] for r in rows]
            money_cols = [1, 2, 3, 4, 5]
        yield title, headers, rows, money_cols


def _pdf_fonts():
    from reportlab.pdfbase import pdfmetrics
    from reportlab.pdfbase.ttfonts import TTFont

    root = Path('/usr/share/fonts/truetype/dejavu')
    fonts = (('FinanceBody', root / 'DejaVuSans.ttf'), ('FinanceBold', root / 'DejaVuSans-Bold.ttf'),
             ('FinanceDisplay', root / 'DejaVuSerif.ttf'))
    if not all(path.is_file() for _, path in fonts):
        return 'Helvetica', 'Helvetica-Bold', 'Times-Roman'
    for name, path in fonts:
        if name not in pdfmetrics.getRegisteredFontNames():
            pdfmetrics.registerFont(TTFont(name, str(path)))
    return tuple(name for name, _ in fonts)


def pdf(data, report, edition, period, *, generated_at=None):
    from reportlab.lib import colors
    from reportlab.lib.enums import TA_RIGHT
    from reportlab.pdfbase.pdfmetrics import stringWidth
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.styles import ParagraphStyle
    from reportlab.platypus import SimpleDocTemplate, Paragraph, Spacer, LongTable, TableStyle, Table, Image, CondPageBreak

    out = BytesIO()
    regular, bold, display = _pdf_fonts()
    styles = {
        'brand': ParagraphStyle('FinanceBrand', fontName=bold, fontSize=10, leading=13, textColor=colors.HexColor('#'+GREEN)),
        'title': ParagraphStyle('FinanceTitle', fontName=display, fontSize=22, leading=25, textColor=colors.HexColor('#'+GREEN), spaceBefore=2, spaceAfter=3),
        'meta': ParagraphStyle('FinanceMeta', fontName=regular, fontSize=8.5, leading=11, textColor=colors.HexColor('#'+MUTED)),
        'section': ParagraphStyle('FinanceSection', fontName=bold, fontSize=12, leading=15, textColor=colors.HexColor('#'+GREEN)),
        'text': ParagraphStyle('FinanceText', fontName=regular, fontSize=8.5, leading=11, textColor=colors.HexColor('#'+INK)),
        'header': ParagraphStyle('FinanceHeader', fontName=bold, fontSize=8.5, leading=10.5, textColor=colors.HexColor('#'+GREEN)),
        'total': ParagraphStyle('FinanceTotal', fontName=bold, fontSize=8.5, leading=11, textColor=colors.HexColor('#'+GREEN)),
        'closing': ParagraphStyle('FinanceClosing', fontName=bold, fontSize=8.5, leading=11, textColor=colors.white),
    }
    styles['allocation_note'] = ParagraphStyle('FinanceAllocationNote', parent=styles['meta'], spaceAfter=4)
    for name in ('text', 'header', 'total', 'closing'):
        styles[name + '_right'] = ParagraphStyle('Finance' + name + 'Right', parent=styles[name], alignment=TA_RIGHT)
    def para(value, style='text'):
        return Paragraph(escape(safe_text(value)).replace('\n', '<br/>'), styles[style])
    width = A4[0] - 76 - 12  # 38pt outer margins + default 6pt frame padding
    wordmark = para('DAWANA ISLAMIC FOUNDATION', 'brand')
    # Use the repository's official mark if available in the deployed source;
    # a backend-only distribution still has a complete offline wordmark.
    logo = Path(__file__).resolve().parents[2] / 'dawana-platform/public/dawana-official-logo.png'
    if logo.is_file():
        wordmark = Table([[Image(str(logo), width=40, height=30, mask='auto'), wordmark]],
                         colWidths=[47, width-47], hAlign='LEFT',
                         style=[('VALIGN', (0, 0), (-1, -1), 'MIDDLE'),
                                ('LEFTPADDING', (0, 0), (-1, -1), 0),
                                ('RIGHTPADDING', (0, 0), (-1, -1), 0),
                                ('TOPPADDING', (0, 0), (-1, -1), 0),
                                ('BOTTOMPADDING', (0, 0), (-1, -1), 0)])
    pdf_title = 'Financial report' if report == 'summary' else TITLES[report]
    styles['metric_label'] = ParagraphStyle('FinanceMetricLabel', parent=styles['meta'], fontSize=9, leading=11,
                                            textColor=colors.HexColor('#E8F0E9'))
    styles['metric_value'] = ParagraphStyle('FinanceMetricValue', fontName=bold, fontSize=16, leading=19,
                                            textColor=colors.white)
    styles['balance_label'] = ParagraphStyle('FinanceBalanceLabel', parent=styles['metric_label'],
                                             textColor=colors.HexColor('#E2CC8D'))
    styles['balance_value'] = ParagraphStyle('FinanceBalanceValue', parent=styles['metric_value'],
                                             textColor=colors.HexColor('#FFFFFF'))
    story = [
        wordmark,
        para(pdf_title, 'title'),
        para(edition.name, 'brand'),
        para(period, 'meta'),
        para(generated_label(generated_at) + '  |  Currency: NGN', 'meta'),
        Spacer(1, 8),
    ]
    for title, headers, rows, money_cols in _pdf_sections(data, report):
        if title == SUMMARY:
            values = {row[i]: row[i+1] for row in rows for i in (0, 2) if row[i]}
            metrics = ('Total income', 'Total expenditure', 'Closing balance')
            def metric_amount(label):
                number = f'{Decimal(values[label])/100:,.2f}'
                parent = styles['balance_value' if label == 'Closing balance' else 'metric_value']
                # Keep the currency figure together, even for exceptionally
                # large aggregates. Scale only as needed for the available cell.
                measured = stringWidth(number, parent.fontName, parent.fontSize)
                size = min(parent.fontSize, parent.fontSize * (width/3-24) / max(measured, 1))
                return Paragraph(number, ParagraphStyle('FinanceMetricFitted', parent=parent,
                                                        fontSize=size, leading=parent.leading))
            metric_cells = [[para(label, 'balance_label' if label == 'Closing balance' else 'metric_label'),
                             metric_amount(label)] for label in metrics]
            # A single band with a distinct balance column; no decorative cards.
            band = Table([metric_cells], colWidths=[width/3]*3, hAlign='LEFT',
                         style=[('BACKGROUND', (0, 0), (-1, -1), colors.HexColor('#'+GREEN)),
                                ('BACKGROUND', (2, 0), (2, 0), colors.HexColor('#091C15')),
                                ('LINEABOVE', (2, 0), (2, 0), 2, colors.HexColor('#'+GOLD)),
                                ('LINEBEFORE', (1, 0), (1, 0), .5, colors.HexColor('#587C6F')),
                                ('LEFTPADDING', (0, 0), (-1, -1), 11),
                                ('RIGHTPADDING', (0, 0), (-1, -1), 11),
                                ('TOPPADDING', (0, 0), (-1, -1), 8),
                                ('BOTTOMPADDING', (0, 0), (-1, -1), 8)])
            story.extend([band, Spacer(1, 5)])
            # All seven amounts remain available; the three headline measures
            # are in the band, and the remaining four in the two-up breakdown.
            remaining = [('Opening balance', 'Registration revenue (net)'),
                         ('Other income', 'Approved unpaid expenses (excluded)')]
            rows = [[label, values[label], other, values[other]] for label, other in remaining]
            headers = ['Measure', 'Amount (NGN)', 'Measure', 'Amount (NGN)']
        heading = para(title if title != SUMMARY else 'Balance breakdown', 'section')
        if title != SUMMARY and len(rows) == 1:
            story.extend([CondPageBreak(44), Spacer(1, 9), heading,
                          para('No matching records. Total: NGN 0.00.', 'meta')])
            continue
        allocation_note = (para('Funding balances at the report end date; allocations are not additional transactions.',
                                'allocation_note') if title == ALLOCATIONS else None)
        cells = [[para(v, 'header_right' if i in money_cols else 'header') for i, v in enumerate(headers)]]
        highlighted = {}
        for index, row in enumerate(rows, start=1):
            base = 'total' if title != SUMMARY and index == len(rows) else 'text'
            closing = title == SUMMARY and row[2] == 'Closing balance'
            if base == 'total' or closing:
                highlighted[index] = ('closing' if closing else base)
            cells.append([para(f'{Decimal(v)/100:,.2f}' if i in money_cols and v != '' else v,
                               ('closing' if closing and i >= 2 else base) + ('_right' if i in money_cols else '')) for i, v in enumerate(row)])
        weights = {
            SUMMARY: [.31, .19, .31, .19],
            'Registration revenue': [.14, .28, .19, .20, .19],
            'Other income': [.145, .285, .19, .19, .19],
            'Paid expenses': [.145, .295, .19, .19, .18],
            ALLOCATIONS: [.21, .15, .16, .16, .16, .16],
        }[title]
        table = LongTable(cells, repeatRows=1, colWidths=[width*w for w in weights],
                          splitByRow=1, splitInRow=1, hAlign='LEFT')
        styling = [
            ('BACKGROUND', (0, 0), (-1, 0), colors.HexColor('#'+PALE_GREEN)),
            ('VALIGN', (0, 0), (-1, -1), 'TOP'),
            ('LINEBELOW', (0, 0), (-1, 0), .7, colors.HexColor('#'+GREEN)),
            ('LINEBELOW', (0, 1), (-1, -1), .35, colors.HexColor('#DCE4DD')),
            ('ROWBACKGROUNDS', (0, 1), (-1, -1), [colors.white, colors.HexColor('#'+IVORY)]),
            ('TOPPADDING', (0, 0), (-1, -1), 3),
            ('BOTTOMPADDING', (0, 0), (-1, -1), 3),
            ('LEFTPADDING', (0, 0), (-1, -1), 6),
            ('RIGHTPADDING', (0, 0), (-1, -1), 6),
        ]
        for index, kind in highlighted.items():
            start = 2 if kind == 'closing' else 0
            styling.append(('BACKGROUND', (start, index), (-1, index), colors.HexColor('#'+(GREEN if kind == 'closing' else PALE_GREEN))))
            styling.append(('LINEABOVE', (start, index), (-1, index), .7, colors.HexColor('#'+GREEN)))
        table.setStyle(TableStyle(styling))
        # Do not KeepTogether the entire table with its heading: doing so
        # pulled whole schedules onto new pages, leaving large blank spaces.
        # Reserve the heading/header/first row instead (a long first row may
        # split across pages, exactly as an ordinary long ledger note can).
        sample_table = Table(cells[:2], colWidths=[width*w for w in weights],
                             style=TableStyle(styling[:8]))
        first_rows_height = sample_table.wrap(width, A4[1])[1]
        heading_height = heading.wrap(width, A4[1])[1]
        note_height = allocation_note.wrap(width, A4[1])[1] + 4 if allocation_note else 0
        story.extend([CondPageBreak(10 + heading_height + note_height + min(first_rows_height, 110)),
                      Spacer(1, 10), heading])
        if allocation_note:
            story.append(allocation_note)
        story.append(table)
    # One unobtrusive note below the schedules, without a standalone heading
    # or a new page solely for prose in an otherwise compact statement.
    story.extend([CondPageBreak(30), Spacer(1, 4),
                  para('Accounting notes: Recorded balance, not bank cash. Confirmed receipts and approved/paid manual entries only; documented adjustments follow original receipt dates. Short references map to full identifiers in Excel.', 'meta')])

    def frame(canvas, doc):
        canvas.setStrokeColor(colors.HexColor('#'+GOLD))
        canvas.setLineWidth(.8)
        canvas.line(38, A4[1]-25, A4[0]-38, A4[1]-25)
        if doc.page > 1:
            canvas.setFont(bold, 8)
            canvas.setFillColor(colors.HexColor('#'+GREEN))
            canvas.drawString(38, A4[1]-19, 'DIC FINANCE')
            canvas.setFont(regular, 8)
            canvas.drawRightString(A4[0]-38, A4[1]-19, pdf_title)
        canvas.line(38, 30, A4[0]-38, 30)
        canvas.setFont(regular, 8)
        canvas.setFillColor(colors.HexColor('#'+MUTED))
        canvas.drawString(38, 17, 'DAWANA Islamic Foundation  |  DIC Finance')
        canvas.drawRightString(A4[0]-38, 17, f'Page {doc.page}')

    SimpleDocTemplate(out, pagesize=A4, rightMargin=38, leftMargin=38,
                      topMargin=36, bottomMargin=42, title=pdf_title,
                      author='DAWANA Islamic Foundation').build(story, onFirstPage=frame, onLaterPages=frame)
    return out.getvalue()
