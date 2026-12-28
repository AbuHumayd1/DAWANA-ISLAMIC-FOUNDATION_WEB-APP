"""Owner-gated, non-promoting application of the single recovery permission.
No table changes, account grants, user changes, or ordinary migrations.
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

APPROVAL = 'APPROVE-DAWANA-DIC2026-CAMPER-RECOVERY-PERMISSION'
TARGET = ('dic', '0052_camper_recovery_permission')
PREREQUISITE = ('dic', '0051_additionalcampattendee')
BLOB = 'd6dfd482fe5ce99e224c129df251dc7c5c1c353b'
CODENAME = 'can_recover_dic_camper_accounts'
LABEL = 'Can recover DIC camper accounts'
LOCK = (17428041, 52)


def validate_approval(env, module, config):
    require(module == 'config.settings.render' and env.get('RENDER') == 'true', 'RENDER_REQUIRED')
    commit = env.get('RENDER_GIT_COMMIT', '')
    require(re.fullmatch('[a-f0-9]{40}', commit) and env.get('DAWANA_CAMPER_RECOVERY_RELEASE_COMMIT') == commit,
            'RELEASE_COMMIT_MISMATCH')
    require(env.get('DAWANA_CAMPER_RECOVERY_APPROVAL') == APPROVAL, 'OWNER_APPROVAL_REQUIRED')
    require(config.get('NAME') == 'dawana_db' and config.get('USER') == 'dawana_db_user'
            and str(config.get('PORT') or '5432') == '5432', 'DATABASE_IDENTITY_MISMATCH')
    return dict(database='dawana_db', role='dawana_db_user', cluster_id='7705861322388955175',
                host=str(config.get('HOST') or ''), port='5432')


def verify_plan(plan):
    from django.db.migrations.operations.models import AlterModelOptions
    require(len(plan) == 1 and not plan[0][1], 'UNEXPECTED_PENDING_PLAN')
    migration = plan[0][0]
    require((migration.app_label, migration.name) == TARGET and migration.atomic, 'UNEXPECTED_PENDING_PLAN')
    require(migration.dependencies == [PREREQUISITE], 'DEPENDENCY_CHANGED')
    raw = Path(import_module(migration.__class__.__module__).__file__).read_bytes()
    require(hashlib.sha1(b'blob ' + str(len(raw)).encode() + b'\x00' + raw).hexdigest() == BLOB, 'MIGRATION_SOURCE_CHANGED')
    require(len(migration.operations) == 1 and type(migration.operations[0]) is AlterModelOptions
            and migration.operations[0].name == 'campedition' and
            (CODENAME, LABEL) in migration.operations[0].options['permissions'], 'MIGRATION_OPERATIONS_CHANGED')


def apply_exact():
    from django.conf import settings
    from django.contrib.auth.models import Permission
    from django.contrib.contenttypes.models import ContentType
    from django.db import connection, transaction
    from django.db.migrations.executor import MigrationExecutor
    expected = validate_approval(os.environ, settings.SETTINGS_MODULE, connection.settings_dict)
    with transaction.atomic(using=connection.alias):
        with connection.cursor() as cursor:
            cursor.execute("SET LOCAL search_path = 'public'")
            cursor.execute("SET LOCAL lock_timeout = '5s'")
            cursor.execute("SET LOCAL statement_timeout = '45s'")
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
        content_type = ContentType.objects.get(app_label='dic', model='campedition')
        require(not Permission.objects.filter(content_type=content_type, codename=CODENAME).exists(), 'UNEXPECTED_PERMISSION_ALREADY_EXISTS')
        executor.migrate(loader.graph.leaf_nodes(), plan=plan)
        permission = Permission.objects.create(content_type=content_type, codename=CODENAME, name=LABEL)
        require(not permission.user_set.exists() and not permission.group_set.exists(), 'UNEXPECTED_GRANT')
        refreshed = MigrationExecutor(connection)
        require(TARGET in refreshed.loader.applied_migrations and not refreshed.migration_plan(refreshed.loader.graph.leaf_nodes()), 'POST_APPLY_PLAN_NOT_EMPTY')
    return '0052_PERMISSION_ONLY_COMMITTED_NO_GRANTS'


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
        print('[camper-recovery-permission] ' + result)
        return 0
    except Exception as exc:
        print('[camper-recovery-permission] STOP: ' + (str(exc) if type(exc) is Stop else 'UNEXPECTED_FAILURE_REVIEW_PRIVATELY'), file=sys.stderr)
        return 1


if __name__ == '__main__':
    sys.exit(main())
