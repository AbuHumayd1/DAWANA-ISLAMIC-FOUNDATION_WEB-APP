from importlib import import_module
from pathlib import Path
from unittest import TestCase, mock
from django.test import TransactionTestCase
from django.db import connection, transaction
from django.conf import settings
from config import dic_camp_libraries_migrations as release

class CampLibraryMigrationGuardTests(TestCase):
    def test_owner_approval_requires_exact_render_revision_and_database(self):
        env={'RENDER':'true','RENDER_GIT_COMMIT':'a'*40,'DAWANA_CAMP_LIBRARIES_RELEASE_COMMIT':'a'*40,'DAWANA_CAMP_LIBRARIES_APPROVAL':release.APPROVAL}
        config={'NAME':'dawana_db','USER':'dawana_db_user','PORT':'5432','HOST':'example.test'}
        release.validate_approval(env,'config.settings.render',config)
        for key in env:
            with self.subTest(key=key),self.assertRaises(release.Stop):
                release.validate_approval({k:v for k,v in env.items() if k!=key},'config.settings.render',config)
        with self.assertRaises(release.Stop): release.validate_approval(env,'config.settings.ci',config)
        with self.assertRaises(release.Stop): release.validate_approval(env,'config.settings.render',{**config,'NAME':'other'})

    def test_exact_forward_plan(self):
        plan=[(import_module(app+'.migrations.'+name).Migration(name,app),False) for app,name in release.BLOBS]
        release.verify_plan(plan)
        for invalid in (plan[:-1],plan+plan[:1],[(plan[0][0],True)]+plan[1:],list(reversed(plan))):
            with self.assertRaises(release.Stop): release.verify_plan(invalid)
        plan[0][0].operations=[]
        with self.assertRaises(release.Stop): release.verify_plan(plan)

    def test_build_is_deliberately_non_promoting(self):
        code=(Path(__file__).resolve().parents[1]/'native-build.sh').read_text()
        block=code.split('${DAWANA_CAMP_LIBRARIES_APPROVAL:-}',1)[1].split('\nfi',1)[0]
        self.assertIn('config.dic_camp_libraries_migrations',block)
        self.assertEqual(block.count('exit 1'),2)
        self.assertNotIn('manage.py migrate',block)

class CampLibraryMigrationPostgresTests(TransactionTestCase):
    def test_rehearse_exact_additive_migration_and_repeated_apply_on_disposable_ci(self):
        if connection.vendor!='postgresql' or settings.SETTINGS_MODULE!='config.settings.ci' or not connection.settings_dict['NAME'].startswith('test_dic_'):
            self.skipTest('Exact migration rehearsal is restricted to disposable PostgreSQL CI.')
        from django.contrib.auth import get_user_model
        from django.contrib.auth.models import Permission
        from django.contrib.contenttypes.models import ContentType
        from django.db.migrations.executor import MigrationExecutor
        from dic.models import CampEdition
        from datetime import date
        owner=get_user_model().objects.create_user(username='synthetic-existing-release-owner',is_staff=True)
        existing=Permission.objects.get(content_type__app_label='dic',codename='can_view_dic_operations')
        owner.user_permissions.add(existing)
        edition=CampEdition.objects.create(name='Migration rehearsal',year=2090,camp_start_date=date(2090,1,1),camp_end_date=date(2090,1,10))
        baseline=list(owner.user_permissions.values_list('pk',flat=True))
        # Only in the guarded, disposable test DB. Outer rollback restores schema
        # and keeps every production identity check intact.
        with transaction.atomic():
            executor=MigrationExecutor(connection)
            executor.migrate([(app,None) for app in release.MODELS])
            ContentType.objects.filter(app_label__in=release.MODELS).delete()
            with mock.patch.object(release,'identity') as verify:
                result=release.apply_additive(connection,{'synthetic':True})
                verify.assert_called_once()
                self.assertEqual(result,'FOUR_ADDITIVE_MIGRATIONS_SEVEN_TABLES_VERIFIED_NO_GRANTS')
                self.assertEqual(list(owner.user_permissions.values_list('pk',flat=True)),baseline)
                self.assertTrue(CampEdition.objects.filter(pk=edition.pk).exists())
                self.assertFalse(owner.user_permissions.filter(content_type__app_label__in=release.MODELS).exists())
                with self.assertRaises(release.Stop): release.apply_additive(connection,{'synthetic':True})
            transaction.set_rollback(True)
