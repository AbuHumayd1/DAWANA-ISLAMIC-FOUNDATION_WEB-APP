from datetime import datetime, time
from types import SimpleNamespace
from unittest.mock import patch
from zoneinfo import ZoneInfo
from django.test import SimpleTestCase
from rest_framework.test import APIRequestFactory, force_authenticate
from .live_display_api import LiveDisplayView, programme_projection


class LiveDisplayTests(SimpleTestCase):
    def test_schedule_boundaries_and_safe_fields(self):
        def row(pk, start, end):
            return SimpleNamespace(pk=pk, title='Activity', description='', time_label='Scheduled',
                                   location='Hall', certainty='confirmed', start_time=start,
                                   end_time=end, instructions='not projected')
        now = datetime(2026, 12, 23, 10, tzinfo=ZoneInfo('Africa/Lagos'))
        result = programme_projection([row(1,time(9),time(10)),row(2,time(10),time(11)),
                                       row(3,time(11),time(12)),row(4,None,None)],now)
        self.assertEqual([r['id'] for r in result['current']],[2])
        self.assertEqual([r['id'] for r in result['upcoming']],[3])
        self.assertNotIn('instructions',str(result))

    def test_staff_without_score_permission_cannot_query_presentation(self):
        user = SimpleNamespace(is_authenticated=True,is_active=True,is_staff=True,is_superuser=False,
                               has_perm=lambda p: p=='dic.can_view_dic_operations')
        request = APIRequestFactory().get('/api/v1/dic/operations/live-display/?edition=1')
        force_authenticate(request,user=user)
        with patch('dic.live_display_api._edition_from_request') as select:
            self.assertEqual(LiveDisplayView.as_view()(request).status_code,403)
            select.assert_not_called()
