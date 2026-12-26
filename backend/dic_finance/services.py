"""Authoritative Finance calculations and permission-checked, audited commands."""
from datetime import date
from uuid import UUID
from collections.abc import Mapping
from contextlib import contextmanager
from hashlib import sha256
import json
from decimal import Decimal, InvalidOperation
from zoneinfo import ZoneInfo
from django.utils import timezone
from django.db import connection, transaction
from django.db.models import Q, Sum, Prefetch
from rest_framework.exceptions import PermissionDenied, ValidationError
from dic.models import CampEdition, PaymentAttempt, DICAdminAuditEvent, RegistrationOrder, RegistrationOrderPriceItem
from dic.registration_scope import lifecycle_orders, LABELS
from dic.payment_views import _revision_is_valid_at_payment
from .models import Category, Entry, BudgetRevision, Reconciliation, ManualRevision


def require(actor, action=None):
    if not (actor.is_authenticated and actor.is_active and actor.is_staff
            and actor.has_perm('dic.can_view_dic_operations') and actor.has_perm('dic.can_view_dic_finance')):
        raise PermissionDenied('Active Finance staff permission is required.')
    if action and not actor.has_perm(f'dic_finance.can_{action}_finance'):
        raise PermissionDenied('This finance action requires additional permission.')


def money(value):
    try:
        amount = Decimal(str(value))
        if not amount.is_finite() or amount <= 0 or amount * 100 != (amount * 100).to_integral_value() or amount > Decimal('9999999999.99'):
            raise ValueError
        return int(amount * 100)
    except (ValueError, InvalidOperation):
        raise ValidationError('Enter a positive NGN amount with at most two decimal places.')


def audit(actor, action, target, **details):
    DICAdminAuditEvent.objects.create(actor=actor, action='finance_' + action,
        target_type=target.__class__.__name__, target_id=str(target.pk), details=details)


def financial_totals(payments, records, budgets, edition_actual):
    income=sum(e['amount_kobo'] for e in records if e['kind']=='income' and e['status']=='approved' and not e.get('is_deleted'))
    expense=sum(e['amount_kobo'] for e in records if e['kind']=='expense' and e['status']=='paid' and not e.get('is_deleted'))
    revenue=sum(p['verified_kobo'] for p in payments)
    budget=sum(b['amount_kobo'] for b in budgets)
    gross=sum(p.get('gross_verified_kobo',p['verified_kobo']) for p in payments)
    adjustments=sum(p.get('adjustment_kobo',0) for p in payments)
    net = revenue + income - expense
    return dict(registration_revenue_kobo=revenue,other_income_kobo=income,expenditure_kobo=expense,
        total_income_kobo=revenue+income,available_balance_kobo=net,opening_balance_kobo=0,closing_balance_kobo=net,
        gross_verified_collections_kobo=gross,recorded_adjustments_kobo=adjustments,
        net_verified_collections_kobo=revenue,
        available_operating_balance_kobo=None,
        approved_budget_kobo=budget,remaining_budget_kobo=budget-edition_actual,net_position_kobo=net,
        approved_unpaid_kobo=sum(e['amount_kobo'] for e in records if e['kind']=='expense' and e['status']=='approved' and not e.get('is_deleted')),
        pending_attempts=sum(p['status'] in ['pending','initializing','init_unknown','verify_pending'] for p in payments),
        failed_attempts=sum(p['status']=='failed' for p in payments),exceptions=sum(bool(p['exception']) for p in payments))


def payment_reason(attempt, allow_refunded=False):
    """Financial evidence excludes participant source-review policy."""
    from dic.settlement_evidence import settlement_reason
    return settlement_reason(attempt, allow_refunded=allow_refunded,
                             timing_check=_revision_is_valid_at_payment)


