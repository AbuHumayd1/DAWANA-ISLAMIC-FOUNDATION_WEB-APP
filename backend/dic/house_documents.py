"""Private, read-only house registers and activity worksheets."""
import io
from datetime import date
from django.http import HttpResponse
from rest_framework.exceptions import NotFound, PermissionDenied, ValidationError
from rest_framework.response import Response
from .operations_api import OperationsBaseView, _edition_from_request
from .models import House, HouseAllocation, CampEnrollment, RegistrationOrderItem, DICAdminAuditEvent
from .registration_scope import active_orders
from .scoring_catalogue import INDIVIDUAL_ACTIVITIES, COLLECTIVE_ACTIVITIES, PRAYERS, RAWATIB
from .portrait_pdf import require_pdf_dependencies
from .arrival_registers import registration_rows, summarize, status_text, register_xlsx, snapshot_time

def roster(edition, house):
    ids = RegistrationOrderItem.objects.filter(order__in=active_orders().filter(edition=edition)).values('participant_id')
    allocations = HouseAllocation.objects.filter(edition=edition, house=house, status='allocated', participant_id__in=ids).select_related('participant').order_by('participant__full_name','participant_id')
    numbers = dict(CampEnrollment.objects.filter(edition=edition, participant_id__in=ids).values_list('participant_id','participant_number'))
    statuses = registration_rows(edition)
    seen = set()
    rows = []
    for allocation in allocations:
        if allocation.participant_id in seen:
            continue
        seen.add(allocation.participant_id)
        rows.append(dict(participant_id=allocation.participant_id, name=allocation.participant.full_name, number=numbers.get(allocation.participant_id,'') or 'Not issued', **statuses[str(allocation.participant_id)]))
    return rows

def score_breakdown(rows, scores, awards):
    """Attribute reversals to their original award; direct adjustments remain separate."""
    member_totals = {row['participant_id']: 0 for row in rows}
    previous_members = {}
    collective = direct = 0
    for entry in scores:
        signed = entry.points if entry.entry_type == 'award' else -entry.points
        award = awards.get(entry.reverses_id or entry.pk)
        if award and award.kind == 'individual':
            pid = award.participant_id
            if pid in member_totals:
                member_totals[pid] += signed
            else:
                name, total = previous_members.get(pid, (award.participant.full_name, 0))
                previous_members[pid] = (name, total + signed)
        elif award and award.kind == 'collective':
            collective += signed
        else:
            direct += signed
    return member_totals, previous_members, collective, direct


