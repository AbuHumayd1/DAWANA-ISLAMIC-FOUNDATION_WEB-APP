import test, { before, after } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'vite'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

let server, ParticipantBoard, Passage, RecitationDesk, JudgeInvitations, QuestFixturePicker, judgingWord, QuestionProgress
before(async () => {
  // Match the browser build's ESM handling for ZXing when SSR loads the host panel.
  // Node 22 cannot infer all named exports from ZXing's CommonJS entry point.
  server = await createServer({ configFile: false, ssr: { noExternal: ['@zxing/library'] }, server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom' })
  ParticipantBoard = (await server.ssrLoadModule('/src/components/competitions/HifzParticipant.jsx')).ParticipantBoard
  ;({ Passage, RecitationDesk, judgingWord, QuestionProgress } = await server.ssrLoadModule('/src/components/competitions/Recitation.jsx'))
  ;({ JudgeInvitations, QuestFixturePicker } = await server.ssrLoadModule('/src/components/competitions/CompetitionCentre.jsx'))
})
after(async () => { await server?.close() })

test('participant presents one-tap numbered choices and never renders passage, reference or marks', () => {
  const game = { current: { name: 'Synthetic contestant', category: 'One Juz' }, count: 4,
    used: [0], selected_slot: 2, phase: 'reciting', closed: true,
    passage: { lines: [['PRIVATE_TEXT']], start: 'PRIVATE_REFERENCE' }, my_question: { voice: 'PRIVATE_MARK' } }
  const render = props => renderToStaticMarkup(createElement(ParticipantBoard, { game, connected: true, ...props }))
  const selected = render({})
  assert.match(selected, /Question 3 selected/)
  assert.match(selected, /Question 1, completed/)
  assert.doesNotMatch(selected, /PRIVATE_/)
  assert.match(render({game:{...game,selected_slot:null}}), /aria-label="Question 2, available">2/)
  assert.match(render({connected:false}), /Reconnecting/)
})

test('projector passage renders all lines RTL, without private correction styling or references', () => {
  const lines = Array.from({length:15}, (_, n) => [`line-${n+1}`])
  const game = { current: { name:'Synthetic contestant', category:'Two Ajzā’' }, question_number:4,
    passage:{ lines, start:'PRIVATE_REF', end:'PRIVATE_REF' }, cursor:1, errors:[1] }
  const html = renderToStaticMarkup(createElement(Passage, {game, publicView:true}))
  assert.match(html, /dir="rtl" lang="ar"/)
  assert.match(html, /line-15/)
  assert.match(html, /Two Ajzā’ · Question 4/)
  assert.doesNotMatch(html, /NaN/)
  assert.doesNotMatch(html, /PRIVATE_REF|qr-current|qr-error|<button/)
})

test('all assigned question-scoring judges have correction and completion controls', () => {
  const game = { id: 'test', guided: true, question_scoring: true, phase: 'reciting',
    current_id: 'entry', current: { name: 'Synthetic contestant' }, judges: 3, slot: 0,
    count: 4, interventions: 2, passage: { lines: [['word']] },
    my_question: { undo_action_id: 'known' } }
  const markup = is_lead => renderToStaticMarkup(createElement(RecitationDesk,
    { game: { ...game, is_lead }, busy: false, host: false }))
  assert.equal(markup(false), markup(true))
  assert.match(markup(false), /Judge-corrected mistakes 2 of 3/)
  assert.match(markup(false), /Judge correction \(−2\)/)
  assert.match(markup(false), /Self-correction \(−1\)/)
  assert.match(markup(false), /Finish passage/)
  assert.doesNotMatch(markup(false), /Open question/)
})

test('Manage Judges starts with one collective desk and supports adding judges without staff credentials', () => {
  const game={id:'demo',phase:'ready',question_scoring:true,judge_ids:[],judge_slots:{}}
  const html=renderToStaticMarkup(createElement(JudgeInvitations,{game,busy:false,roster:{judges:[]}}))
  assert.match(html,/Manage Judges/)
  assert.match(html,/Judge 1 name/)
  assert.match(html,/Lead judge 1/)
  assert.doesNotMatch(html,/Judge 2 name|Username|Password|Email/)
  assert.match(html,/Add judge/)
  assert.match(html,/Save judges &amp; generate invitations/)
  assert.match(html,/type="submit"[^>]*disabled/)
})
test('Manage Judges preserves already assigned names and indicates connection and submission status', () => {
  const game={id:'demo',phase:'ready',question_scoring:true,judge_ids:[-4,-3,-2],lead_id:-4,
    judge_slots:{'-4':'Zayd','-3':'Umar','-2':'Amr'},judge_access:{'-4':{id:84,recently_seen:true},'-3':{id:85,recently_seen:false}},
    judge_submissions:[-2]}
  const html=renderToStaticMarkup(createElement(JudgeInvitations,{game,busy:false,roster:{judges:[]}}))
  assert.match(html,/value="Zayd"/)
  assert.match(html,/value="Umar"/)
  assert.match(html,/Zayd · Lead/)
  assert.match(html,/Connected/)
  assert.match(html,/Disconnected/)
  assert.match(html,/Submitted/)
  assert.match(html,/Copy all invitations/)
  assert.match(html,/Regenerate invitation/)
  assert.doesNotMatch(html,/https?:\/\//)
})
test('new independent assessment gives every judge private corrections and only lead official intervention controls', () => {
  const game = {id:'test',guided:true,question_scoring:true,private_scoring:true,phase:'reciting',
    current_id:'entry',current:{name:'Synthetic contestant'},judges:3,slot:0,count:4,interventions:2,
    passage:{lines:[['word']]},my_question:{undo_action_id:'mine',official_undo_action_id:'official',
      scores:{Memorisation:10,Tajweed:7},actions:[{id:'mine',kind:'self_correction',cursor:0}]}}
  const markup=is_lead=>renderToStaticMarkup(createElement(RecitationDesk,{game:{...game,is_lead},busy:false,host:false}))
  for(const html of [markup(false),markup(true)]){
    assert.match(html,/Private assessment/)
    assert.match(html,/Official interventions 2 of 3/)
    assert.match(html,/Undo private deduction/)
    assert.match(html,/Your deduction history/)
  }
  assert.doesNotMatch(markup(false),/Official judge correction|Undo official intervention|Finish passage/)
  assert.match(markup(true),/Official judge correction/)
  assert.match(markup(true),/Undo official intervention/)
  assert.match(markup(true),/Finish passage/)
})
test('named judges can be removed before the first recitation only', () => {
  const game={id:'demo',phase:'ready',question_scoring:true,judge_ids:[-4,-3,-2,-1],lead_id:-4,
    judge_slots:{'-4':'Zayd','-3':'Umar','-2':'Amr','-1':'Bilal'}}
  const render=props=>renderToStaticMarkup(createElement(JudgeInvitations,{game:{...game,...props},busy:false,roster:{judges:[]}}))
  assert.match(render({}),/>Remove judge</)
  assert.doesNotMatch(render({phase:'reciting'}),/>Remove judge</)
  assert.match(render({judge_ids:[-4,-3,-2]}),/>Remove judge</)
  assert.match(render({judge_ids:[-4]}),/Create shared link/)
  assert.doesNotMatch(render({phase:'reciting',judge_ids:[-4]}),/>Remove judge</)
})

test('Quest fixture picker lists only server-authorised pending fixtures and never active/completed fixtures', () => {
  const game = {phase:'between',match:1,available_fixtures:[1,3],pairings:Array.from({length:4},(_,i)=>[{name:'House '+(i*2)},{name:'House '+(i*2+1)}])}
  const html = renderToStaticMarkup(createElement(QuestFixturePicker,{game,busy:false,action:()=>{}}))
  assert.match(html,/House 6 vs House 7/)
  assert.doesNotMatch(html,/House 0|House 2|House 4/)
  assert.match(renderToStaticMarkup(createElement(QuestFixturePicker,{game,busy:true})),/disabled=""/)
  for(const blocked of [{...game,available_fixtures:[]},{...game,phase:'finished'},{...game,single_match:true}]) {
    assert.equal(renderToStaticMarkup(createElement(QuestFixturePicker,{game:blocked})),'')
  }
})

test('judge final assessment review is explicit and only shows own saved marks', () => {
  const game={id:'test',guided:true,question_scoring:true,phase:'reciting',
    current_id:'entry',current:{name:'Synthetic contestant'},judges:3,count:4,slot:3,
    passage:{lines:[['word']]},closed:true,my_question:{submitted:true},
    my_assessment:{Memorisation:45,Tajweed:29,Fluency:10,Voice:9},
    my_review:[{number:1,Memorisation:11.25,Tajweed:29,Fluency:10,Voice:9}]}
  const render=game=>renderToStaticMarkup(createElement(RecitationDesk,{game,host:false,busy:false}))
  assert.match(render(game),/Submit Assessment to Host/)
  assert.match(render(game),/Total: 93/)
  const done=render({...game,my_assessment_submitted:true})
  assert.doesNotMatch(done,/Submit Assessment to Host/)
  assert.match(done,/Assessment submitted privately/)
})

test('judge can explicitly select a word or use an already moved reading position; no initial or paused default', () => {
  const game = {passage:{lines:[['one','two'],['three']]},tracking:{position:1,revision:0}}
  assert.equal(judgingWord(game),null)
  assert.deepEqual(judgingWord(game,0),{index:0,text:'one',selected:true})
  game.tracking.revision=1
  assert.deepEqual(judgingWord(game),{index:1,text:'two',selected:false})
  assert.deepEqual(judgingWord(game,2),{index:2,text:'three',selected:true})
  game.tracking.paused=true
  assert.equal(judgingWord(game),null)
  assert.equal(judgingWord(game,99),null)
})
test('compact marking controls display current target and score scales; lead private memory remains available separately', () => {
  const game = {id:'test',guided:true,question_scoring:true,private_scoring:true,phase:'reciting',
    current_id:'entry',current:{name:'Synthetic contestant'},judges:3,slot:0,count:4,interventions:0,
    passage:{lines:[['word','tracked']],start:'1:1',end:'1:2'},tracking:{position:1,revision:1},
    my_question:{scores:{Memorisation:12.5,Tajweed:30,Fluency:10}}}
  const render = (props={}) => renderToStaticMarkup(createElement(RecitationDesk,
    {game:{...game,...props},host:false,busy:false}))
  const ordinary=render(), lead=render({is_lead:true})
  assert.match(ordinary,/Highlighted word/)
  assert.match(ordinary,/lang="ar" dir="rtl">tracked/)
  assert.match(ordinary,/12.5<small> \/ 12.5/)
  assert.match(ordinary,/<button[^>]*qr-deduct[^>]*>Self-correction/)
  assert.doesNotMatch(ordinary,/Official judge correction|Private memorisation correction/)
  assert.match(lead,/Private memorisation correction/)
  assert.match(lead,/Official judge correction/)
  assert.match(lead,/Reading position controls/)
  assert.match(render({tracking:{position:0,revision:0}}),/Tap the word to mark a correction/)
  assert.match(render({tracking:{position:0,revision:0}}),/<button[^>]*qr-deduct[^>]*disabled=""[^>]*>Self-correction/)
  assert.doesNotMatch(render({closed:true,my_question:{submitted:true,voice:8,scores:game.my_question.scores}}),/qr-deduct|Finish passage|Save question marks/)
})

test('host sees named judges blocking next question; completed questions remain visible and early finish requires server permission', () => {
  const game={id:'q',kind:'quran',phase:'reciting',count:4,used:[0],slot:0,closed:true,passage:{lines:[['word']]},judges:3,
    judge_ids:[-1,-2,-3],judge_slots:{'-1':'Amina','-2':'Bilal','-3':'Zayd'},judge_submissions:[-1,-3],question_submissions:2,
    can_select:false,can_finish_early:false,answered_count:1}
  const render=(overrides={})=>renderToStaticMarkup(createElement(QuestionProgress,{game:{...game,...overrides},busy:false}))
  const waiting=render()
  assert.match(waiting,/Waiting for judges to save this question/)
  assert.match(waiting,/Amina<\/b><small data-saved="true">Saved/)
  assert.match(waiting,/Bilal<\/b><small data-saved="false">Save pending/)
  assert.match(waiting,/aria-label="Question 2, available"[^>]*disabled/)
  assert.doesNotMatch(waiting,/Finish contestant early/)
  const ready=render({can_select:true,can_finish_early:true,judge_submissions:[-1,-2,-3],question_submissions:3})
  assert.match(ready,/Finish contestant early/)
  assert.match(ready,/aria-label="Question 1, completed"[^>]*disabled/)
  assert.doesNotMatch(ready,/aria-label="Question 2, available"[^>]*disabled/)
  const active=render({closed:false,question_submissions:0,judge_submissions:[],can_finish_early:false})
  assert.match(active,/Signal bell/)
  assert.match(active,/Finish passage/)
  const early=render({early_finished:true,can_select:false,can_finish_early:false,assessment_submissions:[-1]})
  assert.match(early,/Waiting for final assessments/)
  assert.match(early,/Bilal<\/b><small data-saved="false">Final pending/)
  assert.match(early,/aria-label="Question 2, skipped"[^>]*disabled/)
  assert.doesNotMatch(early,/Finish contestant early|Open question/)
})
test('early finish participant view does not expose passage and cannot pick unused number',()=>{
  const game={current:{name:'Synthetic contestant'},count:4,used:[0],selected_slot:null,slot:0,phase:'reciting',closed:true,early_finished:true,
    can_select:false,passage:{lines:[['PRIVATE_TEXT']]}}
  const html=renderToStaticMarkup(createElement(ParticipantBoard,{game,connected:true}))
  assert.match(html,/Recitation complete\. Thank you/)
  assert.match(html,/aria-label="Question 2, skipped"[^>]*disabled/)
  assert.doesNotMatch(html,/PRIVATE_TEXT/)
})
test('judge receives visible configured guide and explicitly chooses voice before saving',()=>{
  const game={id:'q',guided:true,question_scoring:true,private_scoring:true,phase:'reciting',current_id:'entry',
    current:{name:'Contestant'},count:4,slot:0,judges:3,passage:{lines:[['word']]},my_question:{scores:{Memorisation:12.5,Tajweed:30,Fluency:10}},deductions:{hesitation:1}}
  const render=(overrides={})=>renderToStaticMarkup(createElement(RecitationDesk,{game:{...game,...overrides},host:false,busy:false,markFeedback:'Deduction saved.'}))
  assert.match(render(),/Deductions save with each tap/)
  assert.match(render(),/Hesitation<\/dt><dd>−1/)
  assert.match(render(),/Deduction saved\./)
  const closed=render({closed:true})
  assert.match(closed,/Rate the contestant’s voice/)
  assert.match(closed,/aria-label="Quick voice scores"/)
  assert.match(closed,/<button type="submit" disabled="" class="cc-primary">Save question marks/)
  assert.match(render({closed:true,my_question:{submitted:true,voice:7}}),/Waiting for the next question/)
})
