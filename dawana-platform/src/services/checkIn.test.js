import test, { before, after } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'vite'
import { createElement } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { renderToStaticMarkup } from 'react-dom/server'
import { applyConfirmedCheckIn, checkInPath, checkInTime, initialCheckInPath } from './checkIn.js'
import { visibleOperationsGroups } from './operationsNavigation.js'

let server, Results
before(async () => {
  server = await createServer({ configFile: false, server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom' })
  Results = (await server.ssrLoadModule('/src/pages/CampCheckIn.jsx')).CheckInResults
})
after(async () => { await server?.close() })
const person = (values = {}) => ({ participant_id: 'synthetic-1', name: 'Aisha <Test>', registration_number: 'REG-TEST', participant_number: 'DIC-TEST',
  registration_status: 'confirmed', payment_status: 'paid', eligibility: { eligible: true, label: 'Verified and eligible' }, house: null, check_in: null, ...values })
const render = (row, values = {}) => renderToStaticMarkup(createElement(MemoryRouter, null, createElement(Results, { rows: [row], canCheckIn: true, busy: '', onCheckIn() {}, ...values })))

test('check-in search and pagination encode values and reject invalid edition/page', () => {
  const path = checkInPath('41', ' Aisha & Musa ', 2)
  const query = new URL(`https://example.test${path}`).searchParams
  assert.equal(query.get('edition'), '41')
  assert.equal(query.get('search'), 'Aisha & Musa')
  assert.equal(query.get('page'), '2')
  for (const edition of ['../', '0', '-1', 'a&b']) assert.throws(() => checkInPath(edition))
  for (const page of [0, -1, NaN, 1.5]) assert.throws(() => checkInPath('41', '', page))
  assert.throws(() => checkInPath('41', 'a'.repeat(201)))
})

test('initial bootstrap is scoped to an exact check-in route, view, search and page', () => {
  assert.equal(initialCheckInPath('/dic/operations/check-in', '?view=history&edition=41&search=A+B&page=2'), checkInPath('41','A B',2,'history'))
  assert.equal(initialCheckInPath('/dic/operations/check-in/', '?edition=99&page=2'), checkInPath('','',2))
  for (const route of ['/dic/operations/finance','/dic/operations/check-in/other']) assert.equal(initialCheckInPath(route,''),null)
  for (const query of ['?page=0','?view=invalid','?view=history&edition=NaN']) assert.equal(initialCheckInPath('/dic/operations/check-in',query),null)
})

test('Camp Check-in navigation appears once only for campsite staff', () => {
  const links = access => visibleOperationsGroups({ can_access_campsite: access, permissions: {} }).flatMap(group => group.items)
  assert.equal(links(false).filter(item => item.to.endsWith('/check-in')).length, 0)
  const allowed = links(true).filter(item => item.to.endsWith('/check-in'))
  assert.equal(allowed.length, 1)
  assert.equal(allowed[0].label, 'Camp Check-in')
  assert.equal(allowed[0].planned, undefined)
})

test('eligible pending-house participant has action and escaped participant data', () => {
  const markup = render(person())
  assert.match(markup, /Not yet arrived/)
  assert.match(markup, />Check In<\/button>/)
  assert.doesNotMatch(markup, /disabled=""/)
  assert.match(markup, /Aisha &lt;Test&gt;/)
  assert.match(markup, /href="\/dic\/operations\/participants\/synthetic-1"/)
  assert.doesNotMatch(markup, /REG-TEST|DIC-TEST/)
})

test('ineligible or busy participant cannot use the action; view-only staff have no action', () => {
  const ineligible = person({ eligibility: { eligible: false, label: 'Payment evidence needs review' } })
  assert.match(render(ineligible), /disabled=""/)
  assert.match(render(ineligible), /Payment evidence needs review/)
  assert.match(render(person(), { busy: 'synthetic-1' }), /Checking in…/)
  assert.match(render(person(), { busy: 'another-person' }), /disabled=""/)
  const viewOnly = render(person(), { canCheckIn: false })
  assert.doesNotMatch(viewOnly, /<button/)
  assert.match(viewOnly, /Not yet arrived/)
})

test('existing arrival shows original time and staff without another check-in button', () => {
  const markup = render(person({ house: 'House One', check_in: { time: '2026-12-20T08:30:00Z', staff: 'Arrival Staff' } }))
  assert.match(markup, /Checked in/)
  assert.doesNotMatch(markup, /By Arrival Staff/)
  assert.doesNotMatch(markup, /House One/)
  assert.doesNotMatch(markup, /<button/)
  assert.match(checkInTime('2026-12-20T08:30:00Z'), /09:30|9:30/)
})

test('only a confirmed arrival patches the named row and edition totals exactly once', () => {
  const checkIn = { time: '2026-12-25T15:02:00Z', staff: 'Arrival official' }
  const pending = person(), already = person({ participant_id: 'synthetic-2', check_in: checkIn })
  const snapshot = { page: 3, count: 75, totals: { registered: 110, checked_in: 70, not_yet_arrived: 40, needs_attention: 2 }, results: [pending, already] }
  const confirmed = applyConfirmedCheckIn(snapshot, pending.participant_id, checkIn)
  assert.deepEqual(confirmed.totals, { registered: 110, checked_in: 71, not_yet_arrived: 39, needs_attention: 2 })
  assert.equal(confirmed.count, snapshot.count)
  assert.equal(confirmed.page, snapshot.page)
  assert.deepEqual(confirmed.results[0].check_in, checkIn)
  assert.equal(confirmed.results[1], already)
  assert.equal(snapshot.results[0].check_in, null)
  assert.equal(applyConfirmedCheckIn(confirmed, pending.participant_id, { time: 'later', staff: 'Another official' }), confirmed)
  assert.equal(applyConfirmedCheckIn(snapshot, 'not-on-this-page', checkIn), snapshot)
})

test('pending arrival has row-local busy announcement without claiming confirmation', () => {
  const pending = render(person(), { busy: 'synthetic-1' })
  assert.match(pending, /aria-busy="true"/)
  assert.match(pending, /Recording arrival/)
  assert.doesNotMatch(pending, /Checked in/)
  const failed = render(person(), { actionError: { participantId: 'synthetic-1', message: 'Try again' } })
  assert.match(failed, /role="alert"[^>]*>Try again/)
  assert.match(failed, />Check In<\/button>/)
  assert.doesNotMatch(render(person({ check_in: { time: '2026-12-25T15:02:00Z', staff: 'Official' } }), { actionError: { participantId: 'synthetic-1', message: 'Try again' } }), /Try again/)
})
