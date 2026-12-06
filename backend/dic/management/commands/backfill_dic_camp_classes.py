"""Explicit operator workflow for verified, unassigned DIC 2026 campers."""
from django.conf import settings
from django.contrib.auth import get_user_model
from django.core.exceptions import ValidationError
from django.core.management.base import BaseCommand, CommandError
from dic.academic_automation import assign_unassigned
from dic.models import CampEdition


class Command(BaseCommand):
    help = 'Preview or apply age-based Camp Class allocation for verified, unassigned DIC 2026 campers.'

    def add_arguments(self, parser):
        parser.add_argument('--database-name', required=True)
        parser.add_argument('--edition', type=int, required=True)
        parser.add_argument('--actor', type=int, required=True)
        parser.add_argument('--apply', action='store_true')
        parser.add_argument('--expected-count', type=int)

    def handle(self, *args, **options):
        if options['database_name'] != str(settings.DATABASES['default']['NAME']):
            raise CommandError('Explicit database-name confirmation required.')
        count = options['expected_count']
        if options['apply'] != (count is not None) or (count is not None and count < 0):
            raise CommandError('Applying requires a non-negative expected count from a fresh preview.')
        edition = CampEdition.objects.filter(pk=options['edition'], year=2026, is_active=True).first()
        if not edition:
            raise CommandError('Select the active DIC 2026 edition.')
        actor = get_user_model().objects.filter(pk=options['actor']).first()
        if not actor:
            raise CommandError('A named active Camp Classes staff actor is required.')
        try:
            result = assign_unassigned(edition, actor=actor, strict=True, preview=not options['apply'],
                                       expected_count=count)
        except ValidationError as error:
            raise CommandError(' '.join(error.messages)) from None
        if options['apply']:
            self.stdout.write(f'Assigned Camp Classes: {result}. Existing assignments were left unchanged.')
        else:
            self.stdout.write(f'Eligible unassigned campers: {result}. No changes made.')
