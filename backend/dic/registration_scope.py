"""Central read-only Operations lifecycle; accounting evidence is independent.

Latest successful audit event wins. Trash takes precedence over Archive.
Restoration follows the existing cleanup policy (restoring also clears Archive).
Expired bookings are archived operationally; cancelled status stays separate.
"""
from django.db.models import Case, When, Value, CharField, Q
from rest_framework.exceptions import PermissionDenied, ValidationError
from .models import RegistrationOrder
from .registration_cleanup import deleted_orders, archived_test_orders
from .order_lifecycle import archive_query

LABELS = {'active': 'Active', 'archived': 'Archived', 'deleted': 'Deleted', 'cancelled': 'Cancelled'}


def _lifecycle_conditions():
    # Membership subqueries keep multi-attempt / multi-participant joins distinct.
    return [
        ('deleted', Q(pk__in=deleted_orders().values('pk'))),
        ('archived', Q(pk__in=archived_test_orders().values('pk')) |
            Q(pk__in=RegistrationOrder.objects.filter(archive_query()).values('pk'))),
        ('cancelled', Q(status='cancelled')),
    ]


def lifecycle_orders(queryset=None):
    if queryset is None:
        queryset = RegistrationOrder.objects.all()
    return queryset.annotate(registration_lifecycle=Case(
        *[When(condition, then=Value(state)) for state, condition in _lifecycle_conditions()],
        default=Value('active'), output_field=CharField()))


def active_orders(queryset=None):
    if queryset is None:
        queryset = RegistrationOrder.objects.all()
    # Avoid repeating a CASE expression in deeply nested operational queries.
    for _, condition in _lifecycle_conditions():
        queryset = queryset.exclude(condition)
    return queryset


def active_order_ids(edition):
    """Resolve one edition's read-only membership before dependent queries.

    PostgreSQL can badly overestimate correlated audit/expiry subqueries when
    nested inside joins, anti-joins, aggregates and another membership query.
    Keep the existing lifecycle predicate as the only authority; materialize
    just primary keys, not personal records, and only for the requested edition.
    """
    return list(active_orders(RegistrationOrder.objects.filter(edition=edition))
                .order_by().values_list('pk', flat=True))


def lifecycle_state(order):
    state = getattr(order, 'registration_lifecycle', None)
    return state or lifecycle_orders().values_list('registration_lifecycle', flat=True).get(pk=order.pk)


def operations_view(params, user):
    view = params.get('view', 'active')
    if view not in ('active', 'history'):
        raise ValidationError({'view': 'Choose active or history.'})
    if view == 'history' and not user.has_perm('dic.can_view_dic_audit'):
        raise PermissionDenied('Administrative history requires audit permission.')
    return view


def operational_eligibility(candidate):
    from .participant_services import eligibility
    order = lifecycle_orders().filter(items__pk=candidate.source_item_id).first()
    if order is None:
        return {'eligible': False, 'code': 'invalid_source'}
    state = order.registration_lifecycle
    if state != 'active':
        return {'eligible': False, 'code': 'registration_' + state}
    return eligibility(candidate)


def batch_operational_eligibility(edition):
    """Load source records once for a read-only edition overview."""
    from collections import defaultdict
    from .models import RegistrationOrderItem
    from django.conf import settings
    from .models import PaymentAttempt
    from .participant_services import CONFLICTED_ATTEMPTS, evaluate_eligibility, settlement_candidates
    orders = lifecycle_orders(RegistrationOrder.objects.filter(edition=edition)).values_list(
        'pk', 'registration_lifecycle')
    states = dict(orders)
    source_rows = RegistrationOrderItem.objects.filter(order__edition=edition).select_related(
        'category', 'order__current_price_revision').prefetch_related(
            'order__current_price_revision__items').order_by('pk')
    sources = {}
    grouped = defaultdict(list)
    for item in source_rows:
        sources[item.pk] = item
        if states.get(item.order_id) not in (None, 'deleted'):
            grouped[item.participant_id].append(item)

    successful = defaultdict(list)
    for attempt in settlement_candidates(getattr(settings, 'PAYSTACK_MODE', None), order__edition=edition):
        successful[attempt.order_id].append(attempt)
    evidence = (successful, set(PaymentAttempt.objects.filter(
        order__edition=edition, status__in=CONFLICTED_ATTEMPTS).values_list('order_id', flat=True)))

    def evaluate(candidate):
        item = sources.get(candidate.source_item_id)
        state = states.get(item.order_id) if item else None
        if state is None:
            return {'eligible': False, 'code': 'invalid_source'}
        if state != 'active':
            return {'eligible': False, 'code': 'registration_' + state}
        return evaluate_eligibility(candidate, item, grouped[item.participant_id], active_order=item.order, evidence=evidence)

    evaluate.states = states
    # The read-only eligibility snapshot already has the authoritative
    # registration rows and lifecycle state. Consumers that enumerate active
    # people can reuse them (ordered by source PK) instead of reloading every
    # participant, order and category through a second lifecycle query.
    evaluate.active_items = tuple(item for item in sources.values()
                                  if states.get(item.order_id) == 'active')
    return evaluate
