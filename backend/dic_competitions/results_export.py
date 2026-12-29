"""Host-only, read-only exports using the existing scoring/ranking implementation."""
import io
from uuid import UUID
from django.contrib.auth import get_user_model

from dic.models import HouseAllocation
from .engine import quran_results


def judge_names(state):
    judges = state.get('judge_ids', [])
    names = dict(state.get('judge_slots', {}))
    names.update({str(user.pk): user.get_full_name() or user.get_username()
                  for user in get_user_model().objects.filter(pk__in=[j for j in judges if j > 0])})
    for i, judge in enumerate(judges):
        names.setdefault(str(judge), f'Judge {i+1}')
    return names


QUESTION_HEADINGS = ['Category', 'Contestant', 'Q no.', 'Judge', 'Status',
                     'Memory max', 'Memory', 'Tajweed / 30', 'Fluency / 10', 'Voice / 10']
DEDUCTION_HEADINGS = ['Category', 'Contestant', 'Question', 'Recorded by', 'Scope',
                      'Deduction', 'Count', 'Marks recorded']
ASSESSMENT_HEADINGS = ['Category', 'Contestant', 'Judge', 'Status',
                       'Memory / 50', 'Tajweed / 30', 'Fluency / 10', 'Voice / 10', 'Total / 100']
DEDUCTION_LABELS = {
    'self_correction': 'Self-correction',
    'judge_correction': 'Judge correction',
    'minor_tajweed': 'Minor Tajweed',
    'major_tajweed': 'Major Tajweed',
    'hesitation': 'Hesitation',
}


def early_label(state, pid):
    answered = state.get('early_finished', {}).get(pid)
    if answered is None:
        return ''
    return f'Early finish: {answered}/{len(state.get("decks", {}).get(pid, []))} questions'


def review_rows(event, category):
    """Use only persisted rounds, actions, and submissions from this event snapshot.

    Never synthesise unopened questions, unentered voice marks or final scores.
    A live balance is explicitly provisional until that judge saves the question.
    """
    from . import recitation
    state = event.state
    entries = [e for e in state.get('entries', []) if not category or e['category'] == category]
    if not entries:
        return [], [], []
    all_names = judge_names(state)
    names = {str(judge): all_names[str(judge)] for judge in state.get('judge_ids', [])}
    questions, deductions, assessments = [], [], []

    def append_actions(prefix, who, scope, actions):
        # Group only identical recorded types; retain actual costs even if a
        # subsequent settings change altered the configured deduction amount.
        grouped = {}
        for a in actions:
            kind = a['kind']
            count, cost = grouped.get(kind, (0, 0))
            grouped[kind] = count + 1, cost + a['cost']
        for kind, (count, cost) in grouped.items():
            deductions.append([*prefix, who, scope, DEDUCTION_LABELS.get(kind, kind), count, cost])

    for e in sorted(entries, key=lambda item: (item['category'], item['name'])):
        pid = e['id']
        identity = [e['category'], e['name']]
        # live_scores uses current to determine the allocated question count.
        # Set that context locally for historical contestants without modifying
        # the persisted event or depending on who is currently on stage.
        scoped = {**state, 'current': pid}
        rounds = state.get('rounds', {}).get(pid, [])
        if state.get('question_scoring'):
            for r in rounds:
                prefix = [*identity, r['slot'] + 1]
                shared = r.get('actions', [])
                append_actions(prefix, 'Shared panel', 'Official / shared', shared)
                for judge, name in names.items():
                    if state.get('earned'):
                        from .earned import scores as calculate, COST
                        sheet = r['sheets'].get(judge, {})
                        points = calculate(r, sheet) if judge in r['submissions'] else {}
                        questions.append([*prefix, name, ('Saved · manual' if r.get('grading_mode') == 'manual' else 'Saved') if points else 'Incomplete', 60,
                                          *[points.get(k,'') for k in ('Memorisation','Tajweed','Fluency','Accuracy')]])
                        append_actions(prefix, name, 'Private', [dict(kind=k,cost=COST[k]) for k in sheet.get('errors',[])])
                        continue
                    submitted = judge in r.get('submissions', {})
                    own = r.get('private_actions', {}).get(judge, [])
                    append_actions(prefix, name, 'Private', own)
                    assessed = submitted or bool(own or shared)
                    status = ('Saved question' if submitted else
                              'Provisional - unsaved' if assessed else 'Not assessed')
                    # Use the same score calculation as the judging desk.
                    # The base is the question's maximum, as allocated, not a
                    # fabricated score for a question that was never opened.
                    scores = recitation.live_scores(scoped, r, judge) if assessed else {}
                    maximum = round(50 / len(state['decks'][pid]), 6)
                    questions.append([*prefix, name, status, maximum,
                                      scores.get('Memorisation', ''),
                                      scores.get('Tajweed', ''), scores.get('Fluency', ''),
                                      r['submissions'][judge] if submitted else ''])

        marks = state.get('marks', {}).get(pid, {})
        for judge, name in names.items():
            mark = marks.get(judge)
            if mark is None:
                continue
            memory = mark.get('Memorisation', '')
            if memory == '' and state.get('guided') and state.get('decks', {}).get(pid):
                # Historical guided mode stores shared memorisation separately.
                memory = recitation.memory_units(state, pid) / len(state['decks'][pid])
            total = sum(mark.values()) + (memory if 'Memorisation' not in mark and memory != '' else 0)
            assessment_status = 'Submitted assessment'
            if early := early_label(state, pid):
                assessment_status += ' | ' + early
            assessments.append([*identity, name, assessment_status,
                                memory, mark.get('Tajweed', ''), mark.get('Fluency', ''),
                                mark.get('Accuracy', mark.get('Voice', '')), round(total, 2)])
    return questions, deductions, assessments


