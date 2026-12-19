"""Owner-authorized PR143 additive migration; never promotes the build."""
import contextlib
import hashlib
from importlib import import_module
import logging
import os
from pathlib import Path
import re
import sys

from config.integrated_schema_recovery import Stop, identity, require

APPROVAL = 'APPROVE-DAWANA-PR143-COMPETITIONS'
TARGET = ('dic_competitions', '0001_initial')
PREREQUISITE = ('dic', '0051_additionalcampattendee')
BLOB = 'f4f58490a9f4373b0d24a13782f881a2618af464'
MODELS = ('Question', 'Event', 'Access', 'Audit')
LOCK = (17428041, 143)
HOST = 'dpg-dbobfvh5efls73dd8h80-a.oregon-postgres.render.com'


def verify_approval(env, module, config):
    require(module == 'config.settings.render' and env.get('RENDER') == 'true', 'RENDER_REQUIRED')
    commit = env.get('RENDER_GIT_COMMIT', '')
    require(re.fullmatch('[a-f0-9]{40}', commit) and env.get('DAWANA_PR143_RELEASE_COMMIT') == commit, 'RELEASE_COMMIT_MISMATCH')
    require(env.get('DAWANA_PR143_APPROVAL') == APPROVAL, 'OWNER_APPROVAL_REQUIRED')
    # Owner explicitly accepted the unreadable-local-restore exception for this
    # single additive migration. Do not falsely mark restoration as verified.
    require(env.get('DAWANA_PR143_ACCEPT_UNVERIFIED_RESTORE') == 'yes', 'RESTORE_EXCEPTION_NOT_ACCEPTED')
    require(config.get('NAME') == 'dawana_db' and config.get('USER') == 'dawana_db_user'
            and config.get('HOST') == HOST and str(config.get('PORT') or '5432') == '5432', 'DATABASE_IDENTITY_MISMATCH')
    return dict(database='dawana_db', role='dawana_db_user', cluster_id='7705861322388955175', host=HOST, port='5432')


def verify_plan(plan):
    from django.conf import settings
    from django.db.migrations import swappable_dependency
    from django.db.migrations.operations.models import CreateModel, AddConstraint, AddIndex
    require(len(plan) == 1 and not plan[0][1], 'UNEXPECTED_PENDING_PLAN')
    migration = plan[0][0]
    require((migration.app_label, migration.name) == TARGET and migration.atomic, 'UNEXPECTED_PENDING_PLAN')
    require(migration.dependencies == [swappable_dependency(settings.AUTH_USER_MODEL), PREREQUISITE], 'DEPENDENCY_CHANGED')
    raw = Path(import_module(migration.__class__.__module__).__file__).read_bytes()
    require(hashlib.sha1(b'blob ' + str(len(raw)).encode() + b'\x00' + raw).hexdigest() == BLOB, 'MIGRATION_SOURCE_CHANGED')
    require(all(type(op) in (CreateModel, AddConstraint, AddIndex) for op in migration.operations), 'NON_ADDITIVE_OPERATION')
    require(tuple(op.name for op in migration.operations if type(op) is CreateModel) == MODELS, 'UNEXPECTED_MODELS')


def apply_exact():
    from django.apps import apps
    from django.conf import settings
    from django.contrib.auth.models import Permission
    from django.contrib.contenttypes.models import ContentType
    from django.db import connection, transaction
    from django.db.migrations.executor import MigrationExecutor
    expected = verify_approval(os.environ, settings.SETTINGS_MODULE, connection.settings_dict)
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
        require(not (set(loader.applied_migrations)-set(loader.graph.nodes)-set(loader.replacements)), 'UNKNOWN_RECORDED_MIGRATIONS')
        require(PREREQUISITE in loader.applied_migrations, 'PREREQUISITE_MISSING')
        plan = executor.migration_plan(loader.graph.leaf_nodes())
        verify_plan(plan)
        models = [apps.get_model(TARGET[0], name) for name in MODELS]
        with connection.cursor() as cursor:
            for model in models:
                cursor.execute('SELECT to_regclass(%s) IS NULL', ['public.' + model._meta.db_table])
                require(cursor.fetchone() == (True,), 'PARTIAL_SCHEMA_PRESENT')
        executor.migrate(loader.graph.leaf_nodes(), plan=plan)
        for model in models:
            meta = model._meta
            ct, _ = ContentType.objects.get_or_create(app_label=TARGET[0], model=meta.model_name)
            perms = [(f'{action}_{meta.model_name}', f'Can {action} {meta.verbose_name}') for action in meta.default_permissions]
            for codename, label in perms + list(meta.permissions):
                Permission.objects.get_or_create(content_type=ct, codename=codename, defaults={'name': label})
        refreshed = MigrationExecutor(connection)
        require(TARGET in refreshed.loader.applied_migrations and not refreshed.migration_plan(refreshed.loader.graph.leaf_nodes()), 'POST_APPLY_PLAN_NOT_EMPTY')
        with connection.cursor() as cursor:
            for model in models:
                meta = model._meta
                columns = {col.name for col in connection.introspection.get_table_description(cursor, meta.db_table)}
                require(columns == {field.column for field in meta.local_fields}, 'TABLE_COLUMNS_MISMATCH')
                constraints = connection.introspection.get_constraints(cursor, meta.db_table)
                require(any(c.get('primary_key') for c in constraints.values()), 'PRIMARY_KEY_MISSING')
                for item in list(meta.constraints) + list(meta.indexes):
                    require(item.name in constraints, 'NAMED_CONSTRAINT_OR_INDEX_MISSING')
                cursor.execute('SELECT COUNT(*) FROM ' + connection.ops.quote_name(meta.db_table))
                require(cursor.fetchone() == (0,), 'NEW_TABLE_NOT_EMPTY')
    return 'PR143_TRANSACTION_COMMITTED_FOUR_TABLES_VERIFIED'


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
        print('[pr143-competition] ' + result)
        return 0
    except Exception as exc:
        print('[pr143-competition] STOP: ' + (str(exc) if type(exc) is Stop else 'UNEXPECTED_FAILURE_REVIEW_PRIVATELY'), file=sys.stderr)
        return 1


if __name__ == '__main__':
    sys.exit(main())
