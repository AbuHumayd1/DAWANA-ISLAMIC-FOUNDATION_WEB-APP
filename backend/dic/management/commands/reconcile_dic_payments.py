"""Explicitly invoked maintenance, safe to schedule on approved infrastructure."""
from django.conf import settings
from django.core.management.base import BaseCommand, CommandError
from dic.models import CampEdition
from dic.payment_recovery import candidates, recover_attempts
from dic.academic_automation import assign_unassigned


class Command(BaseCommand):
    help = 'Reverify existing payment references and assign missing DIC 2026 classes; preview by default.'

    def add_arguments(self, parser):
        parser.add_argument('--apply', action='store_true')
        parser.add_argument('--database-name')
        parser.add_argument('--limit', type=int, default=10)

    def handle(self, *args, **options):
        limit = options['limit']
        if not 1 <= limit <= 20:
            raise CommandError('Limit must be between 1 and 20.')
        if getattr(settings, 'DAWANA_WEBSITE_ONLY', False):
            raise CommandError('DIC is disabled.')
        query = candidates()
        if not options['apply']:
            self.stdout.write(f'Eligible payment references: {query.count()}; no changes made.')
            return
        if options['database_name'] != str(settings.DATABASES['default']['NAME']):
            raise CommandError('Explicit database-name confirmation required.')
        result = recover_attempts(query, limit=limit, timeout=4)
        edition = CampEdition.objects.filter(year=2026, is_active=True).first()
        result['classes_assigned'] = assign_unassigned(edition) if edition else 0
        self.stdout.write(str(result))