def result_rows(event, category):
    state = event.state
    selected = [e for e in state['entries'] if not category or e['category'] == category]
    entries = {e['id']: e for e in selected}
    ids = []
    for key in entries:
        try:
            ids.append(UUID(key))
        except (TypeError, ValueError, AttributeError):
            # Synthetic rehearsal or historical manual entries have no camper.
            continue
    houses = {str(pid): house for pid, house in HouseAllocation.objects.filter(
        edition=event.edition, status='allocated', participant_id__in=ids
    ).values_list('participant_id', 'house__name')}
    result = {r['id']: r for r in quran_results(state)}
    judges = state.get('judge_ids', [])
    names = judge_names(state)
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
        if early := early_label(state, pid):
            status += ' | ' + early
        rows.append([entry['category'], row.get('rank', ''), entry['name'],
                     houses.get(pid, ''), *scores, row.get('score', ''), status])
    audits = list(event.audit_set.filter(action='correct_mark').order_by('created_at').values_list('created_at', 'actor_id', 'details'))
    corrections = [[when.isoformat(), actor or '', entries[detail['entry']]['name'],
                    names.get(str(detail['judge']), str(detail['judge'])), detail['reason'],
                    str(detail['before']), str(detail['after'])]
                   for when, actor, detail in audits if detail.get('entry') in entries]
    return headings, rows, corrections


