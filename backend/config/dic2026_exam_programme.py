"""Owner-gated additive migration; never promotes a Render build."""
import contextlib
import hashlib
from importlib import import_module
import logging
import os
from pathlib import Path
import re
import sys
from config.integrated_schema_recovery import Stop, identity, require

APPROVAL = "APPROVE-DAWANA-DIC2026-EXAM-PROGRAMME"
TARGET = ("dic", "0053_exam_programme")
PREREQUISITE = ("dic", "0052_camper_recovery_permission")
BLOB = "d178143be145c8cd8c515d7b8072dcc4ad3250e1"
LOCK = (17428041, 53)
MODELS = ("ExamProgramme", "ExamProgrammeMark")


def validate_approval(env, module, config):
    require(module == "config.settings.render" and env.get("RENDER") == "true", "RENDER_REQUIRED")
    commit = env.get("RENDER_GIT_COMMIT", "")
    require(re.fullmatch("[a-f0-9]{40}", commit) and env.get("DAWANA_EXAM_PROGRAMME_RELEASE_COMMIT") == commit,
            "RELEASE_COMMIT_MISMATCH")
    require(env.get("DAWANA_EXAM_PROGRAMME_APPROVAL") == APPROVAL, "OWNER_APPROVAL_REQUIRED")
    require(config.get("NAME") == "dawana_db" and config.get("USER") == "dawana_db_user"
            and str(config.get("PORT") or "5432") == "5432", "DATABASE_IDENTITY_MISMATCH")
    return dict(database="dawana_db", role="dawana_db_user", cluster_id="7705861322388955175",
                host=str(config.get("HOST") or ""), port="5432")


def verify_plan(plan):
    from django.db.migrations import CreateModel
    require(len(plan) == 1 and not plan[0][1], "UNEXPECTED_PENDING_PLAN")
    migration = plan[0][0]
    require((migration.app_label, migration.name) == TARGET and migration.atomic, "UNEXPECTED_PENDING_PLAN")
    require(PREREQUISITE in migration.dependencies, "DEPENDENCY_CHANGED")
    raw = Path(import_module(migration.__class__.__module__).__file__).read_bytes()
    blob = hashlib.sha1(b"blob " + str(len(raw)).encode() + b"\x00" + raw).hexdigest()
    require(blob == BLOB, "MIGRATION_SOURCE_CHANGED")
    require(all(type(op) is CreateModel for op in migration.operations)
            and tuple(op.name for op in migration.operations) == MODELS
            and all(op.options.get("default_permissions") == () for op in migration.operations),
            "NON_ADDITIVE_OR_PERMISSION_OPERATION")


def apply_exact(connection, expected):
    from django.apps import apps
    from django.contrib.contenttypes.models import ContentType
    from django.contrib.auth.models import Permission
    from django.db import transaction
    from django.db.migrations.executor import MigrationExecutor
    alias = connection.alias
    with transaction.atomic(using=alias):
        with connection.cursor() as cursor:
            cursor.execute("SET LOCAL search_path = 'public'")
            cursor.execute("SET LOCAL lock_timeout = '5s'")
            cursor.execute("SET LOCAL statement_timeout = '60s'")
            cursor.execute("SELECT pg_try_advisory_xact_lock(%s,%s)", LOCK)
            require(cursor.fetchone() == (True,), "MIGRATION_LOCK_BUSY")
        identity(connection, expected)
        executor = MigrationExecutor(connection)
        loader = executor.loader
        loader.check_consistent_history(connection)
        require(not loader.detect_conflicts(), "MIGRATION_GRAPH_CONFLICT")
        require(not (set(loader.applied_migrations)-set(loader.graph.nodes)-set(loader.replacements)), "UNKNOWN_RECORDED_MIGRATIONS")
        require(PREREQUISITE in loader.applied_migrations, "PREREQUISITE_MISSING")
        plan = executor.migration_plan(loader.graph.leaf_nodes())
        verify_plan(plan)
        models = [apps.get_model("dic", name) for name in MODELS]
        require(not ContentType.objects.using(alias).filter(app_label="dic", model__in=[m._meta.model_name for m in models]).exists(),
                "PARTIAL_CONTENT_TYPES_PRESENT")
        with connection.cursor() as cursor:
            for model in models:
                cursor.execute("SELECT to_regclass(%s) IS NULL", ["public." + model._meta.db_table])
                require(cursor.fetchone() == (True,), "PARTIAL_SCHEMA_PRESENT")
        executor.migrate(loader.graph.leaf_nodes(), plan=plan)
        for model in models:
            content_type = ContentType.objects.using(alias).create(app_label="dic", model=model._meta.model_name)
            require(not Permission.objects.using(alias).filter(content_type=content_type).exists(), "UNEXPECTED_PERMISSION")
        refreshed = MigrationExecutor(connection)
        require(TARGET in refreshed.loader.applied_migrations and not refreshed.migration_plan(refreshed.loader.graph.leaf_nodes()),
                "POST_APPLY_PLAN_NOT_EMPTY")
        with connection.cursor() as cursor:
            for model in models:
                meta = model._meta
                columns = {column.name for column in connection.introspection.get_table_description(cursor, meta.db_table)}
                require(columns == {field.column for field in meta.local_fields}, "TABLE_COLUMNS_MISMATCH")
                constraints = connection.introspection.get_constraints(cursor, meta.db_table)
                require(any(c.get("primary_key") for c in constraints.values()), "PRIMARY_KEY_MISSING")
                require(all(c.name in constraints for c in meta.constraints), "NAMED_CONSTRAINT_MISSING")
                require(not model.objects.using(alias).exists(), "NEW_TABLE_NOT_EMPTY")
    return "0053_TWO_EMPTY_TABLES_VERIFIED_NO_GRANTS"


def main():
    logging.disable(logging.CRITICAL)
    try:
        os.environ["DJANGO_SETTINGS_MODULE"] = "config.settings.render"
        with open(os.devnull, "w") as sink, contextlib.redirect_stdout(sink), contextlib.redirect_stderr(sink):
            import django
            django.setup()
            from django.conf import settings
            from django.db import connection
            try:
                result = apply_exact(connection, validate_approval(os.environ, settings.SETTINGS_MODULE, connection.settings_dict))
            finally:
                connection.close()
        print("[dic-exam-programme] " + result)
        return 0
    except Exception as exc:
        print("[dic-exam-programme] STOP: " + (str(exc) if type(exc) is Stop else "UNEXPECTED_FAILURE_REVIEW_PRIVATELY"), file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