def registration_rows(edition, filters, *, report_timezone=None, order_ids=None, minimal=False):
    attempts = PaymentAttempt.objects.filter(order__edition=edition).select_related('order__current_price_revision').only(
        'id','order_id','price_revision_id','reference','provider_mode','amount_kobo','currency','status',
        'provider_transaction_id','provider_status','provider_reported_amount_kobo','provider_reported_currency',
        'created_at','verified_at','provider_paid_at',
        'order__id','order__public_id','order__registration_basis','order__payment_status','order__status',
        'order__current_price_revision_id',
        'order__current_price_revision__id','order__current_price_revision__order_id',
        'order__current_price_revision__accepted_at','order__current_price_revision__early_bird_cutoff_at',
        'order__current_price_revision__total_amount_ngn'
    ).order_by('created_at','pk').prefetch_related(Prefetch('order__current_price_revision__items',
        queryset=RegistrationOrderPriceItem.objects.only('id','revision_id','price_type','early_bird_fee_snapshot_ngn')))
    if order_ids is not None:
        attempts = attempts.filter(order_id__in=order_ids)
    if filters.get('category'):
        attempts = attempts.filter(order__items__category_id=filters['category']).distinct()
    # Receipt dates use provider completion time; unresolved attempts use creation date.
    states = {} if minimal else dict(lifecycle_orders(RegistrationOrder.objects.filter(edition_id=edition.pk)).values_list('pk', 'registration_lifecycle'))
    rows, seen_orders, seen_provider = [], set(), set()
    attempts = list(attempts)
    review_orders = {attempt.order_id for attempt in attempts if attempt.status in ('reconcile','amount_mismatch','duplicate_success')}
    notes, histories = {}, {}
    note_query = Reconciliation.objects.filter(edition=edition).order_by('created_at','pk')
    if minimal:
        note_query=note_query.only('attempt_id','outcome','provider_amount_kobo')
    for note in note_query:
        notes[note.attempt_id] = note
        history=dict(outcome=note.outcome,amount_kobo=note.provider_amount_kobo)
        if not minimal:
            history.update(reference=note.reference,evidence=note.evidence,reason=note.reason,
                           actor_id=note.actor_id,date=note.created_at.isoformat())
        histories.setdefault(note.attempt_id,[]).append(history)
    for attempt in attempts:
        stamp = attempt.provider_paid_at or attempt.created_at
        day = timezone.localtime(stamp, ZoneInfo(report_timezone)).date() if report_timezone else stamp.date()
        reason = payment_reason(attempt)
        note = notes.get(attempt.pk)
        if attempt.order_id in review_orders: reason = reason or 'reconciliation_review'
        adjustment = 0
        documented_adjustments = sum(n['amount_kobo'] for n in histories.get(attempt.pk,[]) if n['outcome'] in ['refund','reversal'])
        if documented_adjustments:
            # Explicit documented partial/full refunds reduce a verified original charge.
            # A refunded order without trusted original evidence still contributes nothing.
            if not payment_reason(attempt,allow_refunded=True) and attempt.order_id not in review_orders:
                reason=''; adjustment=documented_adjustments
        if note and note.outcome=='exception': reason='exception'
        if not reason and (attempt.order_id in seen_orders or attempt.provider_transaction_id in seen_provider): reason = 'duplicate_receipt'
        gross = 0 if reason else attempt.amount_kobo
        received = max(0,gross-adjustment)
        if gross:
            seen_orders.add(attempt.order_id); seen_provider.add(attempt.provider_transaction_id)
        exception = (reason if attempt.status in ['successful','reconcile','amount_mismatch','duplicate_success'] else '') or ('refund_or_reversal' if documented_adjustments else '') or (note.outcome if note and note.outcome=='exception' else '')
        if minimal:
            if filters:
                raise ValueError('The summary-only receipt projection is unfiltered.')
            rows.append(dict(date=day.isoformat(),verified_kobo=received,gross_verified_kobo=gross,
                adjustment_kobo=adjustment if gross else 0,status=attempt.status,exception=exception))
            continue
        row = dict(id=str(attempt.pk), reference=attempt.reference, order=str(attempt.order.public_id),
            date=day.isoformat(), status=attempt.status, provider_mode=attempt.provider_mode,
            registration_lifecycle=states[attempt.order_id],
            registration_state=LABELS[states[attempt.order_id]],
            payment_status=attempt.order.payment_status,
            amount_kobo=attempt.amount_kobo, provider_amount_kobo=attempt.provider_reported_amount_kobo,
            provider_transaction_id=attempt.provider_transaction_id, verified_kobo=received,gross_verified_kobo=gross,
            adjustment_kobo=adjustment if gross else 0,
            excluded_reason=reason,
            exception=exception, reconciliation=note.outcome if note else '', evidence=note.evidence if note else '')
        row['reconciliation_history'] = histories.get(attempt.pk,[])
        # Determine duplicate receipts on the complete candidate stream first.
        # Filtering earlier would allow the same verified order to count once
        # before the date range and a second time inside the date range.
        if filters.get('date_from') and day < date.fromisoformat(filters['date_from']): continue
        if filters.get('date_to') and day > date.fromisoformat(filters['date_to']): continue
        if filters.get('status') and row['status'] != filters['status']: continue
        if filters.get('payment_status') and row['payment_status'] != filters['payment_status']: continue
        if filters.get('q') and filters['q'].lower() not in (row['reference'] + row['order']).lower(): continue
        rows.append(row)
    return rows


SOURCE_CATEGORIES = {'donation': 'Donation', 'sponsorship': 'Sponsorship', 'other': 'Other income'}
MANUAL_ACTIONS = {'record_income', 'record_expenses', 'edit_manual', 'delete_manual', 'finalize_legacy'}
EDITABLE_STATUSES = {'draft', 'submitted', 'approved', 'paid'}
FINANCE_ACTIONS = ('view_details', 'record_income', 'submit_expense', 'approve', 'confirm_payment',
                   'manage_budget', 'reconcile', 'export')


def action_permissions(actor):
    """Final recording does not grant an old draft-only role authority over cash."""
    perms = {name: actor.has_perm(f'dic_finance.can_{name}_finance') for name in FINANCE_ACTIONS}
    perms['record_final_income'] = all(perms[k] for k in ('view_details', 'record_income', 'approve'))
    perms['record_final_expenses'] = all(perms[k] for k in ('view_details', 'submit_expense', 'confirm_payment'))
    perms['edit_manual_income'] = perms['record_final_income'] and perms['reconcile']
    perms['edit_manual_expenses'] = perms['record_final_expenses'] and perms['reconcile']
    return perms


def require_manual(actor, kind, *, correcting=False):
    require(actor, 'view_details')
    if kind == 'income':
        require(actor, 'record_income')
        require(actor, 'approve')
    elif kind == 'expense':
        require(actor, 'submit_expense')
        require(actor, 'confirm_payment')
    else:
        raise ValidationError('Choose income or expense.')
    if correcting:
        require(actor, 'reconcile')


def finance_storage_ready():
    """Read-only schema probe; no fake, automatic or implicit migrations."""
    models = [Category, Entry, BudgetRevision, Reconciliation, ManualRevision]
    with connection.cursor() as cursor:
        tables = set(connection.introspection.table_names(cursor))
        if any(m._meta.db_table not in tables for m in models):
            return False
        # A partially applied or older schema must not yield misleading zero balances.
        for model in (Entry, ManualRevision):
            columns = {c.name for c in connection.introspection.get_table_description(cursor, model._meta.db_table)}
            if not {f.column for f in model._meta.local_fields} <= columns:
                return False
    return True


