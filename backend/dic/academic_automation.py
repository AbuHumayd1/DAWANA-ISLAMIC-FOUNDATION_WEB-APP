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


def class_name(participant, edition):
    if edition.year != 2026:
        return None
    try:
        if asserted_adult(participant, age_reference(edition)):
            return "Da'wah"
        age = age_on(participant, edition)
    except ValidationError:
        return None
    return "Da'wah" if age >= 16 else "Tahdheeb" if age >= 10 else "Ta'lim" if age >= 5 else None


@transaction.atomic
def assign_unassigned(edition, participant_ids=None, *, actor=None):
    if edition.year != 2026 or getattr(settings, 'DAWANA_WEBSITE_ONLY', False):
        return 0
    if not {AcademicClass._meta.db_table, AcademicAssignment._meta.db_table}.issubset(connection.introspection.table_names()):
        return 0
    from django.contrib.auth import get_user_model
    if actor is None:
        actor = get_user_model().objects.filter(pk=getattr(settings, 'DIC_AUTOMATION_ACTOR_ID', 0),
            is_active=True, is_staff=True).first()
    if not actor or not actor.is_active or not actor.is_staff or not actor.has_perm('dic.manage_dic_classes'):
        return 0
    edition = CampEdition.objects.select_for_update().get(pk=edition.pk)
    classes = {c.name: c for c in AcademicClass.objects.filter(edition=edition, active=True)}
    if not {"Da'wah", "Tahdheeb", "Ta'lim"}.issubset(classes):
        return 0
    assigned = AcademicAssignment.objects.filter(edition=edition).values('participant_id')
    participants = paid_participants(edition, participant_ids).exclude(pk__in=assigned)
    if participant_ids is not None:
        participants = participants.filter(pk__in=participant_ids)
    count = 0
    for participant in participants.order_by('pk'):
        name = class_name(participant, edition)
        if name:
            save_academic(AcademicAssignment(edition=edition, participant=participant,
                academic_class=classes[name]), actor, reason='Automatic DIC 2026 age-based class assignment.')
            count += 1
    return count


def assign_order(order):
    """Independent best-effort follow-up after verified settlement."""
    try:
        if order.edition.year == 2026:
            assign_unassigned(order.edition, list(order.items.values_list('participant_id', flat=True)))
    except Exception:
        logger.warning('Automatic class allocation deferred; payment remains unchanged.')
