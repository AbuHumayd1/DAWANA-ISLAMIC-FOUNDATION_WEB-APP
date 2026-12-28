"""One-time owner-gated additive migration for the finance manual ledger.

Only the exact release build can apply this migration. The build deliberately
fails afterwards so the running application remains on its prior revision.
No ordinary startup or deployment writes schema, data or permission grants.
"""
import contextlib
import hashlib
from importlib import import_module
import logging
import os
from pathlib import Path
import re
import sys

from config.integrated_schema_recovery import Stop, identity, require

APPROVAL = 'APPROVE-DAWANA-DIC-FINANCE-0002'
TARGET = ('dic_finance', '0002_manual_ledger')
PREREQUISITE = ('dic_finance', '0001_initial')
LOCK = (17428041, 194)
BLOB = '96d51dbb176dca3958c4410b18a3921bc1f7fe45'
NEW_FIELDS = frozenset(('funding_income', 'source_category', 'recording_request_id',
                       'recording_digest', 'deleted_at', 'deleted_by'))


def validate_approval(env, module, config):
    require(module == 'config.settings.render' and env.get('RENDER') == 'true', 'RENDER_REQUIRED')
    commit = env.get('RENDER_GIT_COMMIT', '')
    require(re.fullmatch('[a-f0-9]{40}', commit) and env.get('DAWANA_FINANCE_LEDGER_RELEASE_COMMIT') == commit,
            'RELEASE_COMMIT_MISMATCH')
    require(env.get('DAWANA_FINANCE_LEDGER_APPROVAL') == APPROVAL, 'OWNER_APPROVAL_REQUIRED')
    require(config.get('NAME') == 'dawana_db' and config.get('USER') == 'dawana_db_user'
            and str(config.get('PORT') or '5432') == '5432', 'DATABASE_IDENTITY_MISMATCH')
    return dict(database='dawana_db', role='dawana_db_user', cluster_id='7705861322388955175',
                host=str(config.get('HOST') or ''), port='5432')


def verify_plan(plan):
    from django.db.migrations import AddField, AddConstraint, AddIndex, CreateModel
    require(len(plan) == 1 and not plan[0][1], 'UNEXPECTED_PENDING_PLAN')
    migration = plan[0][0]
    require((migration.app_label, migration.name) == TARGET and migration.atomic, 'UNEXPECTED_PENDING_PLAN')
    require(PREREQUISITE in migration.dependencies, 'DEPENDENCY_CHANGED')
    raw = Path(import_module(migration.__class__.__module__).__file__).read_bytes()
    require(hashlib.sha1(b'blob ' + str(len(raw)).encode() + b'\x00' + raw).hexdigest() == BLOB,
            'MIGRATION_SOURCE_CHANGED')
    operations = migration.operations
    require(all(type(op) in (AddField, AddConstraint, AddIndex, CreateModel) for op in operations),
            'NON_ADDITIVE_OPERATION')
    require({op.name for op in operations if type(op) is AddField} == NEW_FIELDS
            and all(op.model_name == 'entry' for op in operations if type(op) is AddField),
            'UNEXPECTED_EXISTING_TABLE_CHANGE')
    require([op.name for op in operations if type(op) is CreateModel] == ['ManualRevision'],
            'UNEXPECTED_NEW_MODEL')
    require(all(op.model_name == 'entry' for op in operations if type(op) in (AddConstraint, AddIndex)),
            'UNEXPECTED_EXISTING_TABLE_CHANGE')


def fingerprint_entries(connection, model, columns):
    """Compare all original values inside PostgreSQL; never return records."""
    quote = connection.ops.quote_name
    selected = ','.join(quote(name) for name in columns)
    table = 'public.' + quote(model._meta.db_table)
    with connection.cursor() as cursor:
        cursor.execute(
            'SELECT count(*), md5(COALESCE(string_agg(md5(row_to_json(entry_before)::text), '
            "'' ORDER BY entry_before.id),'')) FROM (SELECT " + selected + ' FROM ' + table + ') entry_before'
        )
        # A null digest or invalid SQL must fail rather than produce false evidence.
        value = cursor.fetchone()
        require(value is not None and len(value) == 2 and value[1] is not None, 'FINANCE_BASELINE_UNAVAILABLE')
        return value


