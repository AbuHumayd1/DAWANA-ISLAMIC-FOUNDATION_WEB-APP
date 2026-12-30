import test, { before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router-dom'
import { createServer } from 'vite'
import { navigation, visibleOperationsNavigation, visibleOperationsGroups } from './operationsNavigation.js'

let server, pages, Nav, Metrics, MoreFilters, FilterActions
before(async () => {
  server = await createServer({ configFile: false, server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom' })
  pages = await server.ssrLoadModule('/src/pages/Operations.jsx')
  Nav = (await server.ssrLoadModule('/src/components/operations/OperationsNavigation.jsx')).default
  Metrics = (await server.ssrLoadModule('/src/pages/CampsiteFoundation.jsx')).CampsiteMetrics
  const controls = await server.ssrLoadModule('/src/components/operations/OperationsControls.jsx')
  MoreFilters = controls.MoreFilters; FilterActions = controls.FilterActions
})
after(async () => { await server?.close() })
const user = { can_access_campsite: true, permissions: { finance: true, ids: true, manage_ids: true, export_reports: true, audit: true, scores: true } }
const render = (Component, props = {}, route = '/dic/operations') => renderToStaticMarkup(createElement(MemoryRouter, { initialEntries: [route] }, createElement(Component, props)))

test('grouping preserves every allowed route once for all combinations of existing permissions', () => {
  for (let mask = 0; mask < 65536; mask++) {
    const permissions = Object.fromEntries(['finance','ids','manage_ids','export_reports','audit','scores','feedback','feedback_entry','welfare','timetables','classes','announcements','check_in','competitions','camper_account_recovery'].map((key,index) => [key, !!(mask & (1 << index))]))
    const profile = { permissions, can_access_campsite: !!(mask & 32768) }
    const flat = visibleOperationsNavigation(profile).map(item => item.to).sort()
    const grouped = visibleOperationsGroups(profile).flatMap(group => group.items.map(item => item.to)).sort()
    assert.deepEqual(grouped, flat)
    assert.equal(new Set(grouped).size, grouped.length)
  }
  assert.deepEqual(visibleOperationsGroups(user).map(group => group.label), ['Camp Overview','Participants & Registration','Camp Activities','Finance & Reports','Administration'])
  assert.equal(navigation.length, 25)
  for (const can_access_campsite of [true, false]) {
    for (const exam_roster of [true, false]) {
      const profile = { can_access_campsite, permissions: { classes: true, exam_roster } }
      const exams = visibleOperationsGroups(profile).flatMap(group => group.items).filter(item => item.to.endsWith('/exams'))
      assert.equal(exams.length, Number(can_access_campsite && exam_roster))
    }
  }
  assert.equal(visibleOperationsGroups({...user,permissions:{...user.permissions,gratitude:true}}).flatMap(group=>group.items).filter(item=>item.to.endsWith('/gratitude')).length,1)
  assert.equal(visibleOperationsNavigation({can_access_campsite:true,permissions:{competitions:false}}).some(item=>item.to.endsWith('/competitions')),false)
  const competitionUser = {can_access_campsite:true,permissions:{competitions:true}}
  assert.equal(visibleOperationsGroups(competitionUser).flatMap(group=>group.items).filter(item=>item.to.endsWith('/competitions')).length,1)
  assert.match(render(Nav,{user:competitionUser,onSelect:()=>{}},'/dic/operations/competitions'),/href="\/dic\/operations\/competitions"/)
  assert.ok(!navigation.some(item => item.to.endsWith('/feedback-submit')))
  assert.equal(navigation.some(item => item.to.endsWith('/assisted-registration')), false)
  assert.equal(navigation.filter(item => item.to === '/dic/operations/media-management').length, 0)
  assert.equal(navigation.filter(item => item.to === '/dic/operations/individual-scoring').length, 1)
  assert.equal(navigation.filter(item => item.to === '/dic/operations/scoring-history').length, 1)
  assert.equal(navigation.filter(item => item.to === '/dic/operations/check-in').length, 1)
  assert.equal(navigation.filter(item => item.to === '/dic/operations/headcount').length, 1)
  assert.equal(visibleOperationsNavigation({can_access_campsite:true,permissions:{check_in:false}}).some(item=>item.to.endsWith('/headcount')),false)
  assert.equal(visibleOperationsNavigation({can_access_campsite:true,permissions:{check_in:true}}).some(item=>item.to.endsWith('/headcount')),true)
})

test('executive sidebar renders semantic accordion headings, current-page state and no forbidden links', () => {
  const markup = render(Nav, { user, onSelect: () => {} }, '/dic/operations/finance')
  for (const label of ['Overview','Registrations','Camp Management','Identity','Scoring','Finance','Reports','Administration']) assert.ok(markup.includes(label))
  assert.equal((markup.match(/<h2 class="ops-executive-group-heading">/g) || []).length, 8)
  assert.equal((markup.match(/aria-expanded="true"/g) || []).length, 1)
  assert.match(markup, /aria-label="Find an Operations page"/)
  assert.match(markup, /aria-controls="ops-executive-group-5"/)
  assert.equal((markup.match(/href="\/dic\/operations\/finance"/g) || []).length, 1)
  for (const item of visibleOperationsNavigation(user)) assert.equal(markup.split(`href="${item.to}"`).length - 1, 1)
  assert.doesNotMatch(markup, /href="\/media-studio"|href="\/dic\/operations\/media-management"/)
  assert.equal((markup.match(/aria-current="page"/g) || []).length, 1)
  assert.equal((markup.match(/class="campsite-planned"/g) || []).length, 0)
  const restricted = render(Nav, { user: { permissions: {}, can_access_campsite: true } })
  for (const path of ['/finance','/payments','/activity','/id-printing','/participant-ids','/reports','/scoring','/individual-scoring','/scoring-history','/feedback','/feedback-submit','/welfare']) assert.equal(restricted.includes(`href="/dic/operations${path}"`), false)
})

test('the actual sidebar exposes Night of Gratitude only to the designated profile', () => {
  const route = '/dic/operations/gratitude'
  const owner = {can_access_campsite:true, permissions:{gratitude:true}}
  const markup = render(Nav,{user:owner,onSelect:()=>{}},route)
  assert.match(markup,/Camp Management/)
  assert.equal(markup.split('href="'+route+'"').length-1,1)
  assert.match(markup,/aria-current="page"[^>]*href="\/dic\/operations\/gratitude"|href="\/dic\/operations\/gratitude"[^>]*aria-current="page"/)
  assert.match(markup,/Night of Gratitude/)
  for(const permissions of [{},{competitions:true},{scores:true,media:true}]){
    const ordinary=render(Nav,{user:{can_access_campsite:true,permissions},onSelect:()=>{}},route)
    assert.doesNotMatch(ordinary,/Night of Gratitude|href="\/dic\/operations\/gratitude"/)
  }
})

test('overview shows only essential readiness cards with exact definitions and safe unavailable values', () => {
  const keys = ['awaiting_house_assignment','active_ids','additional_attendees','total_recorded_arrivals']
  const definitions = Object.fromEntries(keys.map(key => [key, `Exact definition for ${key}`]))
  const markup = render(Metrics, { metrics: { awaiting_house_assignment: 0, active_ids: 12, additional_attendees: null, total_recorded_arrivals: 3, attendance: null }, definitions })
  for (const definition of Object.values(definitions)) assert.ok(markup.includes(definition))
  assert.equal((markup.match(/data-metric=/g)||[]).length,4)
  assert.match(markup, /<strong>0<\/strong>/)
  assert.match(markup, /<strong>12<\/strong>/)
  assert.match(markup, /<strong>3<\/strong>/)
  assert.match(markup, /data-metric="additional_attendees"[^>]*><div class="ops-metric-copy"><span>Guests &amp; officials<\/span><strong class="ops-metric-unavailable">Unavailable<\/strong>/)
  assert.doesNotMatch(markup, /data-metric="(?:attendance|eligible_participants|checked_in|eligible_not_arrived)"|About these figures/)
})

test('secondary filters remain mounted with values and accessible apply and clear actions', () => {
  const markup = render(MoreFilters, { children: createElement('label', null, 'From', createElement('input', { type: 'date', defaultValue: '2026-12-23', name: 'date_from' })) })
  assert.match(markup, /<summary>More filters<\/summary>/)
  assert.match(markup, /type="date"[^>]*name="date_from"[^>]*value="2026-12-23"/)
  assert.doesNotMatch(markup, /<details[^>]* open|disabled=/)
  const actions = render(FilterActions, { onClear: () => {} })
  assert.match(actions, /type="submit">Apply filters/)
  assert.match(actions, /type="button">Clear filters/)
})

test('registration participant and payment pages preserve primary search and all filters in compact sections', () => {
  for (const component of [pages.RegistrationListPage, pages.ParticipantListPage, pages.PaymentsPage]) {
    const markup = render(component)
    assert.match(markup, /aria-label="Search"/)
    assert.match(markup, /<summary>More filters<\/summary>/)
    for (const field of ['Payment status','Category','House','From','To']) assert.ok(markup.includes(field))
    assert.match(markup, /Apply filters/)
    assert.match(markup, /Clear filters/)
  }
  const filtered = render(pages.RegistrationListPage, {}, '/dic/operations/registrations?q=Example&house=7&date_from=2026-12-23')
  assert.match(filtered, /value="Example"/)
  assert.match(filtered, /value="2026-12-23"/)
})

test('reports preserve Word and CSV choices and gated report types with collapsed optional filters', () => {
  const markup = render(pages.ReportsPage, { user })
  assert.match(markup, /<summary>Optional report filters<\/summary>/)
  assert.match(markup, /\.docx/); assert.match(markup, /\.csv/)
  assert.match(markup, /aria-pressed="true"/)
  assert.match(markup, /Download DOCX/)
  assert.doesNotMatch(markup, /\.xlsx|Download PDF/)
  const restricted = render(pages.ReportsPage, { user: { permissions: { export_reports: true } } })
  assert.doesNotMatch(restricted, /<option value="payments"/)
  const source = fs.readFileSync(new URL('../pages/Operations.jsx', import.meta.url), 'utf8')
  assert.match(source, /downloadOperationsReport\({ report, format, filters }\)/)
  assert.match(source, /setActive\(next\)/)
})

test('refined styles cover tablet and small mobile without body scroll locking or focus removal', () => {
  const css = fs.readFileSync(new URL('../pages/Operations.css', import.meta.url), 'utf8')
  assert.match(css, /\.ops-app :focus-visible/)
  assert.match(css, /@media \(prefers-reduced-motion:reduce\)/)
  assert.match(css, /\.ops-nav-group-links { grid-template-columns:minmax\(0,1fr\)/)
  assert.match(css, /\.ops-filter-actions > button { flex:1 1 130px/)
  assert.doesNotMatch(css, /body\s*{[^}]*overflow\s*:\s*hidden/)
})

test('Operations overview distinguishes attempted registrations from confirmed eligible campers', () => {
  const backend = fs.readFileSync(new URL('../../../backend/dic/operations_api.py', import.meta.url), 'utf8')
  const ui = fs.readFileSync(new URL('../pages/Operations.jsx', import.meta.url), 'utf8')
  const campsite = fs.readFileSync(new URL('../../../backend/dic/campsite_api.py', import.meta.url), 'utf8')
  // Both endpoints must derive confirmed campers from the same distinct,
  // authoritative eligibility snapshot, not the registration-attempt count.
  assert.match(backend, /confirmed_participants = len\(campsite_registration_snapshot\(edition\)\['eligible'\]\) if edition else 0/)
  assert.match(campsite, /def campsite_registration_snapshot\(edition\):[\s\S]*?eligibility = batch_operational_eligibility\(edition\)/)
  assert.match(campsite, /result = eligibility\(candidate\)[\s\S]*?if result\['eligible'\]:\s*eligible\.add\(item\.participant_id\)/)
  assert.match(campsite, /registration = campsite_registration_snapshot\(edition\)/)
  assert.match(campsite, /registered_participants=len\(seen\), eligible_participants=len\(eligible\)/)
  assert.match(ui, /title="Confirmed campers" value=\{metrics\.confirmed_participants\}/)
  assert.match(ui, /title="Registration attempts" value=\{metrics\.participants\}/)
  assert.match(ui, /max-width: 900px/)
})


test('registration-count cards explain eligibility without calling attempts attendance', () => {
  const ui = fs.readFileSync(new URL('../pages/Operations.jsx', import.meta.url), 'utf8')
  assert.ok(ui.indexOf('title="Confirmed campers"') < ui.indexOf('title="Registration attempts"'))
  assert.match(ui, /className="ops-count-explanation"/)
  assert.match(ui, /Registration attempts by category/)
  assert.match(ui, /Registration attempt activity/)
  assert.doesNotMatch(ui, /title="Individual participants" value=\{metrics\.participants\}/)
})

test('new scoring workspaces retain permission gates and never create a separate scoring ledger', () => {
  const source = fs.readFileSync(new URL('../pages/Operations.jsx', import.meta.url), 'utf8')
  const scoring = fs.readFileSync(new URL('../pages/HouseScoring.jsx', import.meta.url), 'utf8')
  const form = fs.readFileSync(new URL('../components/operations/ActivityAwardForm.jsx', import.meta.url), 'utf8')
  const menu = render(Nav, { user })
  for (const route of ['/individual-scoring','/scoring','/scoring-history']) {
    assert.match(source, new RegExp('path="' + route.slice(1) + '"'))
    assert.ok(menu.includes('href="/dic/operations' + route + '"'))
  }
  assert.match(source, /<HouseScoring user=\{user\} mode="individual"/)
  assert.match(source, /<HouseScoring user=\{user\} mode="history"/)
  assert.match(scoring, /mode === 'individual'/)
  assert.match(scoring, /mode === 'history' && <section className="ops-panel"/)
  assert.match(form, /Choose a checked-in camper/)
  assert.match(form, /individualHouseRoster\(options\?\.members/)
  assert.match(form, /disabled=\{beforeCamp \|\| !options\.ready \|\| !options\.storage_ready \|\| !awards/)
  assert.match(form, /activityScoringPath\(edition\)/)
  assert.match(scoring, /activityScoringPath\(data\.edition\.id\)/)
  assert.doesNotMatch(source, /import MediaManagement from/)
  assert.match(source, /path="media-management" element=\{<Navigate to="\/media-studio" replace/)
})

test('comprehensive camp report exposes a labelled section without adding a nested main landmark', () => {
  const source = fs.readFileSync(new URL('../pages/AftercampReport.jsx', import.meta.url), 'utf8')
  assert.match(source, /<section className="aftercamp-page" aria-labelledby="aftercamp-heading">/)
  assert.match(source, /<h1 id="aftercamp-heading">Comprehensive camp report<\/h1>/)
  assert.doesNotMatch(source, /<\/?main\b/)
})


test('operations login defaults masked with a non-submitting, named password toggle and remasks on submit', () => {
  const source = fs.readFileSync(new URL('../pages/Operations.jsx', import.meta.url), 'utf8')
  const login = source.slice(source.indexOf('function LoginPage('), source.indexOf('function BrandLockup('))
  assert.match(login,/\[passwordVisible, setPasswordVisible\] = useState\(false\)/)
  assert.match(login,/type=\{passwordVisible \? 'text' : 'password'\}/)
  assert.match(login,/autoComplete="current-password"/)
  assert.match(login,/type="button" aria-label=\{passwordVisible \? 'Hide password' : 'Show password'\}/)
  assert.match(login,/aria-pressed=\{passwordVisible\}/)
  assert.match(login,/setPasswordVisible\(false\)\s+await onSubmit\(username, password\)/)
  assert.doesNotMatch(login,/localStorage|sessionStorage|console\./)
})
