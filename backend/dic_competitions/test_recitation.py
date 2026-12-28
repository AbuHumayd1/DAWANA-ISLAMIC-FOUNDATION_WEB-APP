from unittest import TestCase as PureCase
from unittest.mock import patch
from django.test import TestCase, override_settings
from django.contrib.auth import get_user_model
from rest_framework.test import APIClient
from dic.test_participant_portal import PortalFixtures, TEST_DELIVERY
from . import engine, recitation as rec
from .models import Event, Audit


class PassageTests(PureCase):
    def test_every_juz(self):
        self.assertEqual(len(rec.verses()),6236)
        for j in range(1,31):
            for size in [10,15]:
                for a,b,_,_ in rec.candidates(j,size):
                    self.assertFalse(any(row[1] in rec.EXCLUDED for row in rec.verses()[a:b+1]))
        for j in range(1,31):
            for parts in ([j],[j,j%30+1],[j,j%30+1,(j+5)%30+1]):
                deck=rec.draw(parts)
                self.assertEqual(len(deck),4 if len(parts)==1 else 6)
                used=set()
                for first,last in deck:
                    row=rec.verses()[first]
                    self.assertIn(row[0],parts)
                    self.assertEqual(row[0],rec.verses()[last][0])
                    self.assertEqual(row[1].split(':')[0],rec.verses()[last][1].split(':')[0])
                    self.assertEqual(len(rec.passage([first,last])['lines']),10 if len(parts)==1 else 15)
                    span=set(range(row[3][0][0],rec.verses()[last][3][-1][0]+1))
                    self.assertFalse(used & span)
                    used.update(span)
                for part in parts:
                    self.assertEqual(sum(rec.verses()[i][0]==part for i,_ in deck),len(deck)//len(parts))

    def test_ayah_offsets_use_original_verified_word_metadata(self):
        for juz in (1, 15, 30):
            first, last = rec.draw([juz])[0]
            passage = rec.passage([first, last])
            expected = []
            offset = 0
            for _, reference, _, lines in rec.verses()[first:last+1]:
                expected.append([offset, reference])
                offset += sum(len(words) for _, words in lines)
            self.assertEqual(passage['ayah_starts'], expected)
            self.assertEqual(offset, sum(map(len, passage['lines'])))

    def test_closed_passage_revokes_automatic_writer(self):
        s = rec.setup([1, 2, 3])
        rec.register(s, 'a', 'Synthetic', [30])
        rec.apply(s, 'call', {'entry': 'a'})
        rec.apply(s, 'pick', {'entry': 'a', 'slot': 0})
        payload = dict(entry='a', slot=0, mode='start_auto', tracking_revision=0,
                       session='12345678-1234-1234-1234-123456789abc')
        s['question_scoring'] = True
        rec.configure_automatic_tracking(s, True)
        rec.apply_tracking(s, payload, 1)
        r = s['rounds']['a'][-1]
        rec.apply(s, 'complete_question', {'entry': 'a'})
        rec.revoke_automatic_tracking(s)
        self.assertEqual(rec.tracking_state(r), {'position': 0, 'paused': False, 'revision': 2})
        r['closed'] = False  # audited reopening cannot revive the previous writer
        with self.assertRaises(engine.RuleError):
            rec.apply_tracking(s, dict(payload, mode='auto_move', tracking_revision=2, position=2), 1)

    def test_automatic_lease_expires_without_mutating_scores(self):
        s = rec.setup([1, 2, 3])
        rec.register(s, 'a', 'Synthetic', [30])
        rec.apply(s, 'call', {'entry': 'a'})
        rec.apply(s, 'pick', {'entry': 'a', 'slot': 0})
        payload = dict(entry='a', slot=0, mode='start_auto', tracking_revision=0,
                       session='12345678-1234-1234-1234-123456789abc')
        s['question_scoring'] = True
        with self.assertRaises(engine.RuleError):
            rec.apply_tracking(s, payload, 1)
        rec.configure_automatic_tracking(s, True)
        with patch.object(rec, 'time', return_value=1000):
            rec.apply_tracking(s, payload, 1)
        r = s['rounds']['a'][-1]
        with patch.object(rec, 'time', return_value=1121):
            self.assertEqual(rec.tracking_state(r), {'position': 0, 'paused': False, 'revision': 1})
            with self.assertRaises(engine.RuleError):
                rec.apply_tracking(s, dict(payload, mode='auto_move', tracking_revision=1, position=2), 1)
            rec.apply_tracking(s, dict(payload, mode='move', tracking_revision=1, position=1), 2)
        self.assertEqual(rec.tracking_state(r), {'position': 1, 'paused': False, 'revision': 2})
        self.assertEqual(r['actions'], [])

    def test_automatic_relocation_requires_exact_current_position_and_session(self):
        s = rec.setup([1, 2, 3])
        rec.register(s, 'a', 'Synthetic', [30])
        rec.apply(s, 'call', {'entry': 'a'})
        rec.apply(s, 'pick', {'entry': 'a', 'slot': 0})
        s['question_scoring'] = True
        rec.configure_automatic_tracking(s, True)
        data = dict(entry='a', slot=0, session='12345678-1234-1234-1234-123456789abc')
        rec.apply_tracking(s, dict(data, mode='start_auto', tracking_revision=0), 1)
        r = s['rounds']['a'][-1]
        count = sum(map(len, rec.passage(s['decks']['a'][0])['lines']))
        self.assertGreater(count, 17)
        jump = dict(data, mode='auto_relocalize', position=count-1,
                    relocalized_from=0, tracking_revision=1)
        with self.assertRaises(engine.RuleError):
            rec.apply_tracking(s, dict(jump, relocalized_from=1), 1)
        with self.assertRaises(engine.RuleError):
            rec.apply_tracking(s, jump, 2)
        with self.assertRaises(engine.RuleError):
            rec.apply_tracking(s, dict(jump, position=count), 1)
        with self.assertRaises(engine.RuleError):
            rec.apply_tracking(s, dict(data, mode='start_auto', tracking_revision=1), 2)
        rec.apply_tracking(s, jump, 1)
        rec.apply_tracking(s, dict(jump, position=0, relocalized_from=count-1,
                                   tracking_revision=2), 1)
        self.assertEqual(rec.tracking_state(r)['position'], 0)
        self.assertEqual(r['actions'], [])
        rec.apply_tracking(s, dict(data, mode='move', tracking_revision=3, position=1), 2)
        with self.assertRaises(engine.RuleError):
            rec.apply_tracking(s, dict(jump, tracking_revision=4, relocalized_from=1), 1)
        self.assertEqual(rec.tracking_state(r), {'position': 1, 'paused': False, 'revision': 4})

    def test_microphone_rehearsal_is_fixed_verified_surah(self):
        rehearsal = rec.microphone_rehearsal_passage()
        self.assertEqual(rehearsal, rec.passage((0, 6)))
        self.assertEqual(rehearsal['start'], '1:1')
        self.assertEqual(rehearsal['end'], '1:7')
        self.assertEqual([ref for _, ref in rehearsal['ayah_starts']], [f'1:{n}' for n in range(1, 8)])

    def test_invalid(self):
        for parts in ([],[0],[1,1],[True],[31],[1,2,3,4],['1']):
            with self.assertRaises(engine.RuleError):
                rec.draw(parts)

    def test_exact_floor_and_judge_average(self):
        s=rec.setup([1,2])
        rec.register(s,'a','Name',[1,10,30])
        rec.apply(s,'call',{'entry':'a'})
        for i in range(6):
            rec.apply(s,'pick',dict(entry='a',slot=i))
            if not i:
                for _ in range(12):
                    rec.apply(s,'self_correction',dict(entry='a'))
            rec.apply(s,'complete_question',dict(entry='a'))
        s['marks']['a']={'1':dict(Tajweed=30,Fluency=10,Voice=10),'2':dict(Tajweed=29,Fluency=9,Voice=10)}
        self.assertEqual(engine.quran_results(s)[0]['score'],90.67)


@override_settings(DIC_COMPETITIONS_ENABLED=True, **TEST_DELIVERY)
class PortalRecitation(PortalFixtures,TestCase):
    def test_complete_session(self):
        staff=APIClient()
        host=get_user_model().objects.create_superuser(username='lead',password='test-only')
        staff.force_login(host)
        root='/api/v1/dic/operations/competitions/events/'
        edition=f'?edition={self.edition.pk}'
        created=staff.post(root+edition,dict(kind='quran',name='Recitation',guided=True,judge_ids=[host.pk]),format='json')
        self.assertEqual(created.status_code,201,created.data)
        pk=created.json()['id']
        path=root+pk+'/'+edition
        camper,_=self.login()
        url='/api/v1/dic/participant/quran/'
        def register(**details):
            return camper.post(url,dict(item_id=self.item.pk,event=pk,**details),content_type='application/json',HTTP_X_CSRFTOKEN=self.csrf(camper))
        self.assertEqual(register(parts=[1,1]).status_code,400)
        self.assertEqual(register(parts=[1,30]).json()['parts'],[1,30])
        self.assertEqual(register(withdraw=True).json()['parts'],[])
        self.assertEqual(register(parts=[30]).json()['parts'],[30])
        self.assertEqual(camper.get(url+f'?item_id={self.item.pk}').json()['parts'],[30])
        other=self.paid_order.items.exclude(pk=self.item.pk).get()
        response=camper.post(url,dict(item_id=other.pk,event=pk,parts=[4,9]),
                             content_type='application/json',HTTP_X_CSRFTOKEN=self.csrf(camper))
        self.assertEqual(response.status_code,200)
        entry=str(self.item.participant_id)
        def action(a,status=200,**extra):
            version=Event.objects.get(pk=pk).version
            r=staff.post(path,dict(action=a,version=version,entry=entry,**extra),format='json')
            self.assertEqual(r.status_code,status,r.data)
            return r.json()
        public=APIClient()
        public.credentials(HTTP_AUTHORIZATION='Bearer '+action('issue',role='display')['token'])
        def display():
            return public.get(f'/api/v1/dic/competitions/play/{pk}/').json()
        action('call')
        self.assertEqual(action('absent')['absent'],[entry])
        self.assertNotIn('absent',display())
        self.assertIsNone(display()['current'])
        action('publish',400)
        action('call',400)
        action('pause')
        action('resume')
        action('restore')
        action('call')
        self.assertNotIn('passage',display())
        self.assertEqual(register(parts=[2]).status_code,400)
        action('pick',slot=3)
        action('absent',400)
        action('judge',400,marks=rec.CRITERIA)
        action('follow',cursor=2)
        action('self_correction')
        action('judge_correction')
        action('judge_correction')
        closed=action('judge_correction')
        self.assertTrue(closed['closed'])
        self.assertEqual(closed['question_marks'],5.5)
        action('self_correction',400)
        self.assertFalse(action('undo')['closed'])
        action('judge_correction')
        view=display()
        self.assertFalse({'errors','cursor','passage','tracking'} & view.keys())
        for key in ['decks','entries','memory','remaining_marks','marks','actions','criteria','rounds','current_id']:
            self.assertNotIn(key,view)
        action('pick',400,slot=3)
        for slot in range(3):
            self.assertEqual(action('pick',slot=slot)['interventions'],0)
            action('complete_question')
        action('judge',marks=rec.CRITERIA)
        action('undo',400)
        action('publish',400)
        entry=str(other.participant_id)
        action('call')
        action('absent')
        action('publish')
        self.assertEqual(len(display()['results']),1)
        self.assertEqual(display()['results'][0]['score'],93)
        self.assertNotIn('id',display()['results'][0])
        self.assertEqual(Audit.objects.filter(event_id=pk,action='undo').count(),1)
