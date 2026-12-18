"""Private, read-only house registers and activity worksheets."""
import io
from datetime import date
from django.http import HttpResponse
from rest_framework.exceptions import NotFound, PermissionDenied, ValidationError
from rest_framework.response import Response
from .operations_api import OperationsBaseView, _edition_from_request
from .models import House, HouseAllocation, CampEnrollment, RegistrationOrderItem, DICAdminAuditEvent
from .registration_scope import active_orders
from .portrait_pdf import require_pdf_dependencies
from .arrival_registers import summarize, status_text, register_xlsx, snapshot_time

def roster(edition, house, *, names_only=False):
    """Only evaluate eligibility for members of the requested house."""
    from .checkin_services import candidate_for, REASONS, require_checkin_storage
    from .registration_scope import operational_eligibility
    from .models import CampCheckIn
    if not names_only:
        require_checkin_storage()
    allocations = list(HouseAllocation.objects.filter(edition=edition, house=house, status='allocated')
        .select_related('participant').order_by('participant__full_name','participant_id'))
    ids = {a.participant_id for a in allocations}
    if not ids:
        return []
    items = RegistrationOrderItem.objects.filter(participant_id__in=ids,
        order__in=active_orders().filter(edition=edition)).select_related('order','category').order_by('pk')
    sources = {}
    for item in items:
        sources.setdefault(item.participant_id, item)
    if names_only:
        return [dict(name=a.participant.full_name) for a in allocations if a.participant_id in sources]
    enrollments = {e.participant_id:e for e in CampEnrollment.objects.filter(edition=edition,participant_id__in=ids)}
    arrived = set(CampCheckIn.objects.filter(edition=edition,participant_id__in=ids).values_list('participant_id',flat=True))
    seen, rows = set(), []
    for allocation in allocations:
        pid = allocation.participant_id
        if pid in seen or pid not in sources:
            continue
        seen.add(pid)
        item, enrollment = sources[pid], enrollments.get(pid)
        result = operational_eligibility(candidate_for(item,enrollment))
        rows.append(dict(participant_id=pid,name=allocation.participant.full_name,
            number=enrollment.participant_number if enrollment else 'Not issued',
            registered=bool(result['eligible']),checked_in=pid in arrived,
            registration_note=REASONS.get(result['code'],'Staff review required'),
            registration_number=str(item.order.public_id)))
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
    if day is not None and scores is None:
        from .house_worksheet import render_daily_worksheet
        return render_daily_worksheet(edition, house, rows, day)
    from reportlab.lib import colors
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.styles import getSampleStyleSheet, ParagraphStyle
    from reportlab.platypus import SimpleDocTemplate, Paragraph, Table, TableStyle, Spacer, PageBreak
    from xml.sax.saxutils import escape
    buffer = io.BytesIO()
    doc = SimpleDocTemplate(buffer, pagesize=A4, leftMargin=32,rightMargin=32,topMargin=32,bottomMargin=40)
    from .premium_badge_concepts import register_fonts
    register_fonts()
    styles = getSampleStyleSheet()
    for style in styles.byName.values():
        if isinstance(style, ParagraphStyle):
            style.fontName = 'PremiumBold' if style.fontName.endswith(('Bold', 'BoldOblique')) else 'PremiumSans'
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
    def footer(canvas, document):
        canvas.setFont('PremiumSans',8)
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
        output = request.query_params.get('output','')
        rows = roster(edition,house, names_only=True) if output == 'worksheet' else roster(edition,house)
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
