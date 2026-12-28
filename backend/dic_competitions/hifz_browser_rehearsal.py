"""Opt-in: python manage.py test dic_competitions.hifz_browser_rehearsal.
Uses disposable fixtures and six separate Chromium browser contexts. Install
Python Playwright first and set HIFZ_CHROMIUM to an available Chromium binary.
Drives actual API requests from browser pages, not the React UI.
"""
import os
from uuid import uuid4
from pathlib import Path

from django.contrib.auth import get_user_model
from django.contrib.auth.models import Permission
from django.test import LiveServerTestCase, override_settings
from django.urls import re_path
from django.views.static import serve
from config.urls import urlpatterns as app_urlpatterns

from dic.models import CampEdition
from . import recitation
from .models import Event


frontend = Path(__file__).resolve().parents[2] / 'dawana-platform' / 'dist'
urlpatterns = [
    *app_urlpatterns,
    re_path(r'^dic/competition/(?:participant|projector|judges)/[0-9a-f-]+/?$', lambda request, **_:
            serve(request, 'index.html', document_root=frontend)),
    re_path(r'^(?P<path>assets/[a-zA-Z0-9_./-]+|appearance.js|fonts.css|theme.css|fonts/[a-zA-Z0-9_./-]+|UthmanicHafs-v-3.0.ttf|dawana-official-logo.png|favicon.svg)$',
            serve, {'document_root': frontend}),
]


