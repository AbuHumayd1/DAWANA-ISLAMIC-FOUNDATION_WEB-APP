"""Preview-first conversion of DIC 2026 classes; no registration or payment writes."""
import hashlib
import json
from django.conf import settings
from django.contrib.auth import get_user_model
from django.core.management.base import BaseCommand, CommandError
from django.db import transaction
from dic.models import AcademicClass, AcademicAssignment, CampEdition
from dic.academic_automation import CLASS_NAMES, class_name
from dic.launch_management import save_academic, require_launch_permission
from dic.allocation import paid_participants


class Command(BaseCommand):
    help = "Preview four-class configuration and recommended transfers; apply only a reviewed plan."

    def add_arguments(self, parser):
        parser.add_argument('--database-name', required=True)
        parser.add_argument('--edition', type=int, required=True)
        parser.add_argument('--actor', type=int, required=True)
        parser.add_argument('--apply', action='store_true')
        parser.add_argument('--expected-plan')
        parser.add_argument('--transfer-reviewed', action='store_true')

    @transaction.atomic
    def handle(self, *args, **opts):
        if opts['database_name'] != str(settings.DATABASES['default']['NAME']):
            raise CommandError('Exact database name required.')
        if opts['apply'] != bool(opts['expected_plan']):
            raise CommandError('Apply requires the exact reviewed plan hash.')
        actor = get_user_model().objects.get(pk=opts['actor'])
        require_launch_permission(actor, 'manage_dic_classes')
        edition = CampEdition.objects.select_for_update().get(pk=opts['edition'], year=2026, is_active=True)
        classes = {c.name: c for c in AcademicClass.objects.filter(edition=edition)}
        paid = set(paid_participants(edition).values_list('pk', flat=True))
        assignments = list(AcademicAssignment.objects.filter(edition=edition).select_related(
            'participant', 'academic_class').order_by('pk'))
        transfers = []
        for row in assignments:
            target = class_name(row.participant, edition) if row.participant_id in paid else None
            if target and target != row.academic_class.name:
                transfers.append((row, target))
        plan = dict(missing=sorted(CLASS_NAMES - classes.keys()),
                    inactive=sorted(n for n in CLASS_NAMES if n in classes and not classes[n].active),
                    transfers=[(r.pk, r.academic_class_id, r.updated_at.isoformat(), n) for r,n in transfers],
                    transfer_reviewed=opts['transfer_reviewed'])
        digest = hashlib.sha256(json.dumps(plan, sort_keys=True).encode()).hexdigest()
        self.stdout.write(json.dumps(plan, sort_keys=True))
        self.stdout.write('Plan SHA256: ' + digest)
        if not opts['apply']:
            return
        if digest != opts['expected_plan']:
            raise CommandError('Plan changed; preview again.')
        if plan['inactive']:
            raise CommandError('Review inactive classes before conversion.')
        for name in plan['missing']:
            classes[name] = save_academic(AcademicClass(edition=edition, name=name, active=True),
                                          actor, reason='Approved DIC 2026 four-class configuration.')
        if opts['transfer_reviewed']:
            for row, name in transfers:
                version = row.updated_at.isoformat()
                row.academic_class = classes[name]
                save_academic(row, actor, expected=version,
                              reason='Reviewed DIC 2026 four-class age-policy conversion.')
        legacy = classes.get('Tahdheeb')
        if legacy and legacy.active and not AcademicAssignment.objects.filter(academic_class=legacy).exists():
            version = legacy.updated_at.isoformat()
            legacy.active = False
            save_academic(legacy, actor, expected=version, reason='Retire empty legacy combined class.')
        self.stdout.write('Four-class configuration applied; existing records and history retained.')