@contextmanager
def _consistent_read():
    """One PostgreSQL point-in-time ledger read, without locks or writes.

    Existing surrounding transactions (including tests) retain their owner's
    isolation policy. Normal Operations requests have no outer transaction.
    """
    if connection.vendor=='postgresql' and not connection.in_atomic_block:
        with transaction.atomic():
            with connection.cursor() as cursor:
                cursor.execute('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY')
            yield
    else:
        yield


def finance_summary(edition):
    """The all-time ledger totals; use in permission-gated summary-only reads."""
    with _consistent_read():
        return _finance_summary(edition)


def _finance_summary(edition):
    payments = registration_rows(edition, {}, report_timezone='Africa/Lagos',minimal=True)
    entries = Entry.objects.filter(edition=edition, deleted_at__isnull=True).order_by()
    grouped = entries.values('category__kind', 'status').annotate(amount_kobo=Sum('amount_kobo'))
    amounts = [dict(kind=row['category__kind'], status=row['status'], amount_kobo=row['amount_kobo'])
               for row in grouped]
    budget_by_category = dict(BudgetRevision.objects.filter(edition=edition).order_by('created_at','pk')
                              .values_list('category_id','amount_kobo'))
    edition_actual = sum(row['amount_kobo'] for row in amounts if row['kind']=='expense' and row['status']=='paid')
    return financial_totals(payments, amounts, [dict(amount_kobo=v) for v in budget_by_category.values()], edition_actual)


def finance_period_summary(edition, filters):
    """Report preview without fetching private records or building full lists."""
    with _consistent_read():
        payments = registration_rows(edition, {}, report_timezone='Africa/Lagos',minimal=True)
        entries = Entry.objects.filter(edition=edition, deleted_at__isnull=True).order_by()
        grouped = entries.values('date','category__kind','status').annotate(amount_kobo=Sum('amount_kobo'))
        amounts = [dict(date=row['date'].isoformat(),kind=row['category__kind'],status=row['status'],
                        amount_kobo=row['amount_kobo']) for row in grouped]
        budget_by_category = dict(BudgetRevision.objects.filter(edition=edition).order_by('created_at','pk')
                                  .values_list('category_id','amount_kobo'))
        actual = sum(row['amount_kobo'] for row in amounts if row['kind']=='expense' and row['status']=='paid')
        return _period_summary(payments, amounts, [dict(amount_kobo=v) for v in budget_by_category.values()], actual, filters)


def finance_summary_if_ready(edition):
    return finance_summary(edition) if finance_storage_ready() else None


def _income_source(entry):
    if entry.source_category:
        return entry.source_category
    # Historical categories and titles are retained verbatim. The new simple
    # source selector presents a stable code without rewriting those rows.
    name = entry.category.name.strip().lower()
    return name if name in ('donation', 'sponsorship') else 'other'


def _entry_values(entry):
    return dict(id=str(entry.pk), kind=entry.category.kind, category_id=entry.category_id,
        category=entry.category.name, source_category=_income_source(entry) if entry.category.kind=='income' else '',
        title=entry.title, description=entry.description, amount_kobo=entry.amount_kobo, currency=entry.currency,
        date=entry.date.isoformat(), payee=entry.payee, method=entry.method, reference=entry.reference,
        evidence=entry.evidence, status=entry.status, responsible=entry.responsible,
        funding_income_id=str(entry.funding_income_id) if entry.funding_income_id else None,
        deleted_at=entry.deleted_at.isoformat() if entry.deleted_at else None,
        is_deleted=entry.deleted_at is not None, deleted_by=str(entry.deleted_by_id) if entry.deleted_by_id else None,
        version=entry.version, manual_final=entry.recording_request_id is not None, has_receipt=bool(entry.receipt_type), created_at=entry.created_at.isoformat(),
        updated_at=entry.updated_at.isoformat())


def _eligible_income(record):
    return record['kind']=='income' and record['status']=='approved' and not record['is_deleted']


def _eligible_expense(record):
    return record['kind']=='expense' and record['status']=='paid' and not record['is_deleted']


def _within_dates(row, filters):
    return (not filters.get('date_from') or row['date'] >= filters['date_from']) and (
        not filters.get('date_to') or row['date'] <= filters['date_to'])


def _matches_search(row, query, fields):
    return not query or query.casefold() in ' '.join(str(row.get(key) or '') for key in fields).casefold()


def _period_summary(payments, entries, budgets, actual, filters):
    # Date filters affect report periods, not the recognition of a charge.
    # Refund/reversal evidence remains attributed to the original verified charge
    # (the restated receipt basis already used by Finance), not an invented bank date.
    period_payments = [row for row in payments if _within_dates(row, filters)]
    period_entries = [row for row in entries if _within_dates(row, filters)]
    summary = financial_totals(period_payments, period_entries, budgets, actual)
    if filters.get('date_from'):
        cutoff = filters['date_from']
        opening = financial_totals([row for row in payments if row['date'] < cutoff],
                                   [row for row in entries if row['date'] < cutoff], (), 0)['net_position_kobo']
    else:
        opening = 0
    summary['opening_balance_kobo'] = opening
    summary['closing_balance_kobo'] = opening + summary['net_position_kobo']
    summary['available_balance_kobo'] = summary['closing_balance_kobo']
    return summary


