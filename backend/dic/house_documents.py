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

def roster(edition, house):
    ids = RegistrationOrderItem.objects.filter(order__in=active_orders().filter(edition=edition)).values('participant_id')
    allocations = HouseAllocation.objects.filter(edition=edition, house=house, status='allocated', participant_id__in=ids).select_related('participant').order_by('participant__full_name','participant_id')
    numbers = dict(CampEnrollment.objects.filter(edition=edition, participant_id__in=ids).values_list('participant_id','participant_number'))
    seen = set()
    rows = []
    for allocation in allocations:
        if allocation.participant_id in seen:
            continue
        seen.add(allocation.participant_id)
        rows.append(dict(name=allocation.participant.full_name, number=numbers.get(allocation.participant_id,'') or 'Not issued'))
    return rows

def render_house_pdf(edition, house, rows, day=None, scores=None):
    require_pdf_dependencies()
    from reportlab.lib import colors
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.styles import getSampleStyleSheet, ParagraphStyle
    from reportlab.platypus import SimpleDocTemplate, Paragraph, Table, TableStyle, Spacer, PageBreak
    from xml.sax.saxutils import escape
    buffer = io.BytesIO()
    doc = SimpleDocTemplate(buffer, pagesize=A4, leftMargin=32,rightMargin=32,topMargin=32,bottomMargin=40)
    styles = getSampleStyleSheet()
    small = ParagraphStyle('cell', parent=styles['Normal'], fontSize=8, leading=10)
    story = []
    def p(value):
        return Paragraph(escape(str(value)),small)
    def section(title, instructions, headings, records, widths):
        story.extend([Paragraph('DAWANA ISLAMIC FOUNDATION',styles['Heading3']),Paragraph(escape(title),styles['Title']),p(f'{edition.name} | {house.name} | {day or "Membership register"} | {len(rows)} assigned members'),Spacer(1,8),p(instructions),Spacer(1,10)])
        table = Table([[p(c) for c in headings]]+[[p(c) for c in row] for row in records],colWidths=widths,repeatRows=1)
        table.setStyle(TableStyle([('BACKGROUND',(0,0),(-1,0),colors.HexColor('#dce9e1')),('GRID',(0,0),(-1,-1),.4,colors.HexColor('#8b9c91')),('VALIGN',(0,0),(-1,-1),'MIDDLE'),('TOPPADDING',(0,0),(-1,-1),6),('BOTTOMPADDING',(0,0),(-1,-1),6)]))
        story.extend([table,Spacer(1,14),p('House master: _____________________  Signature: ______________'),Spacer(1,8),p('Secretariat received by: _____________________  Date/time: ______________')])
    base = [[i,r['name'],r['number']] for i,r in enumerate(rows,1)]
    if scores is not None:
        total = sum(row.points if row.entry_type == 'award' else -row.points for row in scores)
        section('House scoring report', f'Net recorded points: {total}. Includes original entries and corrections.', ['Recorded date','Activity','Action','Points'], [[row.created_at.date(),row.activity,row.entry_type,row.points] for row in scores],[90,265,90,82])
    elif not day:
        section('House membership register','Private operational copy. Do not circulate outside authorised camp staff.',['No.','Camper name','Participant ID'],base,[32,320,175])
    else:
        groups = [('Prayer punctuality and congregation', [('SAL01/SAL02 '+v, v) for v in PRAYERS], 'Enter B (before adhan) or I (after adhan before iqamah); add C for congregation. Never award both punctuality codes.'),
                  ('Sunnah Rawatib',[(v,v) for v in RAWATIB],'Tick verified completion (SAL04).'),
                  ('Post-prayer adhkar',[(v,v) for v in PRAYERS],'Tick verified completion (ADH03).')]
        daily = [a for a in INDIVIDUAL_ACTIVITIES if a.frequency=='daily']
        for i in range(0,len(daily),4):
            groups.append(('Daily individual activities',[(a.code+' '+a.name,a.code) for a in daily[i:i+4]],'Tick verified completion only. Blank means not verified.'))
        for title, columns, instructions in groups:
            if story: story.append(PageBreak())
            n=len(columns)
            section(title,instructions,['No.','Camper name','Participant ID']+[c[0] for c in columns],[r+['']*n for r in base],[24,146,105]+[252/n]*n)
        for title, activities in [('Learning, service, character and milestones',[a for a in INDIVIDUAL_ACTIVITIES if a.frequency in ('target','session','once')]),('Collective house activities',COLLECTIVE_ACTIVITIES)]:
            story.append(PageBreak())
            section(title,'Record verified event, camper ID(s), agreed target/session reference and evidence. For collective participation record attendee IDs and approved exemptions; attach official marks for inspections/competitions. Secretariat applies approved rules; service and character each have separate daily 10-point caps.',['Code / activity','Points','Reference / evidence / camper IDs'],[[a.code+' '+a.name,a.points,''] for a in activities],[205,42,280])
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
            return Response(dict(house=house.name,members=rows,start_date=edition.camp_start_date,end_date=edition.camp_end_date,can_view_scores=request.user.has_perm('dic.can_view_dic_scores')))
        if output not in ('register','worksheet','scores'):
            raise ValidationError('Choose register, worksheet or scoring report.')
        day = None
        if output=='worksheet':
            try: day = date.fromisoformat(request.query_params.get('date',''))
            except ValueError: raise ValidationError('Choose an activity date.') from None
            if not edition.camp_start_date <= day <= edition.camp_end_date:
                raise ValidationError('Choose a date within the camp.')
        scores = None
        if output == 'scores':
            from .scoring_services import require_scoring_staff, require_scoring_storage
            from .models import HouseScoreTransaction
            require_scoring_staff(request.user)
            require_scoring_storage()
            scores = list(HouseScoreTransaction.objects.filter(edition=edition,house=house).order_by('created_at','pk'))
        pdf = render_house_pdf(edition,house,rows,day,scores)
        DICAdminAuditEvent.objects.create(actor=request.user,action='house_document_exported',target_type='House',target_id=str(house.pk),details=dict(edition=edition.pk,output=output,count=len(rows),date=str(day) if day else None))
        response = HttpResponse(pdf,content_type='application/pdf')
        response['Content-Disposition'] = f'attachment; filename="house-{house.pk}-{output}.pdf"'
        return response
