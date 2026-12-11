"""Additional arrivals; no payment, account, ID or allocation writes."""
import unicodedata
from django.db import transaction, connection
from django.utils import timezone
from rest_framework.exceptions import ValidationError, PermissionDenied, NotFound, APIException
from rest_framework.response import Response
from .operations_api import OperationsBaseView, _edition_from_request
from .models import AdditionalCampAttendee, CampEdition, CampCheckIn, DICAdminAuditEvent
from .registration_scope import active_orders
from .models import RegistrationOrderItem

def additional_count(edition):
    if AdditionalCampAttendee._meta.db_table not in connection.introspection.table_names():
        return None
    return AdditionalCampAttendee.objects.filter(edition=edition,voided_at__isnull=True).count()

def registered_arrivals(edition):
    ids = RegistrationOrderItem.objects.filter(order__in=active_orders().filter(edition=edition)).values('participant_id')
    return CampCheckIn.objects.filter(edition=edition,participant_id__in=ids).values('participant_id').distinct().count()

def normalize_name(value):
    if not isinstance(value,str):
        raise ValidationError('Enter a full name.')
    name = ' '.join(unicodedata.normalize('NFKC',value).split())
    if not 1 <= len(name) <= 200 or any(unicodedata.category(c).startswith('C') for c in name):
        raise ValidationError('Enter a valid full name of up to 200 characters.')
    return name,name.casefold()

DEMOGRAPHIC_FIELDS = ('gender', 'age_group', 'attendee_category')

def demographic_values(data, row=None):
    values = {}
    for field in DEMOGRAPHIC_FIELDS:
        value = data.get(field, getattr(row, field, 'unknown'))
        allowed = {key for key, _ in AdditionalCampAttendee._meta.get_field(field).choices}
        if not isinstance(value, str) or value not in allowed:
            raise ValidationError({field: 'Choose a valid option.'})
        values[field] = value
    return values

class HeadcountView(OperationsBaseView):
    def scope(self,request):
        if not request.user.has_perm('dic.can_check_in_dic_participants'):
            raise PermissionDenied('Camp check-in permission required.')
        edition = _edition_from_request(request)
        if not edition:
            raise NotFound('No camp edition configured.')
        if additional_count(edition) is None:
            error = APIException('Additional attendee storage is awaiting setup.')
            error.status_code = 503
            raise error
        return edition

    def get(self,request):
        edition = self.scope(request)
        rows = AdditionalCampAttendee.objects.filter(edition=edition,voided_at__isnull=True).order_by('name','pk')
        checked = registered_arrivals(edition)
        attendees = list(rows.values('id','name','recorded_at',*DEMOGRAPHIC_FIELDS))
        return Response(dict(edition=dict(id=edition.pk,name=edition.name),registered=checked,additional=len(attendees),total=checked+len(attendees),attendees=attendees))

    @transaction.atomic
    def post(self,request):
        edition = self.scope(request)
        CampEdition.objects.select_for_update().get(pk=edition.pk)
        action = request.data.get('action','add')
        if action not in ('add','correct','void'):
            raise ValidationError('Choose a valid action.')
        row = None
        if action != 'add':
            if not request.user.has_perm('dic.can_view_dic_audit'):
                raise PermissionDenied('Supervisor permission required for corrections.')
            row = AdditionalCampAttendee.objects.filter(edition=edition,voided_at__isnull=True,pk=request.data.get('id')).first()
            if not row:
                raise NotFound('Attendee not found.')
        previous = row.name if row else None
        previous_demographics = {field: getattr(row, field) for field in DEMOGRAPHIC_FIELDS} if row else None
        if action == 'void':
            row.voided_at = timezone.now()
            row.save(update_fields=['voided_at'])
        else:
            name,key = normalize_name(request.data.get('name'))
            demographics = demographic_values(request.data, row)
            duplicates = AdditionalCampAttendee.objects.filter(edition=edition,name_key=key,voided_at__isnull=True)
            if row: duplicates = duplicates.exclude(pk=row.pk)
            if duplicates.exists():
                raise ValidationError('This name is already recorded. Review the existing entry before adding another.')
            registered = CampCheckIn.objects.filter(edition=edition,participant__full_name__iexact=name).exists()
            if registered:
                raise ValidationError('A registered camper with this name is already checked in. Review before recording an additional attendee.')
            if row:
                row.name,row.name_key=name,key
                for field, value in demographics.items():
                    setattr(row, field, value)
                row.save(update_fields=['name','name_key',*DEMOGRAPHIC_FIELDS])
            else:
                row=AdditionalCampAttendee.objects.create(edition=edition,name=name,name_key=key,recorded_by=request.user,**demographics)
        DICAdminAuditEvent.objects.create(actor=request.user,action='additional_attendee_'+action,target_type='AdditionalCampAttendee',target_id=str(row.pk),details=dict(edition=edition.pk,previous_name=previous,name=row.name,previous_demographics=previous_demographics,demographics={field: getattr(row, field) for field in DEMOGRAPHIC_FIELDS}))
        return Response(dict(id=row.pk,name=row.name,**{field: getattr(row, field) for field in DEMOGRAPHIC_FIELDS}),status=201 if action=='add' else 200)