def snapshot(edition, filters, *, for_report=False):
    with _consistent_read():
        return _snapshot(edition,filters,for_report=for_report)


def _snapshot(edition, filters, *, for_report=False):
    # One canonical set of verified receipts and manual entries. Report periods,
    # list filters, allocation balances and totals all derive from the same sets.
    # Receipt blobs are explicitly deferred and not accessed.
    all_payments = registration_rows(edition, {}, report_timezone='Africa/Lagos')
    entries = Entry.objects.filter(edition=edition).defer('receipt').select_related(
        'category','created_by','approved_by').order_by('-date','-created_at','-pk')
    all_records = []
    for entry in entries:
        record = _entry_values(entry)
        record.update(recorded_by=entry.created_by.get_username(),
                      approved_by=entry.approved_by.get_username() if entry.approved_by else '')
        all_records.append(record)
    # Immutable create_simple audit proof distinguishes historical shortcut
    # drafts from the original formal maker/checker workflow, even if a
    # manually selected reference happens to resemble a shortcut reference.
    legacy_candidates = [row['id'] for row in all_records if not row['manual_final']
                         and row['reference'].startswith('manual-')]
    legacy_proven = set()
    legacy_finalized = set()
    if legacy_candidates:
        for action, target_id in DICAdminAuditEvent.objects.filter(target_type='Entry',
                target_id__in=legacy_candidates,action__in=['finance_create_simple','finance_finalize_legacy']
                ).values_list('action','target_id'):
            if action=='finance_create_simple':
                legacy_proven.add(target_id)
            else:
                legacy_finalized.add(target_id)
    for row in all_records:
        row['legacy_simple'] = row['id'] in legacy_proven
        row['manual_final'] = row['manual_final'] or row['id'] in legacy_finalized
    by_id = {row['id']: row for row in all_records}
    approved_income = {row['id']:row for row in all_records if _eligible_income(row)}
    allocated = dict.fromkeys(approved_income, 0)
    before = dict.fromkeys(approved_income, 0)
    in_period = dict.fromkeys(approved_income, 0)
    through = dict.fromkeys(approved_income, 0)
    for row in all_records:
        source_id = row['funding_income_id']
        source = by_id.get(source_id)
        row['funding_income_label'] = f"{source['title']} · {source['reference']}" if source else ''
        if _eligible_expense(row) and source_id in allocated:
            amount = row['amount_kobo']
            allocated[source_id] += amount
            if filters.get('date_from') and row['date'] < filters['date_from']:
                before[source_id] += amount
            if _within_dates(row, filters):
                in_period[source_id] += amount
            if not filters.get('date_to') or row['date'] <= filters['date_to']:
                through[source_id] += amount
    income_sources = []
    for key, row in approved_income.items():
        row['allocated_kobo'] = allocated[key]
        row['remaining_kobo'] = row['amount_kobo'] - allocated[key]
        if not for_report or _within_dates(row, filters) or in_period[key]:
            allocated_value = through[key] if for_report else allocated[key]
            income_sources.append(dict(id=key,title=row['title'],reference=row['reference'],date=row['date'],
                source_category=row['source_category'],payee=row['payee'],amount_kobo=row['amount_kobo'],
                allocated_kobo=allocated_value,remaining_kobo=row['amount_kobo']-allocated_value,
                allocated_before_kobo=before[key],allocated_in_period_kobo=in_period[key]))
    # Search/category/status affect only transaction lists, never the report
    # totals; an optional ordered date range applies to the ledger summary.
    payments = [row for row in all_payments if _within_dates(row, filters)]
    if filters.get('category'):
        order_ids = set(str(x) for x in RegistrationOrder.objects.filter(edition=edition,
            items__category_id=filters['category']).values_list('public_id', flat=True))
        payments = [row for row in payments if row['order'] in order_ids]
    payments = [row for row in payments if (not filters.get('status') or row['status']==filters['status'])
        and (not filters.get('payment_status') or row['payment_status']==filters['payment_status'])
        and _matches_search(row, filters.get('q'), ('reference','order'))]
    records = [row for row in all_records if _within_dates(row, filters)
        and (not filters.get('status') or row['status']==filters['status'])
        and (not filters.get('finance_category') or str(row['category_id'])==str(filters['finance_category']))
        and _matches_search(row, filters.get('q'), ('title','reference','payee','description','category','funding_income_label'))]

    budgets = {}
    history = []
    for rev in BudgetRevision.objects.filter(edition=edition).select_related('category','approved_by').order_by('created_at','pk'):
        item = dict(id=rev.pk,category_id=rev.category_id,category=rev.category.name,amount_kobo=rev.amount_kobo,
            reason=rev.reason,approved_by=rev.approved_by.get_username(),date=rev.created_at.isoformat())
        history.append(item); budgets[rev.category_id] = item.copy()
    categories = list(Category.objects.filter(edition=edition).values('id','name','kind','active'))
    for category in categories:
        if category['kind']=='expense':
            budgets.setdefault(category['id'],dict(category_id=category['id'],category=category['name'],
                amount_kobo=0,reason='No approved allocation'))
    actual_by_category = {}
    for row in all_records:
        if _eligible_expense(row):
            key = row['category_id']
            actual_by_category[key] = actual_by_category.get(key,0) + row['amount_kobo']
    actual = sum(actual_by_category.values())
    for item in budgets.values():
        used = actual_by_category.get(item['category_id'], 0)
        item.update(actual_kobo=used,remaining_kobo=item['amount_kobo']-used,
            utilisation_percent=round(used*100/item['amount_kobo'],2) if item['amount_kobo'] else None,
            over_budget=used>item['amount_kobo'])
    summary = _period_summary(all_payments, all_records, list(budgets.values()), actual, filters)
    manual_rows = [row for row in records if not row['is_deleted']]
    # Original booking / attempt details remain read-only, and a non-received
    # attempt is not presented as money in the combined history.
    registration_transactions = [dict(row,kind='registration',title='Online registration',
        amount_kobo=row['verified_kobo'],attempt_amount_kobo=row['amount_kobo'],can_edit=False,can_delete=False) for row in payments]
    transactions = manual_rows + registration_transactions
    if filters.get('kind') not in (None,'','all'):
        transactions = [row for row in transactions if row['kind']==filters['kind']]
    transactions.sort(key=lambda row:(row['date'],row.get('created_at',''),row['id']),reverse=True)
    return dict(payments=payments,entries=records,transactions=transactions,income_sources=income_sources,
        budgets=list(budgets.values()),budget_history=history,summary=summary,categories=categories)


