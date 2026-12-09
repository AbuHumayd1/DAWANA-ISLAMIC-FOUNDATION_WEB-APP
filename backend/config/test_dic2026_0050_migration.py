from importlib import import_module
from pathlib import Path
from unittest import TestCase
from unittest.mock import patch

from config import dic2026_0050_migration as release


class Dic2026MigrationContracts(TestCase):
    def setUp(self):
        self.env = dict(RENDER='true', RENDER_GIT_COMMIT='a'*40,
                        DAWANA_0050_RELEASE_COMMIT='a'*40,
                        DAWANA_0050_APPROVAL=release.APPROVAL,
                        DAWANA_0050_BACKUP_SHA256='b'*64,
                        DAWANA_0050_RESTORE_VERIFIED='yes')
        self.config = dict(NAME='dawana_db', USER='dawana_db_user', PORT='5432',
                           HOST='db.example.test')

    def test_unpinned_backup_refused(self):
        with patch.object(release, 'APPROVED_BACKUP_SHA256', ''):
            with self.assertRaisesRegex(release.Stop, 'FRESH_BACKUP_NOT_PINNED'):
                release.validate_approval(self.env, 'config.settings.render', self.config)

    def test_all_authorization_fields_required(self):
        with patch.object(release, 'APPROVED_BACKUP_SHA256', 'b'*64):
            release.validate_approval(self.env, 'config.settings.render', self.config)
            for key in self.env:
                with self.subTest(key=key), self.assertRaises(release.Stop):
                    release.validate_approval({k:v for k,v in self.env.items() if k != key},
                                              'config.settings.render', self.config)
            with self.assertRaises(release.Stop):
                release.validate_approval(self.env, 'config.settings.render',
                                          {**self.config, 'NAME':'other'})

    def test_only_exact_forward_plan(self):
        plan = [(import_module('dic.migrations.'+name).Migration(name, app), False)
                for app, name in release.EXPECTED]
        release.verify_plan(plan)
        for invalid in ([], plan[:1], plan[::-1], [(plan[0][0], True), plan[1]], plan+plan):
            with self.assertRaises(release.Stop):
                release.verify_plan(invalid)
        plan[0][0].operations = []
        with self.assertRaises(release.Stop):
            release.verify_plan(plan)

    def test_build_never_promotes_migration_candidate(self):
        build = (Path(__file__).resolve().parents[1] / 'native-build.sh').read_text()
        block = build.split('if [[ "${DAWANA_0050_APPROVAL:-}"', 1)[1].split('\nfi', 1)[0]
        self.assertIn('config.dic2026_0050_migration', block)
        self.assertEqual(block.count('exit 1'), 2)
        self.assertNotIn('manage.py migrate', block)
