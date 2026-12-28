"""Opt-in six-context browser rehearsal using the real frontend and disposable DB."""
import os
import time
import statistics
from pathlib import Path

from django.contrib.auth import get_user_model
from django.test import LiveServerTestCase, override_settings
from django.urls import re_path
from django.views.static import serve
from config.urls import urlpatterns as application_urls
from dic.models import CampEdition
from .models import Event

frontend = Path(os.environ.get('HIFZ_PRACTICE_DIST', Path(__file__).resolve().parents[2] / 'dawana-platform' / 'dist'))
urlpatterns = [
    *application_urls,
    re_path(r'^dic/(?:operations/.*|competition/(?:participant|projector|judges)/[0-9a-f-]+)/?$', lambda request, **_:
            serve(request, 'index.html', document_root=frontend)),
    re_path(r'^(?P<path>assets/[a-zA-Z0-9_./-]+|appearance.js|fonts.css|theme.css|fonts/[a-zA-Z0-9_./-]+|UthmanicHafs-v-3.0.ttf|dawana-official-logo.png|favicon.svg)$',
            serve, {'document_root': frontend}),
]

@override_settings(DIC_COMPETITIONS_ENABLED=True, ROOT_URLCONF=__name__)
class LivePracticeBrowser(LiveServerTestCase):
    def test_standalone_room_from_host_entry_point(self):
        from playwright.sync_api import sync_playwright
        self.assertTrue((frontend/'index.html').exists())
        user = get_user_model().objects.create_superuser('practice-browser-host', password='synthetic-only')
        CampEdition.objects.create(name='Isolated practice',year=2099,camp_start_date='2099-12-23',
                                  camp_end_date='2099-12-31',is_active=True)
        with sync_playwright() as pw:
            browser = pw.chromium.launch(executable_path=os.environ.get('HIFZ_CHROMIUM','/usr/bin/chromium'),
                    args=['--no-sandbox','--no-zygote','--disable-dev-shm-usage','--disable-gpu'])
            contexts = [browser.new_context(viewport={'width':1440 if i in (0,5) else 390,
                                                       'height':900 if i in (0,5) else 844}) for i in range(6)]
            for context in contexts:
                context.route('**/*', lambda route: route.continue_() if route.request.url.startswith(self.live_server_url+'/') else route.abort())
            host, *others = [context.new_page() for context in contexts]
            judges, participant, projector = others[:3], others[3], others[4]
            host.goto(self.live_server_url+'/api/v1/dic/operations/auth/csrf/')
            logged = host.evaluate("""async ({username,password}) => {
                const csrf=(await (await fetch('/api/v1/dic/operations/auth/csrf/')).json()).csrfToken;
                return (await fetch('/api/v1/dic/operations/auth/login/',{method:'POST',headers:{
                    'Content-Type':'application/json','X-CSRFToken':csrf},body:JSON.stringify({username,password})})).status
            }""", {'username':user.username,'password':'synthetic-only'})
            self.assertEqual(logged,200)
            host.goto(self.live_server_url+'/dic/operations/competitions/quran')
            host.get_by_role('button',name='Practice competition',exact=True).click()
            host.get_by_role('heading',name='Qur’an practice',exact=True).wait_for()
            pk=host.url.rstrip('/').split('/')[-1]
            host.get_by_role('button',name='Create shared link',exact=True).click()
            shared_link=host.get_by_role('link',name='Open judges’ joining page')
            shared_link.wait_for()
            shared=host.evaluate(f'JSON.parse(sessionStorage.getItem("dic-host-shared-judge:{pk}"))')
            for index,judge in enumerate(judges,1):
                judge.goto(shared['url'])
                judge.get_by_label('Judge code').fill(shared['codes'][str(-index)])
                judge.get_by_role('button',name='Join judging session').click()
                judge.get_by_text('Waiting for the games master to start a recitation.').wait_for()
            host.get_by_role('button',name='Create projector link').click()
            projector_link=host.get_by_role('link',name='Open projector')
            projector_link.wait_for()
            projector.goto(projector_link.get_attribute('href'))
            host.get_by_role('button',name='Start recitation').click()
            host.get_by_role('button',name='Create contestant link').click()
            participant_link=host.get_by_role('link',name='Open contestant')
            participant_link.wait_for()
            participant.goto(participant_link.get_attribute('href'))
            participant.get_by_text('QUR’AN PRACTICE · NOT OFFICIAL').wait_for()
            participant.get_by_role('button',name='Question 1, available').click()
            self.assertEqual(participant.locator('[dir=rtl]').count(),0)
            self.assertEqual(projector.locator('[dir=rtl]').count(),0)
            host.get_by_role('button',name='Open question 1').click()
            participant.get_by_text('Question 1 is open.').wait_for()
            self.assertEqual(participant.locator('[dir=rtl]').count(),0)
            for page in [host,*judges,projector]:
                page.locator('.qr-passage [dir=rtl]').first.wait_for()
            host.get_by_role('button',name='Enable automatic tracking').click()
            host.get_by_label('Microphone source').wait_for()
            self.assertEqual(host.get_by_label('Microphone source').locator('option').all_text_contents(),
                             ['Host / external microphone','Participant’s own device'])
            # Independent contexts cannot share BroadcastChannel; time real
            # browser clicks through the persisted database to the projector.
            propagation = []
            for position in range(1,7):
                started=time.monotonic()
                host.get_by_role('button',name='Next word').click()
                projector.locator(f'.qr-current[data-word-index="{position}"]').wait_for()
                propagation.append((time.monotonic()-started)*1000)
            print(f'Independent projector manual tracking: {len(propagation)} clicks, median {statistics.median(propagation):.1f}ms, max {max(propagation):.1f}ms')
            for judge in judges:
                judge.locator('.qr-current[data-word-index="6"]').wait_for()
                self.assertFalse(judge.get_by_role('button',name='Create contestant link').count())
                self.assertFalse(judge.get_by_label('Microphone source').count())
            for page in [participant,*judges]:
                self.assertTrue(page.evaluate('document.documentElement.scrollWidth <= innerWidth + 1'))
            # Mark the highlighted word directly, with no extra selection tap.
            judges[1].get_by_role('button',name='Self-correction (−1)',exact=True).click()
            judges[1].get_by_text('Your deduction history (1)').wait_for()
            judges[0].get_by_role('button',name='Official judge correction (−2)',exact=True).click()
            for judge in judges:
                judge.get_by_text('Official interventions 1 of 3').wait_for()
            judges[0].get_by_role('button',name='Finish passage',exact=True).click()
            for judge in judges:
                judge.get_by_label('Voice (0–10)').fill('8')
                judge.get_by_role('button',name='Save question marks').click()
                judge.get_by_text('Your question marks are saved.',exact=False).wait_for()
            # The host can see the pending panel and two unused slots; only
            # after the required saves does the next question become selectable.
            participant.get_by_role('button',name='Question 2, available').click()
            host.get_by_role('button',name='Open question 2').click()
            participant.get_by_text('Question 2 is open.').wait_for()
            for judge in judges:
                judge.get_by_text('Question 2 of 4',exact=True).wait_for()
            host.get_by_role('button',name='Signal bell',exact=True).click()
            host.get_by_role('button',name='Finish passage',exact=True).click()
            for judge in judges:
                judge.get_by_label('Voice (0–10)').fill('8')
                judge.get_by_role('button',name='Save question marks').click()
                judge.get_by_text('Your question marks are saved.',exact=False).wait_for()
            host.get_by_role('button',name='Finish contestant early').wait_for()
            host.once('dialog', lambda dialog: dialog.accept())
            host.get_by_role('button',name='Finish contestant early').click()
            participant.get_by_text('Recitation complete. Thank you.').wait_for()
            self.assertEqual(participant.locator('[dir=rtl]').count(),0)
            for judge in judges:
                judge.get_by_role('button',name='Submit Assessment to Host').click()
                judge.get_by_text('Assessment submitted privately to the host.',exact=False).wait_for()
            host.get_by_role('button',name='Finalise reviewed results').click()
            host.get_by_role('button',name='Results finalised').wait_for()
            host.get_by_role('button',name='Disable automatic tracking').click()
            # All state changes are confined to this newly created rehearsal.
            browser.close()
        self.assertEqual(Event.objects.count(),1)
        self.assertTrue(Event.objects.get(pk=pk).state['live_practice'])
