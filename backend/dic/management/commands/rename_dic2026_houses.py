"""Explicit, repeat-safe DIC 2026 label correction; no allocation policy changes."""
from django.core.management.base import BaseCommand, CommandError
from django.db import transaction
from django.utils import timezone
from dic.models import CampEdition, House, DICAdminAuditEvent
from dic.allocation import allocation_configuration_fingerprint
from dic.house_configuration import approved_2026_houses

OLD = {
    'Saʿd ibn Muʿādh': ('Usayd ibn Ḥuḍayr', 'أُسَيْدُ بْنُ حُضَيْرٍ'),
    'Rumayṣāʾ bint Milḥān': ('Umm Sulaym', 'أُمُّ سُلَيْمٍ'),
    'Fāṭimah bint al-Khaṭṭāb': ('Al-Shifāʾ bint ʿAbdullāh', 'الشِّفَاءُ بِنْتُ عَبْدِ اللَّهِ'),
}


class Command(BaseCommand):
    help = 'Review or apply only the three approved DIC 2026 house label changes.'

    def __init__(self, *args, actor=None, **kwargs):
        super().__init__(*args, **kwargs)
        self.actor = actor

    def add_arguments(self, parser):
        parser.add_argument('--apply', action='store_true')

    @transaction.atomic
    def handle(self, *args, **options):
        edition = CampEdition.objects.select_for_update().get(year=2026)
        houses = list(House.objects.select_for_update().filter(edition=edition))
        config = approved_2026_houses()
        if len(houses) != 8 or len(config) != 8:
            raise CommandError('Unexpected house inventory; no changes made.')
        plan = []
        for row in config:
            new = row['name']
            old, old_ar = OLD.get(new, (new, row['arabic_name']))
            matches = [h for h in houses if h.name in (old, new)]
            if len(matches) != 1:
                raise CommandError('Unexpected or conflicting house names.')
            h = matches[0]
            if any(getattr(h, key) != row[key] for key in ('gender','purpose','status','capacity','badge_colour')) or h.capacity != 30:
                raise CommandError('House policy or colour differs from approved inventory.')
            if h.name != new:
                if h.eligibility_notes.count(old_ar) != 1:
                    raise CommandError('Unexpected Arabic label; review before applying.')
                plan.append((h, new, h.eligibility_notes.replace(old_ar, row['arabic_name'], 1)))
        if not plan:
            self.stdout.write('Already renamed; no changes made.')
            return
        before = allocation_configuration_fingerprint(edition)
        if edition.allocation_approved_configuration != before:
            raise CommandError('Existing allocation approval is stale; do not change it.')
        changes = [dict(id=h.pk, old=h.name, new=new) for h,new,_ in plan]
        for item in changes:
            self.stdout.write(str(item))
        if not options['apply']:
            self.stdout.write('Dry run only; no changes made.')
            return
        for h,new,notes in plan:
            House.objects.filter(pk=h.pk, edition=edition).update(name=new, eligibility_notes=notes, updated_at=timezone.now())
        # Preserve the existing approval only for this exact label-only transition.
        # All allocation policy fields, supervisor identity and approval date stay unchanged.
        after = allocation_configuration_fingerprint(edition)
        CampEdition.objects.filter(pk=edition.pk, allocation_approved_configuration=before).update(allocation_approved_configuration=after)
        DICAdminAuditEvent.objects.create(actor=self.actor, action='dic2026_house_labels_renamed',target_type='CampEdition',target_id=str(edition.pk),
            details={'changes':changes,'capacity_per_house':30,'previous_fingerprint':before,'new_fingerprint':after})
        self.stdout.write('House labels updated in place; existing approval preserved.')
