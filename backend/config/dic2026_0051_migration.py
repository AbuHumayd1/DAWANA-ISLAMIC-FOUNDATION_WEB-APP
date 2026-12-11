"""Exact owner-gated, non-promoting Render migration for additional attendees."""
import contextlib
import hashlib
from importlib import import_module
import logging
import os
from pathlib import Path
import re
import sys
from config.integrated_schema_recovery import Stop, identity, require

APPROVAL = 'APPROVE-DAWANA-DIC2026-0051'
PREREQUISITE = ('dic', '0050_four_class_timetable_audiences')
TARGET = ('dic', '0051_additionalcampattendee')
BLOB = '008cb8205b8a68fd402dd365cb89f06e0640b949'
# Owner explicitly accepted the older 0049/0050 verified backup for this
# additive 0051 release only. It is NOT a fresh backup of subsequent changes.
APPROVED_BACKUP_SHA256 = '3FB530EB6B222E1D88D3B9374D29833D77FAB5DDCA6BF3AE961B57D3583E45ED'
LOCK = (17428041, 51)

def validate_approval(env, settings_module, config):
    require(settings_module == 'config.settings.render' and env.get('RENDER') == 'true', 'RENDER_REQUIRED')
    require(re.fullmatch('[a-f0-9]{40}', env.get('RENDER_GIT_COMMIT','')), 'RELEASE_COMMIT_REQUIRED')
    require(env.get('DAWANA_0051_RELEASE_COMMIT') == env['RENDER_GIT_COMMIT'], 'RELEASE_COMMIT_MISMATCH')
    require(env.get('DAWANA_0051_APPROVAL') == APPROVAL, 'OWNER_APPROVAL_REQUIRED')
    require(re.fullmatch('[a-fA-F0-9]{64}', APPROVED_BACKUP_SHA256), 'APPROVED_BACKUP_NOT_PINNED')
    require(env.get('DAWANA_0051_BACKUP_SHA256') == APPROVED_BACKUP_SHA256, 'BACKUP_DIGEST_MISMATCH')
    require(env.get('DAWANA_0051_RESTORE_VERIFIED') == 'yes', 'RESTORE_NOT_VERIFIED')
    require(env.get('DAWANA_0051_ACCEPT_OLDER_BACKUP') == 'yes', 'OLDER_BACKUP_RISK_NOT_ACCEPTED')
    require(config.get('NAME') == 'dawana_db' and config.get('USER') == 'dawana_db_user'
            and str(config.get('PORT') or '5432') == '5432', 'DATABASE_IDENTITY_MISMATCH')
    return dict(database='dawana_db',role='dawana_db_user',cluster_id='7705861322388955175',
                host=str(config.get('HOST') or ''),port='5432')

def verify_plan(plan):
    from django.conf import settings
    from django.db.migrations import swappable_dependency
    from django.db.migrations.operations.models import CreateModel
    require(len(plan) == 1 and not plan[0][1], 'UNEXPECTED_PENDING_PLAN')
    migration = plan[0][0]
    require((migration.app_label,migration.name) == TARGET and migration.atomic, 'UNEXPECTED_PENDING_PLAN')
    require(migration.dependencies == [PREREQUISITE,swappable_dependency(settings.AUTH_USER_MODEL)], 'MIGRATION_DEPENDENCY_CHANGED')
    raw = Path(import_module(migration.__class__.__module__).__file__).read_bytes()
    require(hashlib.sha1(b'blob '+str(len(raw)).encode()+b'\x00'+raw).hexdigest() == BLOB, 'MIGRATION_SOURCE_CHANGED')
    require(len(migration.operations) == 1 and type(migration.operations[0]) is CreateModel
            and migration.operations[0].name == 'AdditionalCampAttendee', 'MIGRATION_OPERATIONS_CHANGED')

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
            cursor.execute('SELECT pg_try_advisory_xact_lock(%s,%s)',LOCK)
            require(cursor.fetchone() == (True,), 'MIGRATION_LOCK_BUSY')
        identity(connection,expected)
        executor = MigrationExecutor(connection)
        loader = executor.loader
        loader.check_consistent_history(connection)
        require(not loader.detect_conflicts(), 'MIGRATION_GRAPH_CONFLICT')
        require(not (set(loader.applied_migrations)-set(loader.graph.nodes)-set(loader.replacements)), 'UNKNOWN_RECORDED_MIGRATIONS')
        require(PREREQUISITE in loader.applied_migrations, 'PREREQUISITE_MISSING')
        plan = executor.migration_plan(loader.graph.leaf_nodes())
        verify_plan(plan)
        with connection.cursor() as cursor:
            cursor.execute("SELECT to_regclass('public.dic_additionalcampattendee') IS NULL")
            require(cursor.fetchone() == (True,), 'PARTIAL_SCHEMA_PRESENT')
        executor.migrate(loader.graph.leaf_nodes(),plan=plan)
        model = apps.get_model('dic','AdditionalCampAttendee')
        ct,_ = ContentType.objects.get_or_create(app_label='dic',model=model._meta.model_name)
        for action in model._meta.default_permissions:
            Permission.objects.get_or_create(content_type=ct,codename=f'{action}_{model._meta.model_name}',
                defaults={'name':f'Can {action} {model._meta.verbose_name}'})
        refreshed = MigrationExecutor(connection)
        require(TARGET in refreshed.loader.applied_migrations and not refreshed.migration_plan(refreshed.loader.graph.leaf_nodes()), 'POST_APPLY_PLAN_NOT_EMPTY')
        with connection.cursor() as cursor:
            cursor.execute('SELECT id, name, name_key, edition_id, recorded_by_id, recorded_at, voided_at FROM dic_additionalcampattendee WHERE FALSE')
            constraints = connection.introspection.get_constraints(cursor, model._meta.db_table)
            unique = constraints.get('dic_additional_attendee_active_name_unique',{})
            require(unique.get('unique') and unique.get('columns') == ['edition_id','name_key'], 'ATTENDEE_CONSTRAINT_NOT_VERIFIED')
            cursor.execute("SELECT pg_get_expr(i.indpred,i.indrelid) FROM pg_index i JOIN pg_class c ON c.oid=i.indexrelid WHERE c.relname=%s AND i.indrelid=to_regclass('public.dic_additionalcampattendee')",['dic_additional_attendee_active_name_unique'])
            predicate = cursor.fetchone()
            require(predicate and re.fullmatch(r'\s*\(?\s*voided_at\s+IS\s+NULL\s*\)?\s*',predicate[0],flags=re.IGNORECASE), 'ATTENDEE_PREDICATE_NOT_VERIFIED')
    return '0051_TRANSACTION_COMMITTED'

def main():
    logging.disable(logging.CRITICAL)
    try:
        os.environ['DJANGO_SETTINGS_MODULE']='config.settings.render'
        with open(os.devnull,'w') as sink, contextlib.redirect_stdout(sink), contextlib.redirect_stderr(sink):
            import django
            django.setup()
            from django.db import connection
            try:
                result=apply_exact()
            finally:
                connection.close()
        print('[dic2026-0051] '+result)
        return 0
    except Exception as exc:
        print('[dic2026-0051] STOP: '+(str(exc) if type(exc) is Stop else 'UNEXPECTED_FAILURE_REVIEW_PRIVATELY'),file=sys.stderr)
        return 1

if __name__ == '__main__':
    sys.exit(main())