def _text(value, label, limit, *, required=False):
    if value is None and not required:
        value = ''
    if not isinstance(value,str) or len(value.strip())>limit or (required and not value.strip()):
        raise ValidationError(f'Enter {label} (up to {limit} characters).')
    # PostgreSQL text cannot contain a NUL, and unpaired UTF-16 surrogates
    # cannot be encoded into its UTF-8 text storage. Reject before saving.
    if '\x00' in value or any(0xD800 <= ord(char) <= 0xDFFF for char in value):
        raise ValidationError(f'Enter valid text for {label}.')
    return value.strip()


def _day(value):
    if not isinstance(value,str):
        raise ValidationError('Enter a valid transaction date.')
    try:
        parsed = date.fromisoformat(value)
        # Accept the same unambiguous YYYY-MM-DD value as the date control.
        # Python also accepts ISO week dates and compact dates; these are not
        # transaction dates the portal can display/edit consistently.
        if value != parsed.isoformat():
            raise ValueError('Non-canonical date')
        return parsed
    except (ValueError,TypeError):
        raise ValidationError('Enter a valid transaction date (YYYY-MM-DD).')


def _uuid(value, message, *, optional=False, version=None):
    if optional and value in (None,''):
        return None
    try:
        token = UUID(str(value))
        if version and token.version != version:
            raise ValueError
        return token
    except (ValueError,TypeError,AttributeError):
        raise ValidationError(message)


def _source_code(value):
    if not isinstance(value,str) or value not in SOURCE_CATEGORIES:
        raise ValidationError('Choose donation, sponsorship or other income.')
    return value


def _internal_category(edition, kind, source=''):
    name = SOURCE_CATEGORIES[source] if kind=='income' else 'General manual expenses'
    category,_ = Category.objects.get_or_create(edition=edition,kind=kind,name=name)
    if not category.active:
        raise ValidationError('Recording is disabled for this category.')
    return category


def _funding(edition, source_id):
    if source_id is None:
        return None
    source=Entry.objects.filter(pk=source_id,edition=edition,category__kind='income',status='approved',
        deleted_at__isnull=True).select_related('category').first()
    if not source:
        raise ValidationError('Choose a recorded, active income from this camp edition, or use general camp funds.')
    return source


def _linked_total(edition, source_id, exclude_id=None):
    rows=Entry.objects.filter(edition=edition,funding_income_id=source_id,category__kind='expense',
        status='paid',deleted_at__isnull=True)
    if exclude_id is not None:
        rows=rows.exclude(pk=exclude_id)
    return rows.aggregate(total=Sum('amount_kobo'))['total'] or 0


def _has_active_links(source):
    return Entry.objects.filter(funding_income=source,deleted_at__isnull=True).exclude(
        status__in=['rejected','cancelled','reversed']).exists()


def _check_funding_date(funding, dates):
    if funding and any(_day(str(day)) < funding.date for day in dates):
        raise ValidationError('A linked expense date cannot precede the income received date. Use general funds or choose another income.')


def _check_capacity(edition, source, new_total, *, exclude_id=None):
    if source and _linked_total(edition,source.pk,exclude_id)+new_total>source.amount_kobo:
        raise ValidationError('The expenses exceed the remaining amount from this income. Change the amounts or choose general camp funds.')


def _revision(actor, entry, action, before=None, *, audit_action=None):
    after = _entry_values(entry)
    ManualRevision.objects.create(entry=entry,actor=actor,action=action,version=entry.version,
                                  before=before or {},after=after)
    audit(actor,audit_action or 'manual_'+action,entry,edition=entry.edition_id,version=entry.version,status=entry.status,
          amount_kobo=entry.amount_kobo,reference=entry.reference)
    return entry


def _check_request(edition, actor, token, digest, count):
    existing = list(Entry.objects.filter(edition=edition,recording_request_id=token).defer('receipt').order_by('reference'))
    if existing:
        if len(existing)==count and all(row.created_by_id==actor.pk and row.recording_digest==digest for row in existing):
            return existing
        raise ValidationError('This recording request was already used for different data. Start a new request.')
    prefix = f'manual-{token}'
    if Entry.objects.filter(Q(reference__iexact=prefix)|Q(reference__istartswith=prefix+'-'),edition=edition).exists():
        raise ValidationError('This recording reference is already used. Start a new request.')
    return []