def apply_additive(connection, expected):
    from django.apps import apps
    from django.contrib.auth.models import Permission
    from django.contrib.contenttypes.models import ContentType
    from django.db import transaction
    from django.db.migrations.executor import MigrationExecutor

    alias = connection.alias
    with transaction.atomic(using=alias):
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
        require(not (set(loader.applied_migrations)-set(loader.graph.nodes)-set(loader.replacements)),
                'UNKNOWN_RECORDED_MIGRATIONS')
        require(PREREQUISITE in loader.applied_migrations and TARGET not in loader.applied_migrations,
                'PREREQUISITE_MISSING_OR_ALREADY_RECORDED')
        plan = executor.migration_plan(loader.graph.leaf_nodes())
        verify_plan(plan)
        previous = loader.project_state([PREREQUISITE]).apps.get_model('dic_finance', 'Entry')
        entry = apps.get_model('dic_finance', 'Entry')
        revision = apps.get_model('dic_finance', 'ManualRevision')
        old_columns = [field.column for field in previous._meta.local_fields]
        with connection.cursor() as cursor:
            cursor.execute('LOCK TABLE public.' + connection.ops.quote_name(entry._meta.db_table) + ' IN ACCESS EXCLUSIVE MODE')
            columns = {col.name for col in connection.introspection.get_table_description(cursor, entry._meta.db_table)}
            require(columns == set(old_columns), 'PARTIAL_SCHEMA_PRESENT')
            cursor.execute('SELECT to_regclass(%s) IS NULL', ['public.' + revision._meta.db_table])
            require(cursor.fetchone() == (True,), 'PARTIAL_SCHEMA_PRESENT')
        require(not ContentType.objects.using(alias).filter(app_label='dic_finance', model='manualrevision').exists(),
                'PARTIAL_CONTENT_TYPE_PRESENT')
        before = fingerprint_entries(connection, previous, old_columns)
        executor.migrate(loader.graph.leaf_nodes(), plan=plan)
        content_type = ContentType.objects.using(alias).create(app_label='dic_finance', model='manualrevision')
        require(not revision._meta.permissions and not revision._meta.default_permissions
                and not Permission.objects.using(alias).filter(content_type=content_type).exists(),
                'UNEXPECTED_PERMISSION_OR_GRANT')
        refreshed = MigrationExecutor(connection)
        require(TARGET in refreshed.loader.applied_migrations and not refreshed.migration_plan(refreshed.loader.graph.leaf_nodes()),
                'POST_APPLY_PLAN_NOT_EMPTY')
        with connection.cursor() as cursor:
            for model in (entry, revision):
                meta = model._meta
                columns = {col.name for col in connection.introspection.get_table_description(cursor, meta.db_table)}
                require(columns == {field.column for field in meta.local_fields}, 'TABLE_COLUMNS_MISMATCH')
                constraints = connection.introspection.get_constraints(cursor, meta.db_table)
                require(any(c.get('primary_key') for c in constraints.values()), 'PRIMARY_KEY_MISSING')
                require(all(item.name in constraints for item in list(meta.constraints)+list(meta.indexes)),
                        'NAMED_CONSTRAINT_OR_INDEX_MISSING')
        require(before == fingerprint_entries(connection, previous, old_columns), 'EXISTING_FINANCE_RECORDS_CHANGED')
        require(not revision.objects.using(alias).exists(), 'NEW_AUDIT_TABLE_NOT_EMPTY')
        require(not entry.objects.using(alias).exclude(funding_income__isnull=True, recording_request_id__isnull=True,
            recording_digest='', source_category='', deleted_at__isnull=True, deleted_by__isnull=True).exists(),
            'EXISTING_ENTRY_DEFAULTS_CHANGED')
    return 'FINANCE_0002_ADDITIVE_SCHEMA_VERIFIED_EXISTING_RECORDS_UNCHANGED_NO_GRANTS'


def main():
    logging.disable(logging.CRITICAL)
    try:
        os.environ['DJANGO_SETTINGS_MODULE'] = 'config.settings.render'
        with open(os.devnull, 'w') as sink, contextlib.redirect_stdout(sink), contextlib.redirect_stderr(sink):
            import django
            django.setup()
            from django.conf import settings
            from django.db import connection
            try:
                result = apply_additive(connection, validate_approval(os.environ, settings.SETTINGS_MODULE, connection.settings_dict))
            finally:
                connection.close()
        print('[dic-finance-0002] ' + result)
        return 0
    except Exception as exc:
        print('[dic-finance-0002] STOP: ' + (str(exc) if type(exc) is Stop else 'UNEXPECTED_FAILURE_REVIEW_PRIVATELY'), file=sys.stderr)
        return 1


if __name__ == '__main__':
    sys.exit(main())
