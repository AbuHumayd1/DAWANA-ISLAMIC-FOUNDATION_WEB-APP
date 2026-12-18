"""Read-only arrival register snapshots and native Excel exports."""
import io
from django.utils import timezone
from django.http import HttpResponse
from rest_framework.response import Response
from .operations_api import OperationsBaseView, _edition_from_request
from .campsite_api import require_campsite_staff
from .checkin_services import checkin_directory, require_checkin_storage
from .models import AcademicAssignment, AcademicClass, House, LAGOS_TIME_ZONE


def snapshot_time():
    return timezone.localtime(timezone.now(), LAGOS_TIME_ZONE).isoformat()


def registration_rows(edition, *, participant_ids=None):
    require_checkin_storage()
    directory, _ = (checkin_directory(edition) if participant_ids is None else checkin_directory(edition, participant_ids=participant_ids))
    return {row['participant_id']: dict(
        registered=bool(row['eligibility']['eligible']),
        checked_in=bool(row['check_in']),
        registration_note=row['eligibility']['label'],
        registration_number=row['registration_number'],
    ) for row in directory}


def summarize(rows):
    return dict(total=len(rows), registered=sum(r['registered'] for r in rows),
                checked_in=sum(r['checked_in'] for r in rows),
                awaiting_check_in=sum(r['registered'] and not r['checked_in'] for r in rows),
                needs_registration_review=sum(not r['registered'] for r in rows),
                cleared=sum(r['registered'] and r['checked_in'] for r in rows))


def status_text(row):
    return 'Yes' if row['registered'] else 'Review', 'Yes' if row['checked_in'] else 'No'


def register_xlsx(edition, name, rows, day=None):
    from openpyxl import Workbook
    from openpyxl.styles import Font, PatternFill
    from openpyxl.utils import get_column_letter
    book = Workbook()
    sheet = book.active
    sheet.title = 'Register'
    sheet.append(['DAWANA Islamic Foundation', edition.name])
    sheet.append([name, snapshot_time()])
    stats = summarize(rows)
    sheet.append(['Registered', stats['registered'], 'Checked in', stats['checked_in'],
                  'Awaiting check-in', stats['awaiting_check_in']])
    headings = ['No.', 'Camper name', 'Participant ID', 'Registered', 'Checked in']
    if day:
        sheet.append(['Meal date', day.isoformat()])
        headings += ['Present', 'Breakfast', 'Lunch', 'Dinner']
    sheet.append(headings)
    header = sheet.max_row
    for i, row in enumerate(rows, 1):
        sheet.append([i, row['name'], row['number'], *status_text(row)] + (['']*4 if day else []))
        # Names and identifiers are literal text, never spreadsheet formulas.
        for cell in sheet[sheet.max_row][1:3]:
            cell.data_type = 's'
    for cell in sheet[header]:
        cell.fill = PatternFill('solid', fgColor='103E30')
        cell.font = Font(color='FFFFFF', bold=True)
    for i, width in enumerate([8, 38, 32, 16, 16, 14, 14, 14, 14][:len(headings)], 1):
        sheet.column_dimensions[get_column_letter(i)].width = width
    sheet.freeze_panes = f'A{header+1}'
    sheet.auto_filter.ref = f'A{header}:{get_column_letter(len(headings))}{sheet.max_row}'
    sheet.print_title_rows = f'1:{header}'
    sheet.sheet_properties.pageSetUpPr.fitToPage = True
    sheet.page_setup.orientation = 'landscape'
    sheet.page_setup.fitToWidth = 1
    sheet.page_setup.fitToHeight = 0
    for cell in sheet[1]:
        cell.font = Font(bold=True, color='103E30')
        if isinstance(cell.value, str):
            cell.data_type = 's'
    for cell in sheet[2]:
        if isinstance(cell.value, str):
            cell.data_type = 's'
    output = io.BytesIO()
    book.save(output)
    return output.getvalue()


class ArrivalMonitorView(OperationsBaseView):
    def get(self, request):
        require_campsite_staff(request.user)
        # Same read authority as the existing check-in directory.
        require_checkin_storage()
        edition = _edition_from_request(request)
        if not edition:
            return Response(dict(rows=[], classes=[], houses=[], totals=summarize([]), generated_at=snapshot_time()))
        directory, _ = checkin_directory(edition)
        can_classes = request.user.has_perm('dic.manage_dic_classes')
        can_houses = request.user.has_perm('dic.view_houseallocation')
        classes = dict(AcademicClass.objects.filter(edition=edition, active=True).values_list('pk','name')) if can_classes else {}
        assignments = {str(pid): cid for pid,cid in AcademicAssignment.objects.filter(
            edition=edition, academic_class_id__in=classes).values_list('participant_id','academic_class_id')} if classes else {}
        houses = list(House.objects.filter(edition=edition).values_list('name', flat=True)) if can_houses else []
        rows = [dict(participant_id=r['participant_id'], name=r['name'], number=r['participant_number'],
                     registered=bool(r['eligibility']['eligible']), checked_in=bool(r['check_in']),
                     registration_note=r['eligibility']['label'], registration_number=r['registration_number'],
                     academic_class=classes.get(assignments.get(r['participant_id'])),
                     house=r['house'] if can_houses else None) for r in directory]
        return Response(dict(rows=rows, totals=summarize(rows),
            classes=[dict(name=name, **summarize([r for r in rows if r['academic_class']==name])) for name in classes.values()],
            houses=[dict(name=name, **summarize([r for r in rows if r['house']==name])) for name in houses],
            generated_at=snapshot_time()))
