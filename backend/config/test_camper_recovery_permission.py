from importlib import import_module
from pathlib import Path
from unittest import TestCase
from config import dic2026_camper_recovery_permission as release


class CamperRecoveryPermissionGuardTests(TestCase):
    def test_only_exact_approved_render_revision(self):
        env = {'RENDER':'true', 'RENDER_GIT_COMMIT':'a'*40,
               'DAWANA_CAMPER_RECOVERY_APPROVAL':release.APPROVAL,
               'DAWANA_CAMPER_RECOVERY_RELEASE_COMMIT':'a'*40}
        config = {'NAME':'dawana_db','USER':'dawana_db_user','PORT':'5432','HOST':'db.example.test'}
        release.validate_approval(env, 'config.settings.render', config)
        for key in env:
            with self.subTest(key=key), self.assertRaises(release.Stop):
                release.validate_approval({k:v for k,v in env.items() if k != key}, 'config.settings.render', config)
        with self.assertRaises(release.Stop): release.validate_approval(env, 'config.settings.ci', config)
        with self.assertRaises(release.Stop): release.validate_approval(env, 'config.settings.render', {**config,'NAME':'other'})

    def test_only_state_only_single_forward_migration_is_allowed(self):
        migration = import_module('dic.migrations.' + release.TARGET[1]).Migration(release.TARGET[1], release.TARGET[0])
        release.verify_plan([(migration, False)])
        for plan in ([], [(migration, True)], [(migration, False),(migration,False)]):
            with self.assertRaises(release.Stop): release.verify_plan(plan)
        migration.operations = []
        with self.assertRaises(release.Stop): release.verify_plan([(migration,False)])

    def test_migration_build_never_promotes(self):
        code=(Path(__file__).resolve().parents[1]/'native-build.sh').read_text()
        block=code.split('${DAWANA_CAMPER_RECOVERY_APPROVAL:-}',1)[1].split('\nfi',1)[0]
        self.assertIn('config.dic2026_camper_recovery_permission',block)
        self.assertEqual(block.count('exit 1'),2)
        self.assertNotIn('manage.py migrate',block)