def render_house_pdf(edition, house, rows, day=None, scores=None, awards=None):
    require_pdf_dependencies()
    from reportlab.lib import colors
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.styles import getSampleStyleSheet, ParagraphStyle
    from reportlab.platypus import SimpleDocTemplate, Paragraph, Table, TableStyle, Spacer, PageBreak
    from xml.sax.saxutils import escape
    buffer = io.BytesIO()
    doc = SimpleDocTemplate(buffer, pagesize=A4, leftMargin=32,rightMargin=32,topMargin=32,bottomMargin=40)
    styles = getSampleStyleSheet()
    small = ParagraphStyle('cell', parent=styles['Normal'], fontSize=9, leading=12)
    story = []
    def p(value):
        return Paragraph(escape(str(value)),small)
    def section(title, instructions, headings, records, widths):
        story.extend([Paragraph('DAWANA ISLAMIC FOUNDATION',styles['Heading3']),Paragraph(escape(title),styles['Title']),p(f'{edition.name} | {house.name} | {day or "Membership register"} | {len(rows)} assigned members'),Spacer(1,8),p(instructions),Spacer(1,10)])
        table = Table([[p(c) for c in headings]]+[[p(c) for c in row] for row in records],colWidths=[w * min(1, 519/sum(widths)) for w in widths],repeatRows=1)
        table.setStyle(TableStyle([('BACKGROUND',(0,0),(-1,0),colors.HexColor('#dce9e1')),('GRID',(0,0),(-1,-1),.4,colors.HexColor('#8b9c91')),('VALIGN',(0,0),(-1,-1),'MIDDLE'),('TOPPADDING',(0,0),(-1,-1),6),('BOTTOMPADDING',(0,0),(-1,-1),6)]))
        story.extend([table,Spacer(1,14),p('House master: _____________________  Signature: ______________'),Spacer(1,8),p('Secretariat received by: _____________________  Date/time: ______________')])
    base = [[i,r['name'],r['number']] for i,r in enumerate(rows,1)]
    if scores is not None:
        totals, previous, collective, direct = score_breakdown(rows, scores, awards or {})
        individual = sum(totals.values()) + sum(points for name, points in previous.values())
        total = individual + collective + direct
        section('House scoring report',
            f'House total: {total} points | Individual: {individual} | Collective: {collective} | Other adjustments: {direct}. Points belong to the house credited at the time of the award.',
            ['No.', 'Camper name', 'Participant ID', 'Individual points'],
            [r + [totals[rows[i]['participant_id']]] for i, r in enumerate(base)], [28, 235, 160, 96])
        if previous:
            story.append(PageBreak())
            section('Former or reassigned members', 'Historical awards remain credited to the original house.',
                ['Camper name', 'Individual points'], [[name, points] for name, points in previous.values()], [380,139])
        story.append(PageBreak())
        section('House points ledger', 'Awards and deductions are listed separately. Corrections are retained.',
            ['Recorded date', 'Activity', 'Action', 'Points'],
            [[row.created_at.date(), row.activity, row.entry_type, row.points] for row in scores], [90,265,90,74])
    elif not day:
        stats = summarize(rows)
        section('House membership register', f"Printed: {snapshot_time()} | Registered: {stats['registered']} | Checked in: {stats['checked_in']} | Awaiting check-in: {stats['awaiting_check_in']}. Routine clearance requires both; refer pending cases to the desk. Confidential staff copy.", ['No.','Camper name','Participant ID','Registered','Checked in'], [r + list(status_text(rows[i])) for i,r in enumerate(base)], [29,205,145,65,71])
    else:
        # Use full activity descriptions. The catalogue remains the only scoring authority.
        def readable(value):
            import unicodedata
            return ''.join(c for c in unicodedata.normalize('NFKD', value) if not unicodedata.combining(c)).replace('ʿ', "'").replace('ʾ', "'").replace('Ṣ','S').replace('ṣ','s')
        def named_section(title, instructions, labels):
            if story:
                story.append(PageBreak())
            n = len(labels)
            section(title, instructions, ['No.', 'Camper name', 'Participant ID'] + labels,
                [r + [''] * n for r in base], [24,155,100] + [240/n] * n)
        for prayer in PRAYERS:
            named_section(prayer.title() + ' prayer',
                'Tick one punctuality column only; congregation and post-prayer remembrance may also be marked when verified.',
                ['Before Adhan (+3)', 'After Adhan, before Iqamah (+2)', 'Congregational prayer (+2)', 'Post-prayer Adhkar (+2)'])
        for i in range(0, len(RAWATIB), 3):
            named_section('Sunnah Rawatib', 'Tick each verified prayer period (+2 per period).',
                [v.replace('_', ' ').title() for v in RAWATIB[i:i+3]])
        daily = [a for a in INDIVIDUAL_ACTIVITIES if a.frequency == 'daily']
        for i in range(0, len(daily), 3):
            named_section('Daily individual activities', 'Tick verified completion. Blank means not verified.',
                [f'{readable(a.name)} (+{a.points})' for a in daily[i:i+3]])
        for category in dict.fromkeys(a.category for a in INDIVIDUAL_ACTIVITIES if a.frequency in ('target','session','once')):
            activities = [a for a in INDIVIDUAL_ACTIVITIES if a.category == category and a.frequency in ('target','session','once')]
            for activity in activities:
                story.append(PageBreak())
                rule = {'target': 'Record the distinct approved target, task or incident and evidence.',
                        'session': 'Record the approved session reference.',
                        'once': 'Once during camp; record verified underlying achievements.'}[activity.frequency]
                if activity.cap_bucket:
                    rule += f' Separate daily {activity.cap_bucket} cap: 10 points.'
                section(readable(activity.name), f'{activity.points} points. {rule} Add a continuation sheet for additional occurrences.',
                    ['No.', 'Camper name', 'Participant ID', 'Reference / evidence'],
                    [r + [''] for r in base], [24,155,100,240])
        for activity in COLLECTIVE_ACTIVITIES:
            story.append(PageBreak())
            rule = f'{activity.points} house points. {activity.frequency.title()} activity.'
            if activity.threshold:
                rule += f' At least {activity.threshold}% of eligible, non-exempt members.'
                if activity.mode == 'prayer_target':
                    rule += ' At least four distinct punctual prayers per camper; secretariat verifies underlying awards.'
                section(readable(activity.name), rule + ' Mark attendance and document any approved exemptions.',
                    ['No.', 'Camper name', 'Participant ID', 'Attended', 'Exemption / reason'],
                    [r + ['', ''] for r in base], [24,155,100,60,180])
            else:
                rule += ' Attach official marks for all relevant houses.' if activity.mode in ('inspection','competition') else ' Record verified collective completion.'
                section(readable(activity.name), rule, ['Event / target reference', 'Official result / evidence'], [['',''],['',''],['','']], [180,339])
    def footer(canvas, document):
        canvas.setFont('Helvetica',8)
        canvas.drawString(32,22,'Confidential | House master and secretariat only')
        canvas.drawRightString(A4[0]-32,22,str(document.page))
    doc.build(story,onFirstPage=footer,onLaterPages=footer)
    return buffer.getvalue()

