"""Printable class membership and daily meal registers, based on current assignments."""
import io
from datetime import date
from xml.sax.saxutils import escape

from django.http import HttpResponse
from django.utils import timezone
from rest_framework.exceptions import NotFound, ValidationError
from rest_framework.response import Response
from .launch_operations_api import LaunchOperationsBase, edition_for
from .models import AcademicClass, AcademicAssignment, CampEnrollment, CampCheckIn, RegistrationOrderItem, DICAdminAuditEvent, LAGOS_TIME_ZONE
from .registration_scope import active_orders
from .portrait_pdf import require_pdf_dependencies
from .arrival_registers import registration_rows, summarize, status_text, register_xlsx, snapshot_time


def class_roster(edition, academic_class):
    active = RegistrationOrderItem.objects.filter(
        order__in=active_orders().filter(edition=edition)).exclude(
        order__registration_basis='tutor').values('participant_id')
    assignments = list(AcademicAssignment.objects.filter(
        edition=edition, academic_class=academic_class, participant_id__in=active
    ).select_related('participant').order_by('participant__full_name','participant_id'))
    ids = [row.participant_id for row in assignments]
    numbers = dict(CampEnrollment.objects.filter(edition=edition,participant_id__in=ids).values_list('participant_id','participant_number'))
    statuses = registration_rows(edition, participant_ids=ids)
    return [dict(name=row.participant.full_name, number=numbers.get(row.participant_id) or 'Not issued',
                 **statuses[str(row.participant_id)]) for row in assignments if str(row.participant_id) in statuses]


def render_class_register(edition, academic_class, rows, day=None, checked_only=False):
    require_pdf_dependencies()
    from reportlab.lib import colors
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.styles import getSampleStyleSheet, ParagraphStyle
    from reportlab.platypus import SimpleDocTemplate, Paragraph, Table, TableStyle, Spacer
    output = io.BytesIO()
    from .premium_badge_concepts import register_fonts
    register_fonts()
    styles = getSampleStyleSheet()
    for style in styles.byName.values():
        if isinstance(style, ParagraphStyle):
            style.fontName = 'PremiumBold' if style.fontName.endswith(('Bold', 'BoldOblique')) else 'PremiumSans'
    cell = ParagraphStyle('register-cell', parent=styles['Normal'], fontSize=9, leading=12, splitLongWords=True)
    def p(value):
        return Paragraph(escape(str(value)),cell)
    title = 'Daily attendance and meal register' if day else 'Class membership register'
    snapshot = timezone.localtime(timezone.now(), LAGOS_TIME_ZONE).strftime('%d %b %Y, %H:%M WAT')
    doc = SimpleDocTemplate(output,pagesize=A4,leftMargin=34,rightMargin=34,topMargin=86,bottomMargin=76)
    def page(canvas, document):
        canvas.saveState()
        canvas.setFillColor(colors.HexColor('#103e30'))
        canvas.setFont('PremiumBold',11)
        canvas.drawString(34,A4[1]-32,'DAWANA ISLAMIC FOUNDATION')
        canvas.setFont('PremiumSans',9)
        canvas.drawString(34,A4[1]-47,'DARUL ISLAM CAMP | CLASS REGISTER')
        canvas.drawRightString(A4[0]-34,A4[1]-47,f'Page {document.page}')
        canvas.line(34,A4[1]-56,A4[0]-34,A4[1]-56)
        canvas.setFont('PremiumSans',8)
        canvas.drawString(34,55,'Class official: __________________________  Signature: _______________________')
        canvas.drawString(34,39,'Confidential operational copy | Secretariat / class officials only')
        canvas.restoreState()
    heading = ['No.','Camper name','Participant ID','Registered','Checked in']
    widths = [29,205,145,65,71]
    records = [[i,row['name'],row['number'],*status_text(row)] for i,row in enumerate(rows,1)]
    if day:
        heading = ['No.','Camper name','Participant ID','Registered','Checked in','Present','B','L','D']
        widths = [24,145,110,57,57,44,26,26,26]
        records = [[i,row['name'],row['number'],*status_text(row),'','','',''] for i,row in enumerate(rows,1)]
    # A full-width table with repeated headings and generous blank marking space.
    table = Table([[p(v) for v in heading]]+[[p(v) for v in row] for row in records],colWidths=widths,repeatRows=1)
    table.setStyle(TableStyle([('BACKGROUND',(0,0),(-1,0),colors.HexColor('#e2ede6')),
        ('GRID',(0,0),(-1,-1),.45,colors.HexColor('#86998c')),('VALIGN',(0,0),(-1,-1),'MIDDLE'),
        ('TOPPADDING',(0,0),(-1,-1),8),('BOTTOMPADDING',(0,0),(-1,-1),8)]))
    story = [Paragraph(escape(title),styles['Heading1']), p(edition.name), Paragraph(escape(academic_class.name),styles['Heading2']),
        p(f'Date: {day.isoformat() if day else "Membership snapshot"} | Printed: {snapshot}'),
        p(f'{"Checked-in campers only" if checked_only else "All current active assigned campers"} | Total listed: {len(rows)}')]
    stats = summarize(rows)
    story += [p(f"Registered: {stats['registered']} | Checked in: {stats['checked_in']} | Awaiting check-in: {stats['awaiting_check_in']} | Registration review: {stats['needs_registration_review']}"), p('Routine clearance requires verified registration and check-in. Refer pending cases to the desk; provide supervised welfare support as needed.')]
    if day:
        story += [p('Tick Present for attendance; B = breakfast, L = lunch, D = dinner. Tick each meal once, when actually served. Blank means not confirmed.')]
    story += [Spacer(1,10),table]
    if not rows:
        story += [Spacer(1,8),p('No campers match this register.')]
    doc.build(story,onFirstPage=page,onLaterPages=page)
    return output.getvalue()