def _new_records(edition, actor, data, kind):
    require_manual(actor,kind)
    token = _uuid(data.get('request_id'),'Invalid recording reference. Refresh and retry.',version=4)
    day = _day(data.get('date'))
    if kind=='income':
        source = _source_code(data.get('source_category'))
        funding_id = None
        items=[dict(title=SOURCE_CATEGORIES[source],date=day.isoformat(),amount_kobo=money(data.get('amount')),
                    payee=_text(data.get('payee'),'received-from name',160),
                    description=_text(data.get('description'),'notes',10000))]
    else:
        source = ''
        funding_id = _uuid(data.get('funding_income_id'),'Choose valid funding income.',optional=True)
        submitted = data.get('items')
        if not isinstance(submitted,list) or not 1<=len(submitted)<=50:
            raise ValidationError('Record between 1 and 50 expense items at once.')
        items = []
        for item in submitted:
            if not isinstance(item,Mapping):
                raise ValidationError('Each expense item must include a description and an amount.')
            items.append(dict(title=_text(item.get('title'),'what the expense was for',160,required=True),
                amount_kobo=money(item.get('amount')),date=(_day(item['date']) if item.get('date') else day).isoformat(),
                payee=_text(item.get('payee'),'recipient',160),description=_text(item.get('description'),'notes',10000)))
    digest=sha256(json.dumps(dict(kind=kind,source=source,funding=str(funding_id) if funding_id else None,
        items=items),sort_keys=True,ensure_ascii=False,separators=(',',':')).encode()).hexdigest()
    existing = _check_request(edition,actor,token,digest,len(items))
    if existing:
        return existing
    funding = _funding(edition,funding_id)
    _check_funding_date(funding,[item['date'] for item in items])
    _check_capacity(edition,funding,sum(item['amount_kobo'] for item in items))
    # Validate all values and the full batch before creating even one entry.
    references = [f'manual-{token}' if kind=='income' else f'manual-{token}-{i+1:02d}' for i in range(len(items))]
    # The legacy registration-reference guard is case-insensitive.
    collisions=Q()
    for reference in references:
        collisions |= Q(reference__iexact=reference)|Q(provider_transaction_id__iexact=reference)
    if PaymentAttempt.objects.filter(collisions).exists():
        raise ValidationError('Registration payments cannot be recorded as manual entries.')
    category=_internal_category(edition,kind,source)
    created=[]
    for item,reference in zip(items,references):
        record = Entry.objects.create(edition=edition,category=category,title=item['title'],
            description=item['description'],payee=item['payee'],amount_kobo=item['amount_kobo'],date=_day(item['date']),
            reference=reference,method='Manual recording',status='approved' if kind=='income' else 'paid',
            created_by=actor,source_category=source,funding_income=funding,
            recording_request_id=token,recording_digest=digest)
        created.append(_revision(actor,record,'record'))
    return created


def _require_version(value, target):
    try:
        if isinstance(value,bool) or not isinstance(value,(str,int)) or int(value)!=target.version:
            raise ValueError
    except (TypeError,ValueError):
        raise ValidationError('This entry changed. Refresh before retrying.')


def _correct_manual(edition, actor, data, *, deleting=False):
    target = Entry.objects.select_for_update().select_related('category').get(edition=edition,
        pk=_uuid(data.get('id'),'Choose a valid finance record.'))
    kind=target.category.kind
    require_manual(actor,kind,correcting=True)
    if target.deleted_at or target.status not in EDITABLE_STATUSES:
        raise ValidationError('This historical record cannot be changed.')
    _require_version(data.get('version'),target)
    before=_entry_values(target)
    if deleting:
        if kind=='income' and _has_active_links(target):
            raise ValidationError('This income funds recorded expenses. Reassign the linked expenses to general camp funds or another income before deleting it.')
        target.deleted_at=timezone.now()
        target.deleted_by=actor
        target.status='reversed'
        fields=['deleted_at','deleted_by','status']
    else:
        amount=money(data.get('amount'))
        day=_day(data.get('date'))
        payee=_text(data.get('payee'),'recipient or source name',160)
        description=_text(data.get('description'),'notes',10000)
        if kind=='income':
            source=_source_code(data.get('source_category'))
            if Entry.objects.filter(edition=edition,funding_income=target,category__kind='expense',
                status='paid',deleted_at__isnull=True,date__lt=day).exists():
                raise ValidationError('The new income date follows an allocated expense. Reassign that expense first.')
            if _linked_total(edition,target.pk)>amount:
                raise ValidationError('The new income amount is below its allocated expenses. Reassign those expenses first.')
            previous_source = _income_source(target)
            if source != previous_source:
                target.category=_internal_category(edition,'income',source)
            title = _text(data.get('title',target.title),'income description',160)
            if source != previous_source and title == SOURCE_CATEGORIES[previous_source]:
                title = SOURCE_CATEGORIES[source]
            target.source_category=source
            target.title=title or SOURCE_CATEGORIES[source]
            fields=['category','source_category','title']
        else:
            source_id=_uuid(data.get('funding_income_id'),'Choose valid funding income.',optional=True)
            if source_id and target.status!='paid':
                raise ValidationError('Complete the existing expense approval/payment workflow before allocating funding.')
            funding=_funding(edition,source_id)
            _check_funding_date(funding,[day])
            _check_capacity(edition,funding,amount,exclude_id=target.pk)
            target.funding_income=funding
            target.title=_text(data.get('title'),'what the expense was for',160,required=True)
            fields=['funding_income','title']
        target.amount_kobo,target.date,target.payee,target.description=amount,day,payee,description
        fields += ['amount_kobo','date','payee','description']
    target.version+=1
    target.save(update_fields=fields+['version','updated_at'])
    return [_revision(actor,target,'delete' if deleting else 'edit',before)]


