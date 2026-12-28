"""Host-only, read-only exports using the existing scoring/ranking implementation."""
import io
from django.contrib.auth import get_user_model

from dic.models import HouseAllocation
from .engine import quran_results


def result_rows(event, category):
    state = event.state
    selected = [e for e in state['entries'] if not category or e['category'] == category]
    entries = {e['id']: e for e in selected}
    ids = [int(key) for key in entries if key.isdecimal()]
    houses = dict(HouseAllocation.objects.filter(edition=event.edition, status='allocated',
                                                participant_id__in=ids).values_list('participant_id', 'house__name'))
    result = {r['id']: r for r in quran_results(state)}
    judges = state.get('judge_ids', [])
    names = dict(state.get('judge_slots', {}))
    names.update({str(user.pk): user.get_full_name() or user.get_username()
                  for user in get_user_model().objects.filter(pk__in=[j for j in judges if j > 0])})
    headings = ['Category', 'Rank', 'Contestant', 'House',
                *[names.get(str(j), f'Judge {i+1}') for i,j in enumerate(judges)],
                'Final / 100', 'Submission']
    if not judges:
        headings = ['Category', 'Rank', 'Contestant', 'House', 'Final / 100', 'Submission']
    from .recitation import memory_units
    rows = []
    for entry in sorted(selected, key=lambda e: (e['category'], result.get(e['id'], {}).get('rank', 9999), e['name'])):
        pid = entry['id']
        marks = state['marks'].get(pid, {})
        scores = []
        for judge in judges:
            mark = marks.get(str(judge))
            if mark is None:
                scores.append('')
            else:
                total = sum(mark.values())
                if state.get('guided') and 'Memorisation' not in mark:
                    total += memory_units(state, pid) / len(state['decks'][pid])
                scores.append(round(total, 2))
        row = result.get(pid, {})
        status = 'Absent' if pid in state.get('absent', []) else f"{len(marks)}/{state['judges']} submitted"
        rows.append([entry['category'], row.get('rank', ''), entry['name'],
                     houses.get(int(pid), '') if pid.isdecimal() else '', *scores, row.get('score', ''), status])
    audits = list(event.audit_set.filter(action='correct_mark').order_by('created_at').values_list('created_at', 'actor_id', 'details'))
    corrections = [[when.isoformat(), actor or '', entries[detail['entry']]['name'],
                    names.get(str(detail['judge']), str(detail['judge'])), detail['reason'],
                    str(detail['before']), str(detail['after'])]
                   for when, actor, detail in audits if detail.get('entry') in entries]
    return headings, rows, corrections


def export_results(event, category, format_name):
    headers, rows, corrections = result_rows(event, category)
    title = "DAWANA Islamic Foundation | DIC 2026"
    subtitle = "Qur’an Competition — " + (category or 'All categories')
    status = 'Official published results' if event.state['phase'] == 'finished' and not event.state.get('ended_early') else 'Private provisional results — not for publication'
    if event.state.get('rehearsal'):
        status = 'PRACTICE ONLY — not an official competition result'
    audit_headings = ['Date', 'Official ID', 'Contestant', 'Judge', 'Reason', 'Before', 'After']
    buffer = io.BytesIO()
    if format_name == 'xlsx':
        from openpyxl import Workbook
        from openpyxl.styles import Font, PatternFill, Alignment
        from openpyxl.utils import get_column_letter
        book = Workbook()
        sheet = book.active
        sheet.title = 'Results'
        sheet.append([title])
        sheet.append([subtitle])
        sheet.append([status])
        sheet.append(headers)
        for row in rows:
            sheet.append(row)
        audit = book.create_sheet('Audited corrections')
        audit.append(audit_headings)
        for row in corrections:
            audit.append(row)
        for current, header in [(sheet, 4), (audit, 1)]:
            for row in current.iter_rows():
                for cell in row:
                    if isinstance(cell.value, str):
                        cell.data_type = 's'  # Names/reasons must not become spreadsheet formulae.
                    cell.alignment = Alignment(wrap_text=True)
            for cell in current[header]:
                cell.fill = PatternFill('solid', fgColor='103E30')
                cell.font = Font(color='FFFFFF', bold=True)
            for idx in range(1, current.max_column+1):
                current.column_dimensions[get_column_letter(idx)].width = 26
            current.freeze_panes = f'A{header+1}'
            current.sheet_properties.pageSetUpPr.fitToPage = True
            current.page_setup.orientation = 'landscape'
            current.page_setup.fitToWidth = 1
            current.page_setup.fitToHeight = 0
            current.print_title_rows = f'1:{header}'
        book.save(buffer)
        return buffer.getvalue(), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'

    from xml.sax.saxutils import escape
    from pathlib import Path
    from reportlab.lib import colors
    from reportlab.lib.pagesizes import A4, landscape
    from reportlab.lib.styles import getSampleStyleSheet
    from reportlab.pdfbase import pdfmetrics
    from reportlab.pdfbase.ttfonts import TTFont
    from reportlab.platypus import SimpleDocTemplate, Paragraph, Table, TableStyle, Spacer, PageBreak
    styles = getSampleStyleSheet()
    font = Path('/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf')
    if font.exists():
        pdfmetrics.registerFont(TTFont('HifzResults', str(font)))
        for style in ('Normal', 'Heading1', 'Heading2'):
            styles[style].fontName = 'HifzResults'
    styles['Normal'].fontSize = 8
    styles['Normal'].leading = 11
    styles['Heading1'].textColor = colors.HexColor('#103E30')
    doc = SimpleDocTemplate(buffer, pagesize=landscape(A4), leftMargin=24, rightMargin=24)
    def para(value):
        return Paragraph(escape(str(value)), styles['Normal'])
    def table(head, data):
        t = Table([[para(x) for x in head], *[[para(x) for x in row] for row in data]],
                  colWidths=[(landscape(A4)[0]-48)/len(head)]*len(head), repeatRows=1, hAlign='LEFT')
        t.setStyle(TableStyle([('BACKGROUND',(0,0),(-1,0),colors.HexColor('#B79B58')),
                               ('ROWBACKGROUNDS',(0,1),(-1,-1),[colors.white,colors.HexColor('#F7F8F5')]),
                               ('VALIGN',(0,0),(-1,-1),'TOP'),
                               ('LINEBELOW',(0,0),(-1,0),.5,colors.HexColor('#103E30'))]))
        return t
    story = [Paragraph(title,styles['Heading1']), Paragraph(escape(subtitle),styles['Heading2']),
             para(status), Spacer(1,12), table(headers,rows)]
    if corrections:
        story += [PageBreak(),Paragraph('Audited corrections',styles['Heading2']),table(audit_headings,corrections)]
    doc.build(story)
    return buffer.getvalue(), 'application/pdf'
