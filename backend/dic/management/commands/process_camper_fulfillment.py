"""Explicit bounded ID drain; housing stays in process_dic_followups."""
from django.conf import settings
from django.core.management.base import BaseCommand, CommandError
from django.db.models import Q
from django.utils import timezone
from dic.fulfillment import enabled, process, retry, recover_order, authority, FulfillmentHold
from dic.models import CamperFulfillmentJob


class Command(BaseCommand):
    help = 'Process default-off ID preparation; never allocates houses or verifies payments.'

    def add_arguments(self, parser):
        parser.add_argument('--database-name', required=True)
        parser.add_argument('--approve-writes', action='store_true')
        parser.add_argument('--edition', type=int, required=True)
        parser.add_argument('--limit', type=int, default=20)
        parser.add_argument('--retry-job', type=int)
        parser.add_argument('--actor', type=int)
        parser.add_argument('--backfill', action='store_true')

    def handle(self, *args, **options):
        if not (enabled() and options['approve_writes']
                and options['database_name'] == str(settings.DATABASES['default']['NAME'])
                and settings.DATABASES['default']['ENGINE'] == 'django.db.backends.postgresql'
                and not settings.DATABASE_ROUTERS and 1 <= options['limit'] <= 100
                and options['edition'] > 0):
            raise CommandError('Enabled rollout, exact PostgreSQL target, edition and explicit write approval required.')
        if options['backfill']:
            if options['retry_job'] or options['actor']:
                raise CommandError('Backfill cannot be combined with a supervised retry.')
            try:
                authority()
            except FulfillmentHold as exc:
                raise CommandError('ID automation authority is unavailable.') from exc
            from dic.registration_scope import active_orders
            from dic.models import DigitalIDIssue, RegistrationOrderItem
            from django.db.models import Exists, OuterRef
            missing = RegistrationOrderItem.objects.filter(order_id=OuterRef('pk')).annotate(
                has_history=Exists(DigitalIDIssue.objects.filter(enrollment__source_item_id=OuterRef('pk')))
            ).filter(has_history=False)
            orders = active_orders().filter(edition_id=options['edition'],
                registration_basis='paid', status='confirmed', payment_status='paid'
            ).annotate(missing_id=Exists(missing)).filter(missing_id=True).exclude(
                camperfulfillmentjob__state__in=['held', 'failed', 'completed', 'processing']
            ).order_by('pk').values_list('pk', flat=True)[:options['limit']]
            counts = {}
            for order_id in list(orders):
                state = recover_order(order_id) or 'deferred'
                counts[state] = counts.get(state, 0) + 1
            self.stdout.write(str(counts))
            return
        if options['retry_job']:
            if not options['actor']:
                raise CommandError('A reviewed ID retry requires an authorized staff actor.')
            from django.contrib.auth import get_user_model
            if not CamperFulfillmentJob.objects.filter(pk=options['retry_job'], order__edition_id=options['edition']).exists():
                raise CommandError('ID job is unavailable in the selected edition.')
            retry(options['retry_job'], get_user_model().objects.get(pk=options['actor']))
            return
        if options['actor']:
            raise CommandError('Actor is accepted only for an explicit reviewed retry.')
        jobs = (CamperFulfillmentJob.objects.filter(state='pending', order__edition_id=options['edition'])
                .filter(Q(retry_at__isnull=True) | Q(retry_at__lte=timezone.now()))
                .order_by('created_at', 'pk').values_list('pk', flat=True)[:options['limit']])
        incomplete = False
        for job_id in list(jobs):
            try:
                process(job_id)
            except Exception:
                incomplete = True
                self.stderr.write('ID processing incomplete; durable pending work retained. Raw error suppressed.')
        if incomplete:
            raise CommandError('ID processing needs review; housing is managed independently.')
