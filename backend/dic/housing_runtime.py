"""Bounded housing-only processing on the existing Render web runtime.

The durable HousingJob queue remains the sole authority. No Paystack requests,
email delivery, identity issuance or new infrastructure are introduced here.
"""
import logging
import threading
import time

from django.conf import settings
from django.contrib.auth import get_user_model
from django.core.exceptions import PermissionDenied
from django.db import connections
from django.db.models import Q
from django.utils import timezone

from .housing_queue import LEASE, claim, discover, process_claim
from .housing_service import permitted, require_automation
from .models import CampEdition, HousingJob

logger = logging.getLogger(__name__)
INTERVAL = 15
DISCOVERY_INTERVAL = 300
LIMIT = 10


def process_housing_cycle(*, discover_missing=False, stopped=None):
    if getattr(settings, 'DAWANA_WEBSITE_ONLY', True) or (stopped is not None and stopped.is_set()):
        return 0
    actor_id = getattr(settings, 'DIC_AUTOMATION_ACTOR_ID', 0)
    if type(actor_id) is not int or actor_id <= 0:
        raise PermissionDenied('Housing automation actor is not configured.')
    actor = get_user_model().objects.filter(pk=actor_id, is_active=True, is_staff=True).first()
    if actor is None:
        raise PermissionDenied('Housing automation actor is not active staff.')
    permitted(actor, 'can_process_housing_queue')
    permitted(actor, 'can_allocate_participants')
    processed = 0
    for edition in CampEdition.objects.filter(is_active=True).order_by('pk'):
        if stopped is not None and stopped.is_set():
            break
        now = timezone.now()
        due = HousingJob.objects.filter(edition=edition).filter(
            Q(state='pending') | Q(state='processing', claimed_at__lt=now - LEASE)
        ).filter(Q(retry_at__isnull=True) | Q(retry_at__lte=now))
        if not discover_missing and not due.exists():
            continue
        # Do not claim jobs when the approved configuration is unavailable.
        require_automation(edition)
        if discover_missing and (stopped is None or not stopped.is_set()):
            discover(edition.pk, actor, LIMIT)
        # Finish any claim already handed off, but leave the rest in the durable
        # queue once Gunicorn signals shutdown.
        while processed < LIMIT and (stopped is None or not stopped.is_set()):
            job = claim(edition.pk, actor)
            if job is None:
                break
            process_claim(*job, actor)
            processed += 1
        if processed >= LIMIT:
            break
    return processed


def run_housing_loop(stopped):
    next_discovery = 0
    next_warning = 0
    while not stopped.is_set():
        now = time.monotonic()
        try:
            do_discover = now >= next_discovery
            process_housing_cycle(discover_missing=do_discover, stopped=stopped)
            if do_discover:
                # A transient startup fault must not defer the first recovery
                # for five minutes. Retry on the next ordinary queue poll.
                next_discovery = now + DISCOVERY_INTERVAL
        except Exception:
            # Never log personal data, payment evidence or connection details.
            if now >= next_warning:
                logger.warning('Automatic housing cycle unavailable; inspect approved configuration and queue.')
                next_warning = now + DISCOVERY_INTERVAL
        finally:
            try:
                connections.close_all()
            except Exception:
                # A transient disconnect must not terminate the housing loop.
                pass
        stopped.wait(INTERVAL)


def start_housing_loop():
    stopped = threading.Event()
    thread = threading.Thread(target=run_housing_loop, args=(stopped,),
                              name='dic-housing-queue', daemon=True)
    thread.start()
    return stopped, thread