class ClassRegisterView(LaunchOperationsBase):
    def get(self, request, class_id):
        edition = edition_for(request)
        academic_class = AcademicClass.objects.filter(edition=edition,pk=class_id,active=True).first()
        if not academic_class:
            raise NotFound('Active class not found in this edition.')
        output = request.query_params.get('output','')
        scope = 'all'  # Operational registers always include every assigned camper.
        if output not in ('','register','meals') or scope not in ('all','checked-in'):
            raise ValidationError('Choose a valid register and camper scope.')
        rows = class_roster(edition,academic_class)
        if not output:
            return Response(dict(name=academic_class.name,total=len(rows),checked_in=sum(row['checked_in'] for row in rows),
                start_date=edition.camp_start_date,end_date=edition.camp_end_date, members=rows, totals=summarize(rows), generated_at=snapshot_time()))
        day = None
        if output == 'meals':
            try:
                day = date.fromisoformat(request.query_params.get('date',''))
            except ValueError:
                raise ValidationError('Choose a valid camp date.') from None
            if not edition.camp_start_date <= day <= edition.camp_end_date:
                raise ValidationError('Choose a date within this camp edition.')
        
        fmt = request.query_params.get('format', 'pdf')
        if fmt not in ('pdf', 'xlsx'):
            raise ValidationError('Choose PDF or Excel.')
        pdf = register_xlsx(edition, academic_class.name, rows, day) if fmt == 'xlsx' else render_class_register(edition,academic_class,rows,day,scope=='checked-in')
        DICAdminAuditEvent.objects.create(actor=request.user,action='class_register_exported',target_type='AcademicClass',
            target_id=str(academic_class.pk),details=dict(edition=edition.pk,output=output,scope=scope,count=len(rows),date=str(day) if day else None))
        response = HttpResponse(pdf,content_type='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' if fmt == 'xlsx' else 'application/pdf')
        response['Content-Disposition'] = f'attachment; filename="dic-class-{academic_class.pk}-{output}.{fmt}"'
        return response
