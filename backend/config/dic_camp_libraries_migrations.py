"""One-time, owner-gated additive application; never promotes a build."""
import contextlib
import hashlib
from importlib import import_module
import logging
import os
from pathlib import Path
import re
import sys
from config.integrated_schema_recovery import Stop, identity, require

APPROVAL = 'APPROVE-DAWANA-DIC-CAMP-LIBRARIES'
PREREQUISITE = ('dic','0052_camper_recovery_permission')
LOCK = (17428041,179)
BLOBS = {
    ('dic_gratitude','0001_initial'):'976d87ecf96a05812a8112fdbf1f092b209744e4',
    ('dic_gratitude','0002_asset_original_key_asset_original_name_and_more'):'fdc55010ccc95045dfd1f583fe7c17a5e629e570',
    ('dic_presentations','0001_initial'):'eca4532efc5714ed7d96ea2fa5fe07088cad05cd',
    ('dic_presentations','0002_seed_categories'):'3d483eab94ed406f0b300a066f960ae1ddbda573',
}
MODELS = {'dic_gratitude':('Competition','Entry','Audit','Asset'),
          'dic_presentations':('Category','Presentation','PresentationAudit')}
CATEGORIES = {'Theme lectures','Islamic studies','Technology and finance','Health and wellness','Sisters’ Symposium','Workshops','Career and personal development','Other educational programmes'}

def validate_approval(env,module,config):
    require(module == 'config.settings.render' and env.get('RENDER') == 'true','RENDER_REQUIRED')
    commit = env.get('RENDER_GIT_COMMIT','')
    require(re.fullmatch('[a-f0-9]{40}',commit) and env.get('DAWANA_CAMP_LIBRARIES_RELEASE_COMMIT') == commit,'RELEASE_COMMIT_MISMATCH')
    require(env.get('DAWANA_CAMP_LIBRARIES_APPROVAL') == APPROVAL,'OWNER_APPROVAL_REQUIRED')
    require(config.get('NAME') == 'dawana_db' and config.get('USER') == 'dawana_db_user' and str(config.get('PORT') or '5432') == '5432','DATABASE_IDENTITY_MISMATCH')
    return dict(database='dawana_db',role='dawana_db_user',cluster_id='7705861322388955175',host=str(config.get('HOST') or ''),port='5432')

def verify_plan(plan):
    from django.db.migrations import CreateModel, AddConstraint, AddIndex, AddField, RunPython
    targets = [(m.app_label,m.name) for m,_ in plan]
    require(len(plan) == len(BLOBS) and set(targets) == set(BLOBS) and not any(backward for _,backward in plan),'UNEXPECTED_PENDING_PLAN')
    for migration,_ in plan:
        key = (migration.app_label,migration.name)
        raw = Path(import_module(migration.__class__.__module__).__file__).read_bytes()
        blob = hashlib.sha1(b'blob '+str(len(raw)).encode()+b'\x00'+raw).hexdigest()
        require(migration.atomic and blob == BLOBS[key],'MIGRATION_SOURCE_CHANGED')
        if key[1] == '0001_initial':
            require(all(type(op) in (CreateModel,AddConstraint,AddIndex) for op in migration.operations),'NON_ADDITIVE_OPERATION')
            require(tuple(op.name for op in migration.operations if type(op) is CreateModel) == MODELS[key[0]],'UNEXPECTED_MODELS')
        elif key[0] == 'dic_gratitude':
            require(len(migration.operations) == 5 and all(type(op) is AddField and op.model_name in ('asset','competition') for op in migration.operations),'NON_ADDITIVE_OPERATION')
        else:
            require(len(migration.operations) == 1 and type(migration.operations[0]) is RunPython,'UNEXPECTED_CATEGORY_SEED')
    for app in MODELS:
        require([name for label,name in targets if label == app][0] == '0001_initial','INITIAL_ORDER_MISMATCH')

