from types import SimpleNamespace

from django.test import SimpleTestCase

from .views import sync_response


class SyncProjectionTests(SimpleTestCase):
    def request(self, token=None):
        return SimpleNamespace(method='GET', query_params={} if token is None else {'sync': token})

    def test_draft_and_participant_legacy_clock_compatibility(self):
        for state in ({'phase':'draft','version':0}, {'role':'participant','version':0,'count':4}):
            legacy = sync_response(self.request(),state)
            self.assertEqual(legacy.data,state)
            first = sync_response(self.request('full'),state)
            self.assertIsInstance(first.data['server_time'],float)
            second = sync_response(self.request(first.data['sync_revision']),state)
            self.assertTrue(second.data['unchanged'])
            self.assertEqual(second['Cache-Control'],'no-store')

    def test_same_event_version_changed_authorized_metadata_invalidates_digest(self):
        state = {'role':'host','version':0,'judge_access':{'1':{'recently_seen':False}}}
        first = sync_response(self.request('full'),state)
        changed = {**state,'judge_access':{'1':{'recently_seen':True}}}
        second = sync_response(self.request(first.data['sync_revision']),changed)
        self.assertNotIn('unchanged',second.data)
        self.assertNotEqual(second.data['sync_revision'],first.data['sync_revision'])
        self.assertEqual(sync_response(self.request('invalid☃'),changed).data['judge_access'],changed['judge_access'])

    def test_version_only_mutation_is_compact_but_fresh(self):
        state = {'role':'display','version':1,'phase':'reciting'}
        first = sync_response(self.request('full'),state)
        next_state = {**state, 'version':2}
        second = sync_response(self.request(first.data['sync_revision']),next_state)
        self.assertTrue(second.data['unchanged'])
        self.assertEqual(second.data['version'],2)
        self.assertEqual(second.data['sync_revision'], first.data['sync_revision'])
        self.assertNotIn('phase',second.data)
        no_version = {'phase':'draft'}
        versionless = sync_response(self.request('full'),no_version)
        second = sync_response(self.request(versionless.data['sync_revision']),no_version)
        self.assertTrue(second.data['unchanged'])
        self.assertNotIn('version',second.data)