def finalize_legacy_eligible(record):
    return (record.get('legacy_simple') and not record.get('manual_final') and not record.get('is_deleted')
        and record['status'] in ({'draft','submitted'} if record['kind']=='income'
                                else {'draft','submitted','approved'}))


def _finalize_legacy(edition,actor,data):
    target=Entry.objects.select_for_update().select_related('category').get(edition=edition,
        pk=_uuid(data.get('id'),'Choose a valid finance record.'))
    require_manual(actor,target.category.kind,correcting=True)
    if data.get('attested') is not True:
        raise ValidationError('Confirm that the money was actually received or spent before recording it as final.')
    _require_version(data.get('version'),target)
    before=_entry_values(target)
    before['legacy_simple']=target.reference.startswith('manual-') and DICAdminAuditEvent.objects.filter(
        action='finance_create_simple',target_type='Entry',target_id=str(target.pk)).exists()
    before['manual_final']=before['manual_final'] or DICAdminAuditEvent.objects.filter(
        action='finance_finalize_legacy',target_type='Entry',target_id=str(target.pk)).exists()
    if not finalize_legacy_eligible(before):
        raise ValidationError('Only an explicitly attested historical simple-entry draft can use this action.')
    target.status='approved' if target.category.kind=='income' else 'paid'
    target.version+=1
    target.save(update_fields=['status','version','updated_at'])
    # Do not invent provider or receipt evidence. The identified officer's
    # affirmative attestation and exact before/after fields are the audit.
    return [_revision(actor,target,'edit',before,audit_action='finalize_legacy')]