def apply_additive(connection,expected):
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
            cursor.execute('SELECT pg_try_advisory_xact_lock(%s,%s)',LOCK)
            require(cursor.fetchone() == (True,),'MIGRATION_LOCK_BUSY')
        identity(connection,expected)
        executor = MigrationExecutor(connection)
        loader = executor.loader
        loader.check_consistent_history(connection)
        require(not loader.detect_conflicts(),'MIGRATION_GRAPH_CONFLICT')
        require(not (set(loader.applied_migrations)-set(loader.graph.nodes)-set(loader.replacements)),'UNKNOWN_RECORDED_MIGRATIONS')
        require(PREREQUISITE in loader.applied_migrations,'PREREQUISITE_MISSING')
        require(not set(BLOBS).intersection(loader.applied_migrations),'PARTIAL_OR_ALREADY_RECORDED')
        plan = executor.migration_plan(loader.graph.leaf_nodes())
        verify_plan(plan)
        models = [apps.get_model(app,name) for app,names in MODELS.items() for name in names]
        require(not ContentType.objects.using(alias).filter(app_label__in=MODELS).exists(),'PARTIAL_CONTENT_TYPES_PRESENT')
        with connection.cursor() as cursor:
            for model in models:
                cursor.execute('SELECT to_regclass(%s) IS NULL',['public.'+model._meta.db_table])
                require(cursor.fetchone() == (True,),'PARTIAL_SCHEMA_PRESENT')
        executor.migrate(loader.graph.leaf_nodes(),plan=plan)
        created_permissions = []
        for model in models:
            meta = model._meta
            ct = ContentType.objects.using(alias).create(app_label=meta.app_label,model=meta.model_name)
            permissions = [(f'{action}_{meta.model_name}',f'Can {action} {meta.verbose_name}') for action in meta.default_permissions]
            for codename,label in permissions+list(meta.permissions):
                created_permissions.append(Permission.objects.using(alias).create(content_type=ct,codename=codename,name=label))
        for permission in created_permissions:
            require(not permission.user_set.exists() and not permission.group_set.exists(),'UNEXPECTED_GRANT')
        refreshed = MigrationExecutor(connection)
        require(set(BLOBS).issubset(refreshed.loader.applied_migrations) and not refreshed.migration_plan(refreshed.loader.graph.leaf_nodes()),'POST_APPLY_PLAN_NOT_EMPTY')
        with connection.cursor() as cursor:
            for model in models:
                meta = model._meta
                columns = {col.name for col in connection.introspection.get_table_description(cursor,meta.db_table)}
                require(columns == {field.column for field in meta.local_fields},'TABLE_COLUMNS_MISMATCH')
                constraints = connection.introspection.get_constraints(cursor,meta.db_table)
                require(any(c.get('primary_key') for c in constraints.values()),'PRIMARY_KEY_MISSING')
                require(all(item.name in constraints for item in list(meta.constraints)+list(meta.indexes)),'NAMED_CONSTRAINT_OR_INDEX_MISSING')
                if model is apps.get_model('dic_presentations','Category'):
                    require(set(model.objects.using(alias).values_list('name',flat=True)) == CATEGORIES and model.objects.using(alias).count() == 8,'SEED_CATEGORY_MISMATCH')
                else:
                    require(not model.objects.using(alias).exists(),'NEW_TABLE_NOT_EMPTY')
    return 'FOUR_ADDITIVE_MIGRATIONS_SEVEN_TABLES_VERIFIED_NO_GRANTS'

def main():
    logging.disable(logging.CRITICAL)
    try:
        os.environ['DJANGO_SETTINGS_MODULE'] = 'config.settings.render'
        with open(os.devnull,'w') as sink,contextlib.redirect_stdout(sink),contextlib.redirect_stderr(sink):
            import django
            django.setup()
            from django.conf import settings
            from django.db import connection
            try:
                result = apply_additive(connection,validate_approval(os.environ,settings.SETTINGS_MODULE,connection.settings_dict))
            finally:
                connection.close()
        print('[dic-camp-libraries] '+result)
        return 0
    except Exception as exc:
        print('[dic-camp-libraries] STOP: '+(str(exc) if type(exc) is Stop else 'UNEXPECTED_FAILURE_REVIEW_PRIVATELY'),file=sys.stderr)
        return 1

if __name__ == '__main__':
    sys.exit(main())
