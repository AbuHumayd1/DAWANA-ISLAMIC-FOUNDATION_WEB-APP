from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import patch
from . import engine, earned, recitation


class EarnedTests(TestCase):
    def setUp(self):
        self.s = recitation.setup([1,2])
        self.s.update(phase='reciting', current='a', earned=True, question_scoring=True,
                      entries=[dict(id=p,name=p,category='1 Juz') for p in 'ab'],
                      rounds={'a':[],'b':[]}, decks={'a':[[0,1]],'b':[[2,3]]})
        self.open()

    def open(self):
        s = self.s
        recitation.choose_question(s,s['current'],0)
        recitation.open_selection(s, dict(entry=s['current']))
        with patch.object(recitation,'passage',return_value=dict(lines=[['word']]*5)):
            earned.begin(s,100)
        self.r = s['rounds'][s['current']][-1]

    def grade(self, field, value, who='1'):
        earned.grade(self.s, who, dict(action='grade_sheet',entry='a',revision=self.r['revision'],
                                        sheet_version=self.r['sheets'].get(who,{}).get('version',0),
                                        field=field,value=value))

    def test_expiry_and_progression_with_missing_marks(self):
        self.assertEqual(self.s['deadline'],190)
        self.grade('lines',3)
        self.grade('fluency',10)
        self.grade('tajweed',10)
        for _ in range(3):
            self.grade('error','phrase')
        self.assertTrue(earned.expire(self.s,190))
        self.assertFalse(earned.expire(self.s,191))
        self.assertEqual(sum(earned.desk(self.s,'1')[0]['questions'][0]['scores'].values()),54)
        self.assertIsNone(earned.desk(self.s,'2')[0]['questions'][0]['scores'])
        recitation.apply(self.s,'call',dict(entry='b'))
        self.grade('lines',0,'2')
        for who in ('1','2'):
            earned.grade(self.s,who,dict(action='confirm_sheet',entry='a',
                                           versions=earned.versions([self.r],who)))
            self.assertEqual(len(engine.quran_results(self.s)),int(who=='2'))
        self.assertEqual(engine.quran_results(self.s)[0]['score'],27)

    def test_missing_zero_stale_and_undo(self):
        self.grade('lines',0)
        self.assertEqual(sum(earned.scores(self.r,self.r['sheets']['1']).values()),0)
        self.grade('undo',None)
        self.assertNotIn('1',self.r['submissions'])
        with self.assertRaises(engine.RuleError):
            earned.grade(self.s,'1',dict(entry='a',action='grade_sheet',revision=self.r['revision'],
                                         sheet_version=0,field='lines',value=3))

    def test_manual_grading_preserves_existing_rounds_and_panel_scores(self):
        # Finished automatic passages and their saved sheets stay unchanged.
        self.grade('lines',0)
        with self.assertRaises(engine.RuleError):
            earned.configure_grading(self.s,'manual')
        earned.close(self.s,'manual')
        self.assertTrue(earned.configure_grading(self.s,'manual'))
        self.assertEqual(self.r.get('grading_mode'),'automatic')
        self.assertEqual(earned.scores(self.r,self.r['sheets']['1'])['Memorisation'],0)
        recitation.apply(self.s,'call',dict(entry='b'))
        self.open()
        self.assertEqual(self.r['grading_mode'],'manual')
        self.assertEqual(earned.desk(self.s,'2')[-1]['questions'][0]['grading_mode'],'manual')
        marks={'Memorisation':54,'Accuracy':17.5,'Tajweed':9,'Fluency':8}
        def grade_manual(who, value, version=0, field='manual_marks'):
            earned.grade(self.s,who,dict(action='grade_sheet',entry='b',revision=self.r['revision'],
                                         sheet_version=version,field=field,value=value))
        for value in ({**marks,'Accuracy':21}, {**marks,'Tajweed':True}, {**marks,'Accuracy':17.2}, {'Memorisation':50}):
            with self.assertRaises(engine.RuleError):
                grade_manual('1',value)
        with self.assertRaises(engine.RuleError):
            grade_manual('1',4,field='lines')
        grade_manual('1',marks)
        self.assertEqual(earned.scores(self.r,self.r['sheets']['1']),marks)
        self.assertIsNone(earned.desk(self.s,'2')[-1]['questions'][0]['scores'])
        with self.assertRaises(engine.RuleError):
            grade_manual('1',marks)
        grade_manual('2',dict(Memorisation=40,Accuracy=10,Tajweed=5,Fluency=5))
        earned.close(self.s,'manual')
        for who in ('1','2'):
            earned.grade(self.s,who,dict(action='confirm_sheet',entry='b',versions=earned.versions([self.r],who)))
        self.assertAlmostEqual(engine.quran_results(self.s)[0]['score'],74.25)
        with self.assertRaises(engine.RuleError):
            grade_manual('1',marks,version=1)
        self.assertTrue(earned.configure_grading(self.s,'automatic'))

    def test_timer_pause_and_extension(self):
        engine.pause(self.s,120)
        engine.adjust_time(self.s,dict(seconds=25,extend=True),150)
        engine.resume(self.s,200)
        self.assertEqual(self.s['deadline'],295)
        earned.configure(self.s,dict(target='a',seconds=0,warning=15,urgent=3))
        self.assertEqual(earned.settings(self.s)['seconds'],0)

    def test_interventions_keep_lines(self):
        self.grade('lines',2.5)
        for _ in range(3):
            earned.control(self.s,dict(action='prompt_given',entry='a',revision=self.r['revision']),110)
        self.assertTrue(self.r['closed'])
        self.assertEqual(self.r['sheets']['1']['lines'],2.5)


