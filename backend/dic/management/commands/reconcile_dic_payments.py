"""Explicitly invoked maintenance, safe to schedule on approved infrastructure."""
from django.conf import settings
from django.core.management.base import BaseCommand, CommandError
from dic.models import CampEdition
from dic.payment_recovery import candidates, recover_attempts
from dic.academic_automation import assign_unassigned
from dic.payments import PaystackConfigurationError


class Command(BaseCommand):
    help = 'Reverify existing payment references and assign missing DIC 2026 classes; preview by default.'

    def add_arguments(self, parser):
        parser.add_argument('--apply', action='store_true')
        parser.add_argument('--database-name')
        parser.add_argument('--limit', type=int, default=10)
        parser.add_argument('--edition', type=int)
        parser.add_argument('--payments-only', action='store_true')

    def handle(self, *args, **options):
        limit = options['limit']
        if not 1 <= limit <= 20:
            raise CommandError('Limit must be between 1 and 20.')
        if getattr(settings, 'DAWANA_WEBSITE_ONLY', False):
            raise CommandError('DIC is disabled.')
        edition_id = options['edition']
        edition = None
        if edition_id is not None:
            edition = CampEdition.objects.filter(pk=edition_id, is_active=True).first()
            if not edition:
                raise CommandError('Select an active camp edition for scoped reconciliation.')
        query = candidates()
        if edition:
            query = query.filter(order__edition=edition)
        if not options['apply']:
            self.stdout.write(f'Eligible payment references: {query.count()}; no changes made.')
            return
        if options['database_name'] != str(settings.DATABASES['default']['NAME']):
            raise CommandError('Explicit database-name confirmation required.')
        try:
            result = recover_attempts(query, limit=limit, timeout=4, require_configuration=True)
        except PaystackConfigurationError:
            raise CommandError('Payment verification is not configured for this environment.') from None
        if not options['payments_only']:
            if edition is None:
                edition = CampEdition.objects.filter(year=2026, is_active=True).first()
            result['classes_assigned'] = assign_unassigned(edition) if edition else 0
        self.stdout.write(str(result))
