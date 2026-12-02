"""Shared-screen projection: only edition-wide published content, never camper records."""
from django.db import connection
from django.db.models import Q
from django.utils import timezone
from rest_framework.exceptions import PermissionDenied, ValidationError
from rest_framework.response import Response
from .campsite_api import require_campsite_staff
from .operations_api import OperationsBaseView, _edition_from_request
from .timetable_models import TimetableEntry
from .timetable_services import LAGOS
from .models import CampAnnouncement


def programme_projection(rows, now):
    def project(row):
        return dict(id=row.pk, title=row.title or row.description, time_label=row.time_label,
                    location=row.location, certainty=row.certainty)
    current = [project(row) for row in rows if row.start_time and row.end_time
               and row.start_time <= now.time() < row.end_time]
    upcoming = sorted((row for row in rows if row.start_time and row.start_time > now.time()),
                      key=lambda row: (row.start_time, row.pk))
    return dict(current=current, upcoming=[project(row) for row in upcoming[:2]])


class LiveDisplayView(OperationsBaseView):
    def get(self, request):
        require_campsite_staff(request.user)
        if not request.user.has_perm('dic.can_view_dic_scores'):
            raise PermissionDenied('House presentation permission is required.')
        if not request.query_params.get('edition'):
            raise ValidationError('Choose a camp edition.')
        edition = _edition_from_request(request)
        now = timezone.localtime(timezone.now(), LAGOS)
        tables = connection.introspection.table_names()
        programme = None
        if any(request.user.has_perm('dic.' + permission) for permission in (
                'view_timetableentry', 'manage_dic_timetables', 'publish_dic_timetables')):
            if TimetableEntry._meta.db_table in tables:
                rows = list(TimetableEntry.objects.filter(edition=edition, date=now.date(),
                            timetable_type='activities', status='published', audience='all', gender='all')
                            ) if edition.camp_start_date <= now.date() <= edition.camp_end_date else []
                programme = programme_projection(rows, now)
        # Existing announcements are edition-wide camper communications, not necessarily
        # approved for a shared screen. No automatic publication of their bodies.
        announcements = None
        if any(request.user.has_perm('dic.' + permission) for permission in (
                'view_campannouncement', 'manage_dic_announcements', 'publish_dic_announcements')):
            if CampAnnouncement._meta.db_table in tables:
                rows = CampAnnouncement.objects.filter(edition=edition, status='published').filter(
                    Q(starts_at__isnull=True) | Q(starts_at__lte=now)).filter(
                    Q(ends_at__isnull=True) | Q(ends_at__gt=now))[:50]
                announcements = [dict(id=row.pk, title=row.title, body=row.body) for row in rows]
        return Response(dict(edition=dict(id=edition.pk, name=edition.name, year=edition.year,
            camp_start_date=edition.camp_start_date.isoformat(), camp_end_date=edition.camp_end_date.isoformat()),
            programme=programme, announcements=announcements))