class GameControlTests(TestCase):
    def test_classic_tie_and_private_review(self):
        s = engine.live_state([dict(id=1,correct=0,options=list('ABCD'),prompt='test',explanation='source')],10)
        s.update(format='classic', players={str(i):dict(label=str(i),score=0) for i in range(7)})
        engine.live_command(s,'start',100)
        engine.live_answer(s,'1',2,103)
        engine.live_answer(s,'2',0,104)
        engine.live_command(s,'resolve',111)
        engine.live_command(s,'leaderboard',112)
        def read():
            return engine.projection(s,'live','player',113,SimpleNamespace(pk=1))
        self.assertEqual(len(read()['leaderboard']),5)
        for role in ('host', 'display'):
            rows = engine.projection(s,'live',role,113)['leaderboard']
            self.assertEqual(len(rows),7)
            self.assertEqual(rows[:5],read()['leaderboard'])
            self.assertTrue(all(set(row)=={'label','score','rank','movement'} for row in rows))
        self.assertEqual(read()['feedback']['rank'],2)
        engine.live_command(s,'start',114)
        for _ in range(3):
            self.assertNotIn('review',read())
            engine.live_command(s,'reveal_place',115)
        self.assertNotIn('review',engine.projection(s,'live','display',116))
        self.assertEqual(read()['review']['rows'][0]['selected'],2)
        self.assertIsNone(engine.personal_review(s,'3')['rows'][0]['selected'])

    def test_full_shared_leaderboard_is_ranked_and_not_sent_to_players(self):
        for count in (21, 300):
            s = engine.live_state([dict(id=1,correct=0,options=list('ABCD'),prompt='test')],10)
            s.update(format='classic', players={
                str(i): dict(label=f'Camper {i:03}', score=i*10) for i in range(count)
            })
            engine.live_command(s,'start',100)
            self.assertNotIn('leaderboard',engine.projection(s,'live','display',101))
            engine.live_command(s,'resolve',111)
            self.assertNotIn('leaderboard',engine.projection(s,'live','display',111))
            engine.live_command(s,'leaderboard',112)
            for role in ('host','display'):
                rows=engine.projection(s,'live',role,113)['leaderboard']
                self.assertEqual(len(rows),count)
                self.assertEqual([row['score'] for row in rows],sorted((p['score'] for p in s['players'].values()),reverse=True))
                self.assertEqual([row['rank'] for row in rows],list(range(1,count+1)))
            self.assertEqual(len(engine.projection(s,'live','player',113,SimpleNamespace(pk=1))['leaderboard']),5)

    def test_reverse_steal_once(self):
        s = dict(phase='reveal',scores=[0,5],direct=10,steal=5,history=[
            dict(scores=[0,5],attempts=[dict(seat=0,correct=False),dict(seat=1,correct=True)])])
        engine.repair_quest(s,dict(mode='void',row=0),1)
        self.assertEqual(s['scores'],[0,0])
        with self.assertRaises(engine.RuleError):
            engine.repair_quest(s,dict(mode='void',row=0),2)


class FinalePresentationTests(TestCase):
    def test_opt_in_presentation_does_not_change_game_or_reveal(self):
        bank = [dict(id=1,correct=2,options=list('ABCD'),prompt='test')]
        for format_name in ('classic', 'sprint'):
            s = engine.live_state(bank, 10)
            s.update(format=format_name, players={'1': dict(label='Player',score=0)})
            engine.live_command(s, 'start', 100)
            standard = engine.projection(s, 'live', 'display', 101)
            self.assertEqual(standard.pop('presentation'), 'standard')
            s['presentation'] = 'grand_finale'
            finale = engine.projection(s, 'live', 'display', 101)
            self.assertEqual(finale.pop('presentation'), 'grand_finale')
            self.assertEqual(standard, finale)
            self.assertNotIn('correct', finale['question'])
            self.assertEqual(s['players']['1']['score'], 0)
