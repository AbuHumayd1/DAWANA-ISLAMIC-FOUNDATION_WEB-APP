import test, { before, after } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'vite'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

let server, ParticipantBoard, Passage, RecitationDesk
before(async () => {
  server = await createServer({ configFile: false, server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom' })
  ParticipantBoard = (await server.ssrLoadModule('/src/components/competitions/HifzParticipant.jsx')).ParticipantBoard
  ;({ Passage, RecitationDesk } = await server.ssrLoadModule('/src/components/competitions/Recitation.jsx'))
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
