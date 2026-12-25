"""Dry-run by default. No unrelated object or record can be removed."""
from datetime import timedelta
from django.core.management.base import BaseCommand,CommandError
from django.db import transaction
from django.utils import timezone
from dic_gratitude.models import Entry,Asset,Audit
from dic_gratitude.files import storage
from dic_gratitude.access import require_configured

class Command(BaseCommand):
    def add_arguments(self, parser):
        parser.add_argument('--apply',action='store_true')
    def handle(self,*args,**options):
        require_configured()
        now=timezone.now()
        candidates=[]
        for entry in Entry.objects.select_related('competition').iterator():
            expired=(entry.status=='withdrawn' or (entry.status=='draft' and entry.created_at<now-timedelta(days=2)) or
                (entry.submitted_at and entry.submitted_at<now-timedelta(days=entry.competition.retention_days)))
            if expired:candidates.append(entry.pk)
        if not options['apply']:
            self.stdout.write(f'Eligible private entries for purge: {len(candidates)}. No changes.')
            return
        removed=0
        for pk in candidates:
            with transaction.atomic():
                entry=Entry.objects.select_for_update().select_related('competition').filter(pk=pk).first()
                if not entry:continue
                expired=(entry.status=='withdrawn' or (entry.status=='draft' and entry.created_at<now-timedelta(days=2)) or
                    (entry.submitted_at and entry.submitted_at<now-timedelta(days=entry.competition.retention_days)))
                if not expired:continue
                # Keep the DB row when object deletion fails, so an authorised operator can retry.
                for asset in entry.assets.all():
                    try:
                        storage.remove(asset.key)
                        if asset.original_key:storage.remove(asset.original_key)
                    except Exception:raise CommandError('Private object deletion failed; retry maintenance.') from None
                Audit.objects.create(entry=entry,action='purge')
                entry.delete();removed+=1
        self.stdout.write(f'Private entries purged: {removed}.')
