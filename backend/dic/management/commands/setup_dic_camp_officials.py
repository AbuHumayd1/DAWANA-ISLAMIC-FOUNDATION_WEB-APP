"""Least-privilege groups for camp officials. Preview by default; never assigns users."""
from django.contrib.auth.models import Group, Permission
from django.core.management.base import BaseCommand, CommandError
from django.db import transaction

OPERATIONS = 'dic.can_view_dic_operations'

GROUP_PERMISSIONS = {
    'DIC Camp Officials': (
        OPERATIONS,
        'dic.view_registrationorder', 'dic.view_participant', 'dic.view_houseallocation',
        'dic.can_check_in_dic_participants', 'dic.can_view_dic_ids',
        'dic.manage_dic_classes', 'dic.view_timetableentry', 'dic.manage_dic_announcements',
    ),
    'DIC Scoring Officials': (
        OPERATIONS, 'dic.view_participant', 'dic.view_houseallocation',
        'dic.can_view_dic_scores', 'dic.can_record_dic_scores',
    ),
    'DIC Competition Hosts': (OPERATIONS, 'dic_competitions.host_event'),
    'DIC Announcement Publishers': (OPERATIONS, 'dic.publish_dic_announcements'),
}


class Command(BaseCommand):
    help = 'Preview or add the camp official groups. Adds missing grants only and never assigns users.'

    def add_arguments(self, parser):
        parser.add_argument('--apply', action='store_true', help='Create the groups and add the listed grants.')

    def handle(self, *args, **options):
        permissions = {}
        for name in sorted({p for wanted in GROUP_PERMISSIONS.values() for p in wanted}):
            app, codename = name.split('.', 1)
            permission = Permission.objects.filter(content_type__app_label=app, codename=codename).first()
            if permission is None:
                raise CommandError(f'Missing permission {name}. Run migrations first. Nothing changed.')
            permissions[name] = permission
        with transaction.atomic():
            for name, wanted in GROUP_PERMISSIONS.items():
                group = Group.objects.filter(name=name).first()
                held = set() if group is None else {
                    f'{p.content_type.app_label}.{p.codename}'
                    for p in group.permissions.select_related('content_type')}
                self.stdout.write(f"{name}: {'existing' if group else 'new'}")
                self.stdout.write('  Add: ' + (', '.join(sorted(set(wanted) - held)) or '(none)'))
                if held - set(wanted):
                    self.stdout.write('  Also held, left unchanged: ' + ', '.join(sorted(held - set(wanted))))
                if options['apply']:
                    group, _ = Group.objects.get_or_create(name=name)
                    group.permissions.add(*(permissions[p] for p in wanted))
        self.stdout.write('Applied. No user was changed.' if options['apply'] else 'Preview only. Nothing was changed.')