@transaction.atomic
def command(edition, actor, data):
    require(actor)
    if not isinstance(data, Mapping): raise ValidationError('Submit a financial action object.')
    if data.get('currency','NGN')!='NGN': raise ValidationError('Only NGN is supported.')
    # Serialize finance changes per edition, including cross-kind reference checks.
    CampEdition.objects.select_for_update().get(pk=edition.pk)
    action = data.get('action')
    if action == 'record_income':
        return _new_records(edition,actor,data,'income')
    if action == 'record_expenses':
        return _new_records(edition,actor,data,'expense')
    if action in ('edit_manual','delete_manual'):
        return _correct_manual(edition,actor,data,deleting=action=='delete_manual')
    if action=='finalize_legacy':
        return _finalize_legacy(edition,actor,data)
    previous_status = None
    reason = data.get('reason','')
    reason = reason.strip() if isinstance(reason,str) else ''
    if action == 'create_simple':
        reason = 'Manual camp finance entry'
    if not reason: raise ValidationError('A justification is required.')
    if action == 'category':
        require(actor,'manage_budget')
        if data.get('kind') not in ['income','expense']: raise ValidationError('Choose income or expense.')
        name = str(data.get('name','')).strip()
        if not name or len(name)>100: raise ValidationError('Enter a category name (up to 100 characters).')
        target = Category.objects.create(edition=edition,name=name,kind=data['kind'])
    elif action == 'budget':
        require(actor,'manage_budget')
        category = Category.objects.get(pk=data.get('category'),edition=edition,kind='expense',active=True)
        target = BudgetRevision.objects.create(edition=edition,category=category,amount_kobo=money(data.get('amount')),reason=reason,approved_by=actor)
    elif action == 'create_simple':
        kind = data.get('kind')
        if kind not in ('income', 'expense'):
            raise ValidationError('Choose income or expense.')
        require(actor, 'record_income' if kind == 'income' else 'submit_expense')
        try:
            token = UUID(str(data.get('request_id', '')))
            if token.version != 4: raise ValueError
        except (ValueError, AttributeError):
            raise ValidationError('Invalid recording reference. Refresh and retry.')
        reference = f'manual-{token}'
        amount = money(data.get('amount'))
        day = date.fromisoformat(data.get('date', ''))
        title = data.get('title', '')
        if not isinstance(title, str) or len(title.strip()) > 160:
            raise ValidationError('Enter a description of up to 160 characters.')
        title = title.strip()
        if kind == 'expense' and not title:
            raise ValidationError('Describe what the expense was for.')
        title = title or 'Other income'
        existing = Entry.objects.filter(edition=edition, reference__iexact=reference).select_related('category').first()
        if existing:
            if (existing.created_by_id == actor.pk and existing.category.kind == kind
                    and existing.amount_kobo == amount and existing.date == day and existing.title == title):
                return existing
            raise ValidationError('Recording reference already used. Refresh and retry.')
        if PaymentAttempt.objects.filter(Q(reference__iexact=reference)|Q(provider_transaction_id__iexact=reference)).exists():
            raise ValidationError('Registration payments cannot be recorded as manual entries.')
        # An internal classification is not an approved budget allocation.
        category, _ = Category.objects.get_or_create(edition=edition, kind=kind,
            name='General manual income' if kind == 'income' else 'General manual expenses')
        if not category.active:
            raise ValidationError('Manual recording is disabled for this category.')
        target = Entry.objects.create(edition=edition, category=category, title=title,
            method='Not specified', amount_kobo=amount, date=day, reference=reference, created_by=actor)
    elif action == 'create':
        category = Category.objects.get(pk=data.get('category'),edition=edition,active=True)
        require(actor,'record_income' if category.kind=='income' else 'submit_expense')
        reference = str(data.get('reference','')).strip()
        if not reference or len(reference)>100: raise ValidationError('A unique reference is required (maximum 100 characters).')
        if PaymentAttempt.objects.filter(Q(reference__iexact=reference)|Q(provider_transaction_id__iexact=reference)).exists():
            raise ValidationError('Registration payments cannot be recorded as other income or expenses.')
        if Entry.objects.filter(edition=edition,reference__iexact=reference).exists():
            raise ValidationError('This reference is already recorded.')
        title, method = str(data.get('title','')).strip(), str(data.get('method','')).strip()
        if not title or len(title)>160 or not method or len(method)>40: raise ValidationError('Enter a title and payment method within their length limits.')
        target = Entry.objects.create(edition=edition,category=category,title=title,method=method,
            amount_kobo=money(data.get('amount')),date=date.fromisoformat(data.get('date','')),reference=reference,
            description=str(data.get('description',''))[:10000],evidence=str(data.get('evidence',''))[:10000],
            payee=str(data.get('payee',''))[:160],responsible=str(data.get('responsible',''))[:160],created_by=actor)
    elif action == 'reconcile':
        require(actor,'reconcile')
        attempt = PaymentAttempt.objects.get(pk=data.get('attempt'),order__edition=edition)
        outcome = data.get('outcome')
        if outcome not in ['matched','exception','refund','reversal']: raise ValidationError('Invalid reconciliation outcome.')
        evidence, reference = str(data.get('evidence','')).strip(), str(data.get('reference','')).strip()
        if not evidence or not reference or len(reference)>100: raise ValidationError('Evidence and a unique reconciliation reference are required.')
        amount = money(data.get('amount'))
        if outcome=='matched' and (payment_reason(attempt) or amount != attempt.amount_kobo):
            raise ValidationError('Cannot match missing or inconsistent verified settlement evidence.')
        previous_adjustments=sum(Reconciliation.objects.filter(attempt=attempt,outcome__in=['refund','reversal']).values_list('provider_amount_kobo',flat=True))
        if outcome in ['refund','reversal'] and amount + previous_adjustments > attempt.amount_kobo:
            raise ValidationError('Cumulative refunds/reversals cannot exceed the original charge.')
        if outcome in ['refund','reversal'] and payment_reason(attempt,allow_refunded=True):
            raise ValidationError('A refund/reversal requires trusted evidence of the original charge.')
        target = Reconciliation.objects.create(edition=edition,attempt=attempt,outcome=outcome,
            provider_amount_kobo=amount,reference=reference,evidence=evidence,reason=reason,actor=actor)
    else:
        target = Entry.objects.select_for_update().get(pk=data.get('id'),edition=edition)
        previous_status = target.status
        if getattr(target,'deleted_at',None):
            raise ValidationError('This historical record cannot be changed.')
        if (getattr(target,'recording_request_id',None) or
                (isinstance(getattr(target,'reference',None),str) and target.reference.startswith('manual-') and
                 DICAdminAuditEvent.objects.filter(action='finance_finalize_legacy',target_type='Entry',
                                                   target_id=str(target.pk)).exists())):
            raise ValidationError('Use the audited manual-entry correction controls for recorded income or expenses.')
        if int(data.get('version',0)) != target.version: raise ValidationError('This entry changed. Refresh before retrying.')
        transitions = {'submit':('draft','submitted','record_income' if target.category.kind=='income' else 'submit_expense'),
            'approve':('submitted','approved','approve'), 'pay':('approved','paid','confirm_payment')}
        if action == 'receipt':
            require(actor,'record_income' if target.category.kind=='income' else 'submit_expense')
            if target.status!='draft' or target.created_by_id!=actor.pk: raise PermissionDenied('Only the creator may attach a receipt to a draft.')
            upload=data.get('receipt')
            if not hasattr(upload,'read') or not hasattr(upload,'size') or upload.size>2*1024*1024: raise ValidationError('Attach a PDF, PNG or JPEG up to 2 MB.')
            content=upload.read()
            kind='application/pdf' if content.startswith(b'%PDF-') else 'image/png' if content.startswith(b'\x89PNG\r\n\x1a\n') else 'image/jpeg' if content.startswith(b'\xff\xd8\xff') else ''
            if not kind: raise ValidationError('Unsupported receipt file type.')
            target.receipt=content; target.receipt_type=kind
        elif action in transitions:
            before, after, permission = transitions[action]; require(actor,permission)
            if target.status != before or (action=='pay' and target.category.kind!='expense'): raise ValidationError('Invalid workflow transition.')
            if action=='approve':
                if target.created_by_id==actor.pk: raise PermissionDenied('A different official must approve this entry.')
                target.approved_by=actor
            if action=='pay' and ((not target.evidence and not target.receipt_type) or not target.reference): raise ValidationError('Payment evidence is required before confirming expenditure.')
            target.status=after
        elif action in ['reject','cancel','reverse']:
            require(actor,'reconcile' if action=='reverse' else 'approve')
            allowed = ['approved','paid'] if action=='reverse' else ['draft','submitted']
            if target.status not in allowed: raise ValidationError('This action is not allowed for the current status.')
            if action=='reverse' and target.category.kind=='income' and _has_active_links(target):
                raise ValidationError('Reassign the linked expenses before reversing this income.')
            target.status={'reject':'rejected','cancel':'cancelled','reverse':'reversed'}[action]
        else: raise ValidationError('Unknown finance action. Corrections require cancellation/reversal and a new entry.')
        target.version += 1
        target.save(update_fields=['status','approved_by','version','updated_at','receipt','receipt_type'])
    audit(actor,action,target,edition=edition.pk,reason=reason,status=getattr(target,'status',None),
        previous_status=previous_status,amount_kobo=getattr(target,'amount_kobo',getattr(target,'provider_amount_kobo',None)),
        reference=getattr(target,'reference',''),version=getattr(target,'version',None))
    return target
