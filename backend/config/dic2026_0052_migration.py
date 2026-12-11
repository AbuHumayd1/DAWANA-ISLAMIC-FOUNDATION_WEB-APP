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

APPROVAL = 'APPROVE-DAWANA-DIC2026-0052'
PREREQUISITE = ('dic', '0051_additionalcampattendee')
TARGET = ('dic', '0052_additional_attendee_demographics')
BLOB = 'cc5a699d593e25a84a06e78ae4ec4b84b9188dda'
# Backup evidence must be supplied for this release; never imply a fresh restore.
LOCK = (17428041, 52)

def validate_approval(env, settings_module, config):
    require(settings_module == 'config.settings.render' and env.get('RENDER') == 'true', 'RENDER_REQUIRED')
    require(re.fullmatch('[a-f0-9]{40}', env.get('RENDER_GIT_COMMIT','')), 'RELEASE_COMMIT_REQUIRED')
    require(env.get('DAWANA_0052_RELEASE_COMMIT') == env['RENDER_GIT_COMMIT'], 'RELEASE_COMMIT_MISMATCH')
    require(env.get('DAWANA_0052_APPROVAL') == APPROVAL, 'OWNER_APPROVAL_REQUIRED')
    # Explicit owner waiver for this exact additive migration only; never
    # represent waived backup evidence as a successful backup or restore.
    if env.get('DAWANA_0052_BACKUP_WAIVER') != 'OWNER-ACCEPTS-0052-WITHOUT-VERIFIED-BACKUP':
        require(re.fullmatch('[a-fA-F0-9]{64}', env.get('DAWANA_0052_BACKUP_SHA256','')), 'BACKUP_DIGEST_REQUIRED')
        require(env.get('DAWANA_0052_RESTORE_VERIFIED') == 'yes', 'RESTORE_NOT_VERIFIED')
        require(env.get('DAWANA_0052_BACKUP_REFERENCE','').strip(), 'BACKUP_REFERENCE_REQUIRED')
    require(config.get('NAME') == 'dawana_db' and config.get('USER') == 'dawana_db_user'
            and str(config.get('PORT') or '5432') == '5432', 'DATABASE_IDENTITY_MISMATCH')
    return dict(database='dawana_db',role='dawana_db_user',cluster_id='7705861322388955175',
                host=str(config.get('HOST') or ''),port='5432')

def verify_plan(plan):
    from django.db.migrations.operations.fields import AddField
    require(len(plan) == 1 and not plan[0][1], 'UNEXPECTED_PENDING_PLAN')
    migration = plan[0][0]
    require((migration.app_label,migration.name) == TARGET and migration.atomic, 'UNEXPECTED_PENDING_PLAN')
    require(migration.dependencies == [PREREQUISITE], 'MIGRATION_DEPENDENCY_CHANGED')
    raw = Path(import_module(migration.__class__.__module__).__file__).read_bytes()
    require(hashlib.sha1(b'blob '+str(len(raw)).encode()+b'\x00'+raw).hexdigest() == BLOB, 'MIGRATION_SOURCE_CHANGED')
    require(len(migration.operations) == 3 and all(type(op) is AddField and op.model_name == 'additionalcampattendee' and op.field.default == 'unknown' for op in migration.operations) and [op.name for op in migration.operations] == ['gender','age_group','attendee_category'], 'MIGRATION_OPERATIONS_CHANGED')

def apply_exact():
    from django.conf import settings
    from django.db import connection, transaction
    from django.db.migrations.executor import MigrationExecutor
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
            cursor.execute("SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name='dic_additionalcampattendee' AND column_name IN ('gender','age_group','attendee_category')")
            require(not cursor.fetchall(), 'PARTIAL_SCHEMA_PRESENT')
            cursor.execute('LOCK TABLE dic_additionalcampattendee IN ACCESS EXCLUSIVE MODE')
            cursor.execute('SELECT count(*) FROM dic_additionalcampattendee')
            before = cursor.fetchone()[0]
        executor.migrate(loader.graph.leaf_nodes(),plan=plan)
        model = apps.get_model('dic','AdditionalCampAttendee')
        refreshed = MigrationExecutor(connection)
        require(TARGET in refreshed.loader.applied_migrations and not refreshed.migration_plan(refreshed.loader.graph.leaf_nodes()), 'POST_APPLY_PLAN_NOT_EMPTY')
        with connection.cursor() as cursor:
            cursor.execute("SELECT count(*), count(*) FILTER (WHERE gender='unknown' AND age_group='unknown' AND attendee_category='unknown') FROM dic_additionalcampattendee")
            require(cursor.fetchone() == (before,before), 'EXISTING_ROWS_NOT_PRESERVED')
            cursor.execute("SELECT column_name, character_maximum_length, is_nullable FROM information_schema.columns WHERE table_schema='public' AND table_name='dic_additionalcampattendee' AND column_name IN ('gender','age_group','attendee_category')")
            require(set(cursor.fetchall()) == {('gender',12,'NO'),('age_group',12,'NO'),('attendee_category',24,'NO')}, 'DEMOGRAPHIC_SCHEMA_NOT_VERIFIED')
            constraints = connection.introspection.get_constraints(cursor, model._meta.db_table)
            unique = constraints.get('dic_additional_attendee_active_name_unique',{})
            require(unique.get('unique') and unique.get('columns') == ['edition_id','name_key'], 'ATTENDEE_CONSTRAINT_NOT_VERIFIED')
            cursor.execute("SELECT pg_get_expr(i.indpred,i.indrelid) FROM pg_index i JOIN pg_class c ON c.oid=i.indexrelid WHERE c.relname=%s AND i.indrelid=to_regclass('public.dic_additionalcampattendee')",['dic_additional_attendee_active_name_unique'])
            predicate = cursor.fetchone()
            require(predicate and re.fullmatch(r'\s*\(?\s*voided_at\s+IS\s+NULL\s*\)?\s*',predicate[0],flags=re.IGNORECASE), 'ATTENDEE_PREDICATE_NOT_VERIFIED')
    return '0052_TRANSACTION_COMMITTED'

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
        print('[dic2026-0052] '+result)
        return 0
    except Exception as exc:
        print('[dic2026-0052] STOP: '+(str(exc) if type(exc) is Stop else 'UNEXPECTED_FAILURE_REVIEW_PRIVATELY'),file=sys.stderr)
        return 1

if __name__ == '__main__':
    sys.exit(main())