class HouseDocumentsView(OperationsBaseView):
    def get(self, request, house_id):
        if not request.user.has_perm('dic.view_houseallocation'):
            raise PermissionDenied('House records permission required.')
        edition = _edition_from_request(request)
        house = House.objects.filter(pk=house_id, edition=edition).first() if edition else None
        if not house:
            raise NotFound('House not found in this edition.')
        rows = roster(edition,house)
        output = request.query_params.get('output','')
        if not output:
            return Response(dict(house=house.name,members=rows,totals=summarize(rows),generated_at=snapshot_time(),start_date=edition.camp_start_date,end_date=edition.camp_end_date,can_view_scores=request.user.has_perm('dic.can_view_dic_scores')))
        if output not in ('register','worksheet','scores'):
            raise ValidationError('Choose register, worksheet or scoring report.')
        day = None
        if output=='worksheet':
            try: day = date.fromisoformat(request.query_params.get('date',''))
            except ValueError: raise ValidationError('Choose an activity date.') from None
            if not edition.camp_start_date <= day <= edition.camp_end_date:
                raise ValidationError('Choose a date within the camp.')
        scores = None
        awards = None
        if output == 'scores':
            from .scoring_services import require_scoring_staff, require_scoring_storage
            from .models import HouseScoreTransaction
            require_scoring_staff(request.user)
            require_scoring_storage()
            from .activity_scoring import require_activity_storage
            from dic_scoring.models import ActivityAward
            require_activity_storage()
            scores = list(HouseScoreTransaction.objects.filter(edition=edition,house=house).order_by('created_at','pk'))
            awards = {award.ledger_entry_id: award for award in ActivityAward.objects.filter(edition=edition, house=house).select_related('participant')}
        fmt = request.query_params.get('format', 'pdf')
        if fmt not in ('pdf', 'xlsx') or (fmt == 'xlsx' and output != 'register'):
            raise ValidationError('Excel is available for the membership register only.')
        pdf = register_xlsx(edition,house.name,rows) if fmt == 'xlsx' else render_house_pdf(edition,house,rows,day,scores,awards)
        DICAdminAuditEvent.objects.create(actor=request.user,action='house_document_exported',target_type='House',target_id=str(house.pk),details=dict(edition=edition.pk,output=output,count=len(rows),date=str(day) if day else None))
        response = HttpResponse(pdf,content_type='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' if fmt == 'xlsx' else 'application/pdf')
        response['Content-Disposition'] = f'attachment; filename="house-{house.pk}-{output}.{fmt}"'
        return response
