"""Finance release guard tests, including actual isolated PostgreSQL rehearsal."""
from importlib import import_module
from pathlib import Path
from unittest import TestCase, mock

from django.conf import settings
from django.db import connection, transaction
from django.test import TransactionTestCase

from config import dic_finance_0002_migration as release


class FinanceMigrationGuardTests(TestCase):
    def test_requires_render_exact_revision_approval_and_existing_database(self):
        env = {'RENDER': 'true', 'RENDER_GIT_COMMIT': 'a'*40,
               'DAWANA_FINANCE_LEDGER_RELEASE_COMMIT': 'a'*40,
               'DAWANA_FINANCE_LEDGER_APPROVAL': release.APPROVAL}
        config = {'NAME': 'dawana_db', 'USER': 'dawana_db_user', 'PORT': '5432', 'HOST': 'example.test'}
        release.validate_approval(env, 'config.settings.render', config)
        for key in env:
            with self.subTest(key=key), self.assertRaises(release.Stop):
                release.validate_approval({k: v for k, v in env.items() if k != key}, 'config.settings.render', config)
        for fields in ({'NAME': 'other'}, {'USER': 'other'}, {'PORT': '5433'}):
            with self.assertRaises(release.Stop):
                release.validate_approval(env, 'config.settings.render', {**config, **fields})
        with self.assertRaises(release.Stop):
            release.validate_approval(env, 'config.settings.ci', config)

    def test_exact_additive_and_forward_only_plan(self):
        app, name = release.TARGET
        migration = import_module(app + '.migrations.' + name).Migration(name, app)
        plan = [(migration, False)]
        release.verify_plan(plan)
        for invalid in ([], plan+plan, [(migration, True)]):
            with self.assertRaises(release.Stop):
                release.verify_plan(invalid)
        migration.operations = migration.operations[:-1]
        with self.assertRaises(release.Stop):
            release.verify_plan(plan)

    def test_build_never_promotes_approved_migration_runner(self):
        text = (Path(__file__).resolve().parents[1] / 'native-build.sh').read_text()
        block = text.split('${DAWANA_FINANCE_LEDGER_APPROVAL:-}', 1)[1].split('\nfi', 1)[0]
        self.assertIn('config.dic_finance_0002_migration', block)
        self.assertEqual(block.count('exit 1'), 2)
        self.assertNotIn('manage.py migrate', block)


class FinanceMigrationPostgresTests(TransactionTestCase):
    def test_rehearse_existing_entries_and_repeat_rejection(self):
        db = connection.settings_dict
        ci = settings.SETTINGS_MODULE == 'config.settings.ci' and db['USER'] == 'dawana_ci' and str(db['NAME']).startswith('test_dic_')
        local = (settings.SETTINGS_MODULE == 'config.settings.phase_a_postgres' and db['USER'] == 'phase_a_synthetic'
                 and str(db['PORT']) == '55483' and db['NAME'] == 'test_dic_core_20261112190000_50484153')
        if connection.vendor != 'postgresql' or db['HOST'] != '127.0.0.1' or not (ci or local):
            self.skipTest('Exact migration rehearsal requires the guarded disposable PostgreSQL settings.')
        from datetime import date
        from django.contrib.auth import get_user_model
        from django.contrib.auth.models import Permission
        from django.contrib.contenttypes.models import ContentType
        from django.db.migrations.executor import MigrationExecutor
        from dic.models import CampEdition
        from dic_finance.models import Category, Entry, ManualRevision

        actor = get_user_model().objects.create_user(username='synthetic-finance-migration', is_staff=True)
        permission = Permission.objects.get(content_type__app_label='dic_finance', codename='can_record_income_finance')
        actor.user_permissions.add(permission)
        edition = CampEdition.objects.create(name='Synthetic Finance migration', year=2090,
            camp_start_date=date(2090, 1, 1), camp_end_date=date(2090, 1, 10))
        category = Category.objects.create(edition=edition, name='Historical donation', kind='income')
        final = Entry.objects.create(edition=edition, category=category, title='Historical donation', amount_kobo=123456,
            date=date(2090, 1, 2), method='Cash', reference='historical-001', created_by=actor, status='approved',
            description='Past receipt information', receipt=b'%PDF-synthetic-receipt', receipt_type='application/pdf')
        draft = Entry.objects.create(edition=edition, category=category, title='Historical draft', amount_kobo=20000,
            date=date(2090, 1, 3), method='Cash', reference='historical-002', created_by=actor, status='draft')
        ids = {final.pk, draft.pk}
        permission_baseline = list(actor.user_permissions.values_list('pk', flat=True))
        with transaction.atomic():
            executor = MigrationExecutor(connection)
            previous = executor.loader.project_state([release.PREREQUISITE]).apps.get_model('dic_finance', 'Entry')
            columns = [field.column for field in previous._meta.local_fields]
            baseline = release.fingerprint_entries(connection, previous, columns)
            executor.migrate([release.PREREQUISITE])
            ContentType.objects.filter(app_label='dic_finance', model='manualrevision').delete()
            with mock.patch.object(release, 'identity') as verified:
                result = release.apply_additive(connection, {'synthetic': True})
                verified.assert_called_once()
                self.assertEqual(result, 'FINANCE_0002_ADDITIVE_SCHEMA_VERIFIED_EXISTING_RECORDS_UNCHANGED_NO_GRANTS')
                self.assertEqual(release.fingerprint_entries(connection, previous, columns), baseline)
                self.assertEqual(set(Entry.objects.filter(edition=edition).values_list('pk', flat=True)), ids)
                self.assertEqual(Entry.objects.get(pk=final.pk).amount_kobo, 123456)
                self.assertEqual(Entry.objects.get(pk=final.pk).receipt, b'%PDF-synthetic-receipt')
                self.assertEqual(Entry.objects.get(pk=draft.pk).status, 'draft')
                self.assertEqual(list(actor.user_permissions.values_list('pk', flat=True)), permission_baseline)
                self.assertFalse(ManualRevision.objects.exists())
                with self.assertRaises(release.Stop): release.apply_additive(connection, {'synthetic': True})
            transaction.set_rollback(True)
