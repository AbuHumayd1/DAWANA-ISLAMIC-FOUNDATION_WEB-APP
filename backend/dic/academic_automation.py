"""DIC 2026 age-based class allocation; no schema changes."""
from datetime import date
import logging
from django.conf import settings
from django.db import transaction, connection
from django.core.exceptions import ValidationError
from .models import AcademicClass, AcademicAssignment, CampEdition
from .registration_age import asserted_adult
from .housing_policy import age_on, age_reference
from .allocation import paid_participants
from .launch_management import save_academic

logger = logging.getLogger(__name__)
CLASS_NAMES = {"Da'wah", "Tahdheeb Lower", "Tahdheeb Upper", "Ta'lim"}


def class_name(participant, edition):
    if edition.year != 2026:
        return None
    try:
        if asserted_adult(participant, age_reference(edition)):
            return "Da'wah"
        age = age_on(participant, edition)
    except ValidationError:
        return None
    return "Da'wah" if age >= 17 else "Tahdheeb Upper" if age >= 14 else "Tahdheeb Lower" if age >= 11 else "Ta'lim" if age >= 0 else None


@transaction.atomic
def assign_unassigned(edition, participant_ids=None, *, actor=None, strict=False, preview=False,
                      expected_count=None):
    """Backfill only verified unassigned campers. Explicit operators get configuration errors."""
    def unavailable(message):
        if strict:
            raise ValidationError(message)
        return 0

    if edition.year != 2026 or getattr(settings, 'DAWANA_WEBSITE_ONLY', False):
        return unavailable('Automatic allocation is available only for active DIC 2026.')
    if not {AcademicClass._meta.db_table, AcademicAssignment._meta.db_table}.issubset(connection.introspection.table_names()):
        return unavailable('Camp Classes storage is not ready.')
    from django.contrib.auth import get_user_model
    if actor is None:
        actor = get_user_model().objects.filter(pk=getattr(settings, 'DIC_AUTOMATION_ACTOR_ID', 0),
            is_active=True, is_staff=True).first()
    if not actor or not actor.is_active or not actor.is_staff or not actor.has_perm('dic.manage_dic_classes'):
        return unavailable('An active staff actor with Camp Classes permission is required.')
    editions = CampEdition.objects.all() if preview else CampEdition.objects.select_for_update()
    edition = editions.get(pk=edition.pk)
    if strict and not edition.is_active:
        return unavailable('Automatic allocation is available only for active DIC 2026.')
    if strict:
        age_reference(edition)
    classes = {c.name: c for c in AcademicClass.objects.filter(edition=edition, active=True)}
    if not CLASS_NAMES.issubset(classes):
        return unavailable("Configure all four active Camp Classes before auto allocation.")
    assigned = AcademicAssignment.objects.filter(edition=edition).values('participant_id')
    participants = paid_participants(edition, participant_ids).exclude(pk__in=assigned)
    if participant_ids is not None:
        participants = participants.filter(pk__in=participant_ids)
    planned = [(participant, name) for participant in participants.order_by('pk')
               if (name := class_name(participant, edition))]
    if preview:
        return len(planned)
    if expected_count is not None and len(planned) != expected_count:
        raise ValidationError('The eligible allocation count changed. Review a new preview before applying.')
    for participant, name in planned:
        save_academic(AcademicAssignment(edition=edition, participant=participant,
            academic_class=classes[name]), actor, reason='Automatic DIC 2026 age-based class assignment.')
    return len(planned)


def assign_order(order):
    """Independent best-effort follow-up after verified settlement."""
    try:
        if order.edition.year == 2026:
            assign_unassigned(order.edition, list(order.items.values_list('participant_id', flat=True)))
    except Exception:
        logger.warning('Automatic class allocation deferred; payment remains unchanged.')