def export_results(event, category, format_name):
    question_headers, assessment_headers = QUESTION_HEADINGS, ASSESSMENT_HEADINGS
    if event.state.get('earned'):
        question_headers = [*QUESTION_HEADINGS[:7], 'Tajweed / 10','Fluency / 10','Accuracy / 20']
        assessment_headers = [*ASSESSMENT_HEADINGS[:4], 'Memory / 60','Tajweed / 10','Fluency / 10','Accuracy / 20','Total / 100']
    headers, rows, corrections = result_rows(event, category)
    question_rows, deduction_rows, assessment_rows = review_rows(event, category)
    title = "DAWANA Islamic Foundation | DIC 2026"
    subtitle = "Qur’an Competition — " + (category or 'All categories')
    status = 'Official published results' if event.state['phase'] == 'finished' and not event.state.get('ended_early') else 'Private provisional results — not for publication'
    if event.state.get('rehearsal'):
        status = 'PRACTICE ONLY — not an official competition result'
    if question_rows or deduction_rows or assessment_rows:
        status += ' | Private judging report'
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
        detail_sheets = []
        for sheet_name, headings, detail_rows, widths in [
                ('Question review', question_headers, question_rows, [14, 30, 12, 23, 27, 15, 15, 17, 17, 16]),
                ('Recorded deductions', DEDUCTION_HEADINGS, deduction_rows, [14, 30, 12, 23, 21, 23, 10, 18]),
                ('Submitted assessments', assessment_headers, assessment_rows, [14, 30, 23, 27, 17, 17, 17, 17, 17])]:
            if detail_rows:
                detail = book.create_sheet(sheet_name)
                detail.append([status + ' | Private judging detail - authorised host only'])
                detail.append(headings)
                for row in detail_rows:
                    detail.append(row)
                detail_sheets.append((detail, 2, widths))
        emerald, ink, gold, ivory = '103E30', '172420', 'B79B58', 'F7F8F5'
        sheet_widths = [14, 8, 36, 28, *([18] * (len(headers) - 6)), 13, 23]
        audit_widths = [29, 14, 30, 20, 42, 34, 34]
        for current, header, widths in [(sheet, 4, sheet_widths), (audit, 1, audit_widths), *detail_sheets]:
            current.sheet_view.showGridLines = False
            for row in current.iter_rows():
                for cell in row:
                    if isinstance(cell.value, str):
                        cell.data_type = 's'  # Names/reasons must not become spreadsheet formulae.
                    elif isinstance(cell.value, float):
                        cell.number_format = '0.##'
                    cell.alignment = Alignment(vertical='center', wrap_text=True)
                    cell.font = Font(name='Calibri', color=ink, size=11)
                    if cell.row > header:
                        if isinstance(cell.value, str) and 'Early finish:' in cell.value:
                            current.row_dimensions[cell.row].height = 56
                        if cell.row % 2:
                            cell.fill = PatternFill('solid', fgColor=ivory)
                        if current is sheet and cell.column == len(headers) - 1:
                            cell.fill = PatternFill('solid', fgColor='E4EEE7')
                            cell.font = Font(name='Calibri', color=emerald, size=12, bold=True)
                        if current is sheet and (cell.column == 2 or 5 <= cell.column < len(headers)):
                            cell.alignment = Alignment(horizontal='center', vertical='center', wrap_text=True)
            for cell in current[header]:
                cell.fill = PatternFill('solid', fgColor=emerald)
                cell.font = Font(name='Calibri', color='FFFFFF', size=11, bold=True)
            for idx, width in enumerate(widths, 1):
                current.column_dimensions[get_column_letter(idx)].width = width
            current.row_dimensions[header].height = 32
            current.sheet_format.defaultRowHeight = 26
            current.freeze_panes = f'A{header+1}'
            current.auto_filter.ref = f'A{header}:{get_column_letter(current.max_column)}{current.max_row}'
            current.sheet_properties.pageSetUpPr.fitToPage = True
            current.sheet_properties.outlinePr.summaryBelow = True
            current.page_setup.orientation = 'landscape'
            current.page_setup.paperSize = current.PAPERSIZE_A4
            current.page_setup.fitToWidth = 1
            current.page_setup.fitToHeight = 0
            current.print_title_rows = f'1:{header}'
        for number, size, foreground, background, height in [
                (1, 13, 'FFFFFF', emerald, 27),
                (2, 20, emerald, ivory, 36),
                (3, 11, ink, 'EFE5CB', 25)]:
            sheet.merge_cells(start_row=number, start_column=1, end_row=number, end_column=len(headers))
            cell = sheet.cell(number, 1)
            cell.font = Font(name='Calibri', size=size, bold=True, color=foreground)
            cell.fill = PatternFill('solid', fgColor=background)
            sheet.row_dimensions[number].height = height
        for detail, _, widths in detail_sheets:
            detail.merge_cells(start_row=1, start_column=1, end_row=1, end_column=len(widths))
            detail['A1'].fill = PatternFill('solid', fgColor='EFE5CB')
            detail['A1'].font = Font(name='Calibri', bold=True, color=ink, size=11)
        book.save(buffer)
        return buffer.getvalue(), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'

    from xml.sax.saxutils import escape
    from pathlib import Path
    from reportlab.lib import colors
    from reportlab.lib.enums import TA_CENTER
    from reportlab.lib.pagesizes import A4, landscape
    from reportlab.lib.styles import ParagraphStyle
    from reportlab.pdfbase import pdfmetrics
    from reportlab.pdfbase.ttfonts import TTFont
    from reportlab.platypus import SimpleDocTemplate, Paragraph, Table, TableStyle, Spacer, PageBreak
    emerald = colors.HexColor('#103E30')
    ink = colors.HexColor('#172420')
    muted = colors.HexColor('#52665E')
    ivory = colors.HexColor('#F7F8F5')
    gold = colors.HexColor('#B79B58')
    mint = colors.HexColor('#E4EEE7')
    font_dir = Path('/usr/share/fonts/truetype/dejavu')
    regular, bold, display = 'Helvetica', 'Helvetica-Bold', 'Times-Bold'
    for filename, name in [
            ('DejaVuSans.ttf', 'HifzResults'),
            ('DejaVuSans-Bold.ttf', 'HifzResultsBold'),
            ('DejaVuSerif-Bold.ttf', 'HifzResultsDisplay')]:
        font = font_dir / filename
        if font.exists():
            pdfmetrics.registerFont(TTFont(name, str(font)))
            if name == 'HifzResults':
                regular = name
            elif name == 'HifzResultsBold':
                bold = name
            else:
                display = name

    styles = {
        'body': ParagraphStyle('body', fontName=regular, fontSize=9.5, leading=13, textColor=ink),
        'header': ParagraphStyle('header', fontName=bold, fontSize=9, leading=12, textColor=colors.white),
        'number': ParagraphStyle('number', fontName=regular, fontSize=9.5, leading=13, textColor=ink, alignment=TA_CENTER),
        'score': ParagraphStyle('score', fontName=bold, fontSize=12, leading=15, textColor=emerald, alignment=TA_CENTER),
        'title': ParagraphStyle('title', fontName=display, fontSize=20, leading=25, textColor=emerald),
        'section': ParagraphStyle('section', fontName=display, fontSize=16, leading=21, textColor=emerald, keepWithNext=True),
        'detail': ParagraphStyle('detail', fontName=regular, fontSize=9, leading=13, textColor=muted, keepWithNext=True),
        'status': ParagraphStyle('status', fontName=bold, fontSize=10, leading=14, textColor=ink),
        'small': ParagraphStyle('small', fontName=regular, fontSize=9, leading=13, textColor=muted),
        'audit': ParagraphStyle('audit', fontName=regular, fontSize=8.5, leading=11, textColor=ink),
    }
    page_width, page_height = landscape(A4)
    doc = SimpleDocTemplate(buffer, pagesize=(page_width, page_height), leftMargin=32, rightMargin=32,
                            topMargin=60, bottomMargin=38, title=subtitle, author='DAWANA Islamic Foundation')
    # Platypus frames have 6pt internal padding at either side.
    usable = doc.width - 12

    def para(value, style='body'):
        if isinstance(value, float):
            value = f'{value:.2f}'.rstrip('0').rstrip('.')
        return Paragraph(escape(str(value if value is not None else '')), styles[style])

    def page_chrome(canvas, document):
        canvas.saveState()
        canvas.setFillColor(emerald)
        canvas.rect(0, page_height - 42, page_width, 42, fill=1, stroke=0)
        canvas.setFillColor(gold)
        canvas.rect(0, page_height - 44, page_width, 2, fill=1, stroke=0)
        canvas.setFont(bold, 12)
        canvas.setFillColor(colors.white)
        canvas.drawString(38, page_height - 26, 'DAWANA Islamic Foundation')
        canvas.setFont(regular, 10)
        canvas.drawRightString(page_width - 38, page_height - 26, 'DAARUL ISLAM CAMP 2026')
        canvas.setFillColor(muted)
        canvas.setFont(regular, 8)
        canvas.drawString(38, 21, status)
        canvas.drawRightString(page_width - 38, 21, f'Page {document.page}')
        canvas.restoreState()

    def table(head, data, audit=False, detail_weights=None, numeric_columns=()):
        weights = ([1.5, .7, 1.45, 1.1, 2.0, 1.6, 1.6] if audit else
                   [1.05, .8, 2.2, 1.65, *([1.0] * (len(head)-6)), 1.10, 1.5])
        weights = detail_weights or weights
        widths = [usable * w / sum(weights) for w in weights]
        styled_rows = []
        for row in data:
            styled_rows.append([
                para(value, ('number' if i in numeric_columns else 'body') if detail_weights else
                     'audit' if audit else 'score' if i == len(head)-2 else
                     'number' if i == 1 or 4 <= i < len(head)-2 else 'body')
                for i, value in enumerate(row)
            ])
        t = Table([[para(x, 'header') for x in head], *styled_rows], colWidths=widths,
                  repeatRows=1, hAlign='LEFT')
        commands = [
            ('BACKGROUND',(0,0),(-1,0),emerald),
            ('ROWBACKGROUNDS',(0,1),(-1,-1),[ivory,colors.white]),
            ('VALIGN',(0,0),(-1,-1),'MIDDLE'),
            ('LEFTPADDING',(0,0),(-1,-1),8),
            ('RIGHTPADDING',(0,0),(-1,-1),8),
            ('TOPPADDING',(0,0),(-1,-1),9),
            ('BOTTOMPADDING',(0,0),(-1,-1),9),
            ('LINEBELOW',(0,0),(-1,0),1.4,gold),
        ]
        if not audit and not detail_weights and data:
            commands.extend([
                ('BACKGROUND',(-2,1),(-2,-1),mint),
                ('LINEBELOW',(0,-1),(-1,-1),.7,emerald),
            ])
        t.setStyle(TableStyle(commands))
        return t

    status_band = Table([[para(status, 'status')]], colWidths=[usable], hAlign='LEFT')
    status_band.setStyle(TableStyle([
        ('BACKGROUND',(0,0),(-1,-1),colors.HexColor('#EFE5CB')),
        ('LEFTPADDING',(0,0),(-1,-1),10),
        ('TOPPADDING',(0,0),(-1,-1),7),
        ('BOTTOMPADDING',(0,0),(-1,-1),7),
    ]))
    ranked = sum(row[1] != '' for row in rows)
    summary = f'{len(rows)} contestant{'s' if len(rows) != 1 else ''}  |  {ranked} ranked'
    story = [para(subtitle, 'title'), Spacer(1,5), status_band, Spacer(1,12),
             para(summary, 'small'), Spacer(1,7), table(headers,rows)]
    if not rows:
        story.extend([Spacer(1,8), para('No contestants in this category.', 'small')])
    if question_rows:
        story += [Spacer(1,18), para('Question review', 'section'),
                  para('Private judging detail. Only opened questions. Provisional balances reflect recorded deductions; blank marks have not been entered.', 'detail'), table(question_headers, question_rows,
                                      detail_weights=[1.0, 2.0, .9, 1.35, 1.65, .9, .9, 1, 1, 1],
                                      numeric_columns=(2, 5, 6, 7, 8, 9))]
    if deduction_rows:
        story += [Spacer(1,18), para('Recorded deductions', 'section'),
                  para('Private judging detail. Recorded actions, not additional deductions from the balances. Overlapping official and private memorisation incidents are counted once by the scoring rules.', 'detail'), table(DEDUCTION_HEADINGS, deduction_rows,
                                      detail_weights=[1.05, 2.0, .95, 1.6, 1.35, 1.8, .85, 1.0],
                                      numeric_columns=(2, 6, 7))]
    if assessment_rows:
        story += [Spacer(1,18), para('Submitted assessments', 'section'),
                  para('Private judging detail. Individual final assessments saved by judges. Overall results and ranks appear once the panel is complete. For early finishers, final memorisation is normalised over answered questions only.', 'detail'), table(assessment_headers, assessment_rows,
                                      detail_weights=[1.05, 2.25, 1.5, 1.7, 1, 1, 1, 1, 1.05],
                                      numeric_columns=(4, 5, 6, 7, 8))]
    if corrections:
        story += [PageBreak(),para('Audited corrections', 'title'),Spacer(1,10),
                  table(audit_headings,corrections,audit=True)]
    doc.build(story, onFirstPage=page_chrome, onLaterPages=page_chrome)
    return buffer.getvalue(), 'application/pdf'
