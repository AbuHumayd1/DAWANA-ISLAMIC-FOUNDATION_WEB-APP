"""Exact, owner-gated, non-promoting Render migration for DIC 0049–0050."""
import contextlib
import hashlib
from importlib import import_module
import logging
import os
from pathlib import Path
import re
import sys

from config.integrated_schema_recovery import Stop, identity, require

APPROVAL = 'APPROVE-DAWANA-DIC2026-0050'
PREREQUISITE = ('dic', '0048_studio_carousels')
EXPECTED = (('dic', '0049_registrationticketnumber'),
            ('dic', '0050_four_class_timetable_audiences'))
BLOBS = ('7135ef2989fb14255e8ee59cd07c15dc2e80c0a2',
         'e335f9966ca9f18e6f5db7fa21da5329bf5c30da')
# Fail closed until fresh owner-controlled backup/restore evidence is reviewed.
APPROVED_BACKUP_SHA256 = '3FB530EB6B222E1D88D3B9374D29833D77FAB5DDCA6BF3AE961B57D3583E45ED'
LOCK = (17428041, 50)


def validate_approval(env, settings_module, config):
    require(settings_module == 'config.settings.render', 'RENDER_SETTINGS_REQUIRED')
    require(env.get('RENDER') == 'true', 'RENDER_REQUIRED')
    require(re.fullmatch('[a-f0-9]{40}', env.get('RENDER_GIT_COMMIT', '')),
            'RELEASE_COMMIT_REQUIRED')
    require(env.get('DAWANA_0050_RELEASE_COMMIT') == env['RENDER_GIT_COMMIT'],
            'RELEASE_COMMIT_MISMATCH')
    require(env.get('DAWANA_0050_APPROVAL') == APPROVAL, 'OWNER_APPROVAL_REQUIRED')
    require(re.fullmatch('[a-fA-F0-9]{64}', APPROVED_BACKUP_SHA256),
            'FRESH_BACKUP_NOT_PINNED')
    require(env.get('DAWANA_0050_BACKUP_SHA256') == APPROVED_BACKUP_SHA256,
            'BACKUP_DIGEST_MISMATCH')
    require(env.get('DAWANA_0050_RESTORE_VERIFIED') == 'yes', 'RESTORE_NOT_VERIFIED')
    require(config.get('NAME') == 'dawana_db' and config.get('USER') == 'dawana_db_user'
            and str(config.get('PORT') or '5432') == '5432', 'DATABASE_IDENTITY_MISMATCH')
    return dict(database='dawana_db', role='dawana_db_user', cluster_id='7705861322388955175',
                host=str(config.get('HOST') or ''), port='5432')


def verify_plan(plan):
    from django.db.migrations.operations.models import CreateModel
    from django.db.migrations.operations.fields import AlterField
    require(tuple((m.app_label, m.name) for m, _ in plan) == EXPECTED
            and all(not backwards for _, backwards in plan), 'UNEXPECTED_PENDING_PLAN')
    for (migration, _), predecessor, blob in zip(plan, (PREREQUISITE, EXPECTED[0]), BLOBS):
        require(migration.atomic and migration.dependencies == [predecessor],
                'MIGRATION_DEPENDENCY_OR_ATOMICITY_CHANGED')
        raw = Path(import_module(migration.__class__.__module__).__file__).read_bytes()
        require(hashlib.sha1(b'blob ' + str(len(raw)).encode() + b'\x00' + raw).hexdigest()
                == blob, 'MIGRATION_SOURCE_CHANGED')
    first, second = [m.operations for m, _ in plan]
    require(len(first) == 1 and type(first[0]) is CreateModel
            and first[0].name == 'RegistrationTicketNumber'
            and len(second) == 1 and type(second[0]) is AlterField
            and second[0].model_name == 'timetableentry'
            and second[0].name == 'audience', 'MIGRATION_OPERATIONS_CHANGED')


def apply_exact():
    from django.conf import settings
    from django.db import connection, transaction
    from django.db.migrations.executor import MigrationExecutor
    from django.contrib.auth.models import Permission
    from django.contrib.contenttypes.models import ContentType
    from django.apps import apps
    expected = validate_approval(os.environ, settings.SETTINGS_MODULE, connection.settings_dict)
    with transaction.atomic(using=connection.alias):
        with connection.cursor() as cursor:
            cursor.execute("SET LOCAL search_path = 'public'")
            cursor.execute("SET LOCAL lock_timeout = '5s'")
            cursor.execute("SET LOCAL statement_timeout = '120s'")
            cursor.execute('SELECT pg_try_advisory_xact_lock(%s,%s)', LOCK)
            require(cursor.fetchone() == (True,), 'MIGRATION_LOCK_BUSY')
        identity(connection, expected)
        executor = MigrationExecutor(connection)
        loader = executor.loader
        loader.check_consistent_history(connection)
        require(not loader.detect_conflicts(), 'MIGRATION_GRAPH_CONFLICT')
        require(not (set(loader.applied_migrations) - set(loader.graph.nodes) - set(loader.replacements)),
                'UNKNOWN_RECORDED_MIGRATIONS')
        require(PREREQUISITE in loader.applied_migrations, 'PREREQUISITE_MISSING')
        plan = executor.migration_plan(loader.graph.leaf_nodes())
        verify_plan(plan)
        with connection.cursor() as cursor:
            cursor.execute("SELECT to_regclass('public.dic_registrationticketnumber') IS NULL")
            require(cursor.fetchone() == (True,), 'PARTIAL_SCHEMA_PRESENT')
        executor.migrate(loader.graph.leaf_nodes(), plan=plan)
        model = apps.get_model('dic', 'RegistrationTicketNumber')
        ct, _ = ContentType.objects.get_or_create(app_label='dic', model=model._meta.model_name)
        for action in model._meta.default_permissions:
            Permission.objects.get_or_create(content_type=ct,
                codename=f'{action}_{model._meta.model_name}',
                defaults={'name': f'Can {action} {model._meta.verbose_name}'})
        refreshed = MigrationExecutor(connection)
        require(all(node in refreshed.loader.applied_migrations for node in EXPECTED)
                and not refreshed.migration_plan(refreshed.loader.graph.leaf_nodes()),
                'POST_APPLY_PLAN_NOT_EMPTY')
        with connection.cursor() as cursor:
            cursor.execute('SELECT id, number, edition_id, item_id FROM dic_registrationticketnumber WHERE FALSE')
            constraints = connection.introspection.get_constraints(cursor, model._meta.db_table)
            require(constraints.get('dic_ticket_edition_number_unique', {}).get('unique')
                    and constraints.get('dic_ticket_number_positive', {}).get('check')
                    and any(c.get('unique') and c.get('columns') == ['item_id'] for c in constraints.values()),
                    'TICKET_CONSTRAINTS_NOT_VERIFIED')
    return '0049_0050_TRANSACTION_COMMITTED'


def main():
    logging.disable(logging.CRITICAL)
    try:
        os.environ['DJANGO_SETTINGS_MODULE'] = 'config.settings.render'
        with open(os.devnull, 'w') as sink, contextlib.redirect_stdout(sink), contextlib.redirect_stderr(sink):
            import django
            django.setup()
            from django.db import connection
            try:
                result = apply_exact()
            finally:
                connection.close()
        print('[dic2026-0050] ' + result)
        return 0
    except Exception as exc:
        print('[dic2026-0050] STOP: ' +
              (str(exc) if type(exc) is Stop else 'UNEXPECTED_FAILURE_REVIEW_PRIVATELY'), file=sys.stderr)
        return 1


if __name__ == '__main__':
    sys.exit(main())