@override_settings(DIC_COMPETITIONS_ENABLED=True, ROOT_URLCONF=__name__)
class HifzBrowserRehearsal(LiveServerTestCase):
    def test_six_contexts(self):
        from playwright.sync_api import sync_playwright
        users = get_user_model().objects
        host = users.create_superuser('hifz-host', password='synthetic')
        judges = [users.create_user(f'hifz-reviewer-{i}', password='synthetic', is_staff=True) for i in range(3)]
        permission = Permission.objects.get(content_type__app_label='dic_competitions', codename='judge_event')
        for judge in judges:
            judge.user_permissions.add(permission)
        state = recitation.setup([judge.pk for judge in judges])
        state['question_scoring'] = True
        entries = [('one', [30], 10, 4), ('two', [1, 2], 15, 6), ('three', [3, 4, 5], 15, 6)]
        for entry, parts, _, _ in entries:
            recitation.register(state, entry, f'Contestant {entry}', parts)
        self.edition = CampEdition.objects.create(name='Synthetic rehearsal', year=2099, camp_start_date='2099-12-23', camp_end_date='2099-12-30', is_active=True)
        event = Event.objects.create(edition=self.edition, created_by=host, kind='quran',
                                     name='Synthetic Hifz rehearsal', state=state)
        official = f'/api/v1/dic/operations/competitions/events/{event.pk}/?edition={self.edition.pk}'
        desk = f'/api/v1/dic/competitions/judges/{event.pk}/'
        play = f'/api/v1/dic/competitions/play/{event.pk}/'
        csrf_endpoint = '/api/v1/dic/competitions/judges/csrf/'

        with sync_playwright() as pw:
            binary = os.environ.get('HIFZ_CHROMIUM')
            browser = pw.chromium.launch(executable_path=binary, args=['--no-sandbox', '--no-zygote', '--disable-gpu', '--disable-software-rasterizer'])
            contexts = [browser.new_context() for _ in range(6)]
            pages = [context.new_page() for context in contexts]
            for page in pages:
                response = page.goto(self.live_server_url + csrf_endpoint)
                self.assertEqual(response.status, 200)
            desk_tokens = {}
            def request(index, path, data=None, token=None, expected=200):
                if token is None and path == desk:
                    token = desk_tokens.get(index)
                status, result = pages[index].evaluate("""async ({path,data,token,csrfEndpoint}) => {
                    const headers = {};
                    if (token) headers.Authorization = 'Bearer '+token;
                    if (data) {
                        headers['Content-Type'] = 'application/json';
                        headers['X-CSRFToken'] = (await (await fetch(csrfEndpoint)).json()).csrfToken;
                    }
                    const response = await fetch(path,{method:data?'POST':'GET',headers,
                        body:data?JSON.stringify(data):undefined});
                    return [response.status, await response.json().catch(()=>null)];
                }""", dict(path=path, data=data, token=token, csrfEndpoint=csrf_endpoint))
                self.assertEqual(status, expected, result)
                return result

            request(0, '/api/v1/dic/operations/auth/login/', dict(username=host.username, password='synthetic'))
            def command(action, **extra):
                version = request(0, official)['version']
                return request(0, official, dict(action=action, version=version, **extra))

            shared = command('issue_shared_judges')
            projector = command('issue', role='display')['token']
            rendered = bool(os.environ.get('HIFZ_RENDERED_CHECK') == '1')
            if rendered:
                self.assertTrue((frontend / 'index.html').exists(), 'Build the real frontend before rendered checks.')
                pages[4].set_viewport_size(dict(width=390, height=844))
                pages[5].set_viewport_size(dict(width=1920, height=1080))
                pages[5].goto(f'{self.live_server_url}/dic/competition/projector/{event.pk}#{projector}')
                pages[4].goto(f'{self.live_server_url}/dic/competition/participant/{event.pk}')
                pages[4].get_by_role('alert').wait_for()
                self.assertEqual(pages[4].locator('[dir=rtl]').count(), 0)
            for index, judge in enumerate(judges, start=1):
                code = shared['codes'][str(judge.pk)]
                if rendered and index == 1:
                    pages[index].set_viewport_size(dict(width=390,height=844))
                    pages[index].goto(f'{self.live_server_url}/dic/competition/judges/{event.pk}#join={shared["token"]}')
                    pages[index].get_by_label('Judge code').fill(code)
                    pages[index].get_by_role('button',name='Join judging session').click()
                    pages[index].get_by_text('Waiting for the games master to start a recitation.').wait_for()
                    self.assertTrue(pages[index].evaluate('document.documentElement.scrollWidth <= window.innerWidth + 1'))
                    desk_tokens[index] = pages[index].evaluate(f'sessionStorage.getItem("dic-judge-invite:{event.pk}")')
                else:
                    desk_tokens[index] = request(index,desk+'join/',dict(code=code),token=shared['token'],expected=201)['token']
                self.assertEqual(request(index,desk)['judge_name'],judge.username)
            request(1, '/api/v1/dic/operations/auth/me/', expected=403)
            request(5, play, expected=404)
            request(2, desk, dict(action='publish'), expected=403)
            prior = None
            for entry, _, lines, count in entries:
                command('call', entry=entry)
                if prior:
                    request(4, play, token=prior, expected=404)
                participant = command('issue', role='participant')['token']
                prior = participant
                for slot in range(count):
                    select = dict(action='select', slot=slot)
                    if rendered and slot == 0:
                        pages[4].goto(f'{self.live_server_url}/dic/competition/participant/{event.pk}#{participant}')
                        pages[4].get_by_role('button', name='Question 1, available').click()
                        pages[4].get_by_text('Question 1 selected. Wait for the host.').wait_for()
                        self.assertTrue(pages[4].evaluate('document.documentElement.scrollWidth <= window.innerWidth + 1'))
                    else:
                        request(4, play, select, token=participant)
                    self.assertNotIn('passage', request(5, play, token=projector))
                    self.assertEqual(request(0, official)['selected_slot'], slot)
                    command('open_selected', entry=entry)
                    for index in (0, 1, 2, 3, 5):
                        view = request(index, official if index == 0 else desk if index <= 3 else play,
                                       token=projector if index == 5 else None)
                        self.assertEqual(len(view['passage']['lines']), lines)
                    if rendered and slot == 0:
                        pages[4].get_by_text('Question 1 is open.').wait_for()
                        self.assertEqual(pages[4].locator('[dir=rtl]').count(), 0)
                        pages[5].locator('[dir=rtl]').first.wait_for()
                        self.assertTrue(pages[5].evaluate('document.documentElement.scrollWidth <= window.innerWidth + 1'))
                    participant_view = request(4, play, token=participant)
                    self.assertFalse({'passage', 'errors', 'cursor', 'my_question', 'marks'} & participant_view.keys())
                    if slot == 0:
                        def mark(index, kind, cursor, action_id=None, operation='mark_question'):
                            action_id = action_id or str(uuid4())
                            result = request(index, desk, dict(action=operation, entry=entry, slot=slot,
                                                      kind=kind, cursor=cursor, action_id=action_id))
                            return action_id, result
                        # Send simultaneous different judges' requests from distinct cookie jars.
                        for browser_index, name in ((2, 'minor_tajweed'), (3, 'minor_tajweed')):
                            payload = dict(action='mark_question', entry=entry, slot=slot,
                                           kind=name, cursor=0, action_id=str(uuid4()))
                            pages[browser_index].evaluate('''({desk, csrf_endpoint, payload, token}) => {
                                window.pendingMark = fetch(csrf_endpoint).then(r=>r.json()).then(csrf=>fetch(desk,{
                                    method:'POST', headers:{'Content-Type':'application/json',
                                    'X-CSRFToken':csrf.csrfToken, Authorization:'Bearer '+token}, body:JSON.stringify(payload)})).then(r=>r.status);
                            }''', dict(desk=desk, csrf_endpoint=csrf_endpoint, payload=payload, token=desk_tokens[browser_index]))
                        for browser_index in (2, 3):
                            self.assertEqual(pages[browser_index].evaluate('window.pendingMark'), 200)
                        ident, _ = mark(2, 'hesitation', 0)
                        mark(2, 'hesitation', 0, ident)
                        self.assertEqual(request(2, desk)['my_question']['scores']['Fluency'], 9.5)
                        self.assertEqual(request(3, desk)['my_question']['scores']['Fluency'], 10)
                        request(2, desk, dict(action='undo_question', entry=entry, slot=slot, action_id=ident))
                        self.assertEqual(request(2, desk)['my_question']['scores']['Fluency'], 10)
                        mark(3, 'major_tajweed', 1)
                        pages[3].reload()
                        self.assertEqual(request(3, desk)['my_question']['scores']['Tajweed'], 27)
                        before = request(2, desk)['my_question']
                        private_id, _ = mark(1, 'judge_correction', 1)
                        self.assertEqual(request(2, desk)['my_question'], before)
                        self.assertEqual(request(1, desk)['interventions'], 0)
                        request(1, desk, dict(action='undo_question', entry=entry, slot=slot, action_id=private_id))
                        self.assertEqual(request(2, desk)['my_question'], before)
                        mark(1, 'self_correction', 0, operation='official_intervention')
                        for cursor in (1, 2, 3):
                            mark(1, 'judge_correction', cursor, operation='official_intervention')
                        self.assertEqual(request(1, desk)['interventions'], 3)
                        self.assertTrue(request(0, official)['closed'])
                    else:
                        request(1, desk, dict(action='complete_question', entry=entry, slot=slot))
                    self.assertNotIn('passage', request(5, play, token=projector))
                    for index in (1, 2, 3):
                        payload = dict(action='submit_question', entry=entry, slot=slot, voice=10)
                        request(index, desk, payload)
                        request(index, desk, payload)
                    self.assertEqual(request(0, official)['question_submissions'], 3)
                for index in (1, 2, 3):
                    self.assertEqual(len(request(index, desk)['my_review']), count)
                    payload = dict(action='submit_assessment', entry=entry)
                    if rendered and index == 1:
                        pages[index].get_by_role('button', name='Submit Assessment to Host').click()
                        pages[index].get_by_text('Assessment submitted privately to the host.', exact=False).wait_for()
                    else:
                        request(index, desk, payload)
                    request(index, desk, payload)
            self.assertNotIn('results', request(5, play, token=projector))
            command('finalize_results')
            self.assertNotIn('results', request(5, play, token=projector))
            command('publish')
            result = request(5, play, token=projector)['results']
            self.assertEqual(len(result), 3)
            self.assertEqual({row['name']: row['score'] for row in result},
                             {f'Contestant {entry}': round(93 - 4/(3*count), 2)
                              for entry, _, _, count in entries})
            self.assertTrue(all('id' not in row for row in result))
            browser.close()
