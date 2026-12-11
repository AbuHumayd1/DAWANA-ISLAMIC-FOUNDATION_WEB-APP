"""Reader-friendly finance exports from the existing authoritative snapshot."""
from io import BytesIO
from decimal import Decimal
from xml.sax.saxutils import escape

TITLES = {'registration': 'Registration revenue', 'income': 'Other income',
          'expenses': 'Expenses', 'summary': 'Comprehensive financial report'}


def sections(data, report):
    s = data['summary']
    summary = [('Registration revenue', s['registration_revenue_kobo']),
               ('Other money received', s['other_income_kobo']),
               ('Total money received', s['registration_revenue_kobo'] + s['other_income_kobo']),
               ('Total money spent', s['expenditure_kobo']),
               ('Recorded balance', s['net_position_kobo']),
               ('Approved unpaid expenses', s['approved_unpaid_kobo'])]
    payments = [r for r in data['payments'] if r['gross_verified_kobo'] or r['adjustment_kobo']]
    income = [r for r in data['entries'] if r['kind'] == 'income' and r['status'] == 'approved']
    expenses = [r for r in data['entries'] if r['kind'] == 'expense' and r['status'] == 'paid']
    result = {
        'registration': ('Registration revenue', ['Date', 'Booking', 'Gross (NGN)', 'Adjustments (NGN)', 'Net (NGN)'],
                         [[r['date'], r['order'], r['gross_verified_kobo'], r['adjustment_kobo'], r['verified_kobo']] for r in payments],
                         [2,3,4]),
        'income': ('Other income', ['Date', 'Description', 'Amount (NGN)'],
                   [[r['date'], r['title'], r['amount_kobo']] for r in income], [2]),
        'expenses': ('Paid expenses', ['Date', 'Description', 'Amount (NGN)'],
                     [[r['date'], r['title'], r['amount_kobo']] for r in expenses], [2]),
    }
    if report == 'summary':
        return [('Financial summary', ['Measure', 'Amount (NGN)'], [list(r) for r in summary], [1])] + list(result.values())
    return [result[report]]


def prepared(data, report):
    for title, headers, rows, money_cols in sections(data, report):
        if len(rows) > 5000:
            from rest_framework.exceptions import ValidationError
            raise ValidationError('Narrow the report to 5,000 records per section.')
        if title != 'Financial summary':
            totals = ['Total'] + [''] * (len(headers)-1)
            for i in money_cols:
                totals[i] = sum(row[i] for row in rows)
            rows = rows + [totals]
        yield title, headers, rows, money_cols


def workbook(data, report, edition, period):
    from openpyxl import Workbook
    from openpyxl.styles import Font, PatternFill, Alignment
    from openpyxl.utils import get_column_letter
    wb = Workbook()
    wb.remove(wb.active)
    for title, headers, rows, money_cols in prepared(data, report):
        ws = wb.create_sheet(title)
        ws.append(['DAWANA ISLAMIC FOUNDATION'])
        ws.append([str(edition.name)])
        ws.append([period])
        ws.append(headers)
        for row in ws.iter_rows(min_row=1,max_row=3):
            for cell in row:
                if isinstance(cell.value, str):
                    cell.data_type = 's'
        ws['A1'].font = Font(bold=True, size=14, color='164B37')
        for row in rows:
            ws.append([Decimal(value)/100 if i in money_cols else str(value) for i,value in enumerate(row)])
            for i in range(len(row)):
                cell = ws.cell(ws.max_row,i+1)
                if i in money_cols:
                    cell.number_format = '#,##0.00;[Red](#,##0.00)'
                else:
                    cell.data_type = 's'
                    cell.alignment = Alignment(vertical='top', wrap_text=True)
        if title != 'Financial summary':
            for cell in ws[ws.max_row]:
                cell.font = Font(bold=True, color='164B37')
        for cell in ws[4]:
            cell.font = Font(bold=True,color='FFFFFF')
            cell.fill = PatternFill('solid',fgColor='164B37')
        for i in range(len(headers)):
            ws.column_dimensions[get_column_letter(i+1)].width = 22 if i in money_cols else 35
        ws.freeze_panes = 'A5'
        ws.print_title_rows = '1:4'
        ws.page_setup.orientation = 'portrait'
        ws.page_setup.paperSize = ws.PAPERSIZE_A4
        ws.sheet_properties.pageSetUpPr.fitToPage = True
        ws.page_setup.fitToWidth = 1
        ws.page_setup.fitToHeight = 0
    out = BytesIO()
    wb.save(out)
    return out.getvalue()


def pdf(data, report, edition, period):
    from reportlab.lib import colors
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.styles import getSampleStyleSheet
    from reportlab.platypus import SimpleDocTemplate, Paragraph, Spacer, LongTable, TableStyle
    out = BytesIO()
    styles = getSampleStyleSheet()
    story = [Paragraph('DAWANA ISLAMIC FOUNDATION', styles['Heading2']),
             Paragraph(escape(TITLES[report]), styles['Title']),
             Paragraph(escape(str(edition.name)), styles['Heading2']),
             Paragraph(escape(period), styles['Normal']), Spacer(1,12),
             Paragraph('Amounts in Nigerian naira (NGN). Recorded financial position is not an independently verified bank balance. Only approved income and paid expenses are included.',styles['Normal'])]
    for title, headers, rows, money_cols in prepared(data, report):
        story += [Spacer(1,12), Paragraph(escape(title),styles['Heading2'])]
        cells = [[Paragraph(escape(str(v)),styles['BodyText']) for v in headers]]
        for row in rows:
            cells.append([Paragraph(escape(f'{Decimal(v)/100:,.2f}' if i in money_cols else str(v)),styles['BodyText']) for i,v in enumerate(row)])
        widths = [310,170] if len(headers)==2 else [85,280,115] if len(headers)==3 else [78,120,94,94,94]
        table = LongTable(cells, repeatRows=1, colWidths=widths)
        table.setStyle(TableStyle([('BACKGROUND',(0,0),(-1,0),colors.HexColor('#DDEBE3')),
            ('VALIGN',(0,0),(-1,-1),'TOP'),('LINEBELOW',(0,0),(-1,0),1,colors.HexColor('#164B37')),
            ('ROWBACKGROUNDS',(0,1),(-1,-1),[colors.white,colors.HexColor('#F3F6F4')]),
            ('TOPPADDING',(0,0),(-1,-1),6),('BOTTOMPADDING',(0,0),(-1,-1),6)]))
        for i in money_cols:
            table.setStyle(TableStyle([('ALIGN',(i,1),(i,-1),'RIGHT')]))
        if title != 'Financial summary':
            table.setStyle(TableStyle([('LINEABOVE',(0,-1),(-1,-1),1,colors.HexColor('#164B37')),('BACKGROUND',(0,-1),(-1,-1),colors.HexColor('#DDEBE3'))]))
        story.append(table)
    def footer(canvas, doc):
        canvas.setFont('Helvetica',9)
        canvas.drawRightString(A4[0]-40,25,f'Page {doc.page}')
    SimpleDocTemplate(out,pagesize=A4,rightMargin=42,leftMargin=42,topMargin=40,bottomMargin=40).build(story,onFirstPage=footer,onLaterPages=footer)
    return out.getvalue()
