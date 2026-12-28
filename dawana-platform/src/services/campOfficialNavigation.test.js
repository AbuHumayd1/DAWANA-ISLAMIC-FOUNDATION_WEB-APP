import test, { before, after } from 'node:test'
import assert from 'node:assert/strict'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router-dom'
import { createServer } from 'vite'
import { visibleOperationsNavigation } from './operationsNavigation.js'

let server, Nav
before(async () => {
  server = await createServer({ configFile: false, server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom' })
  Nav = (await server.ssrLoadModule('/src/components/operations/OperationsNavigation.jsx')).default
})
after(async () => { await server?.close() })

// The actual Django group/session response is tested in dic.test_camp_official_access.
// Here exercise the rendered sidebar rather than testing a permission flag alone.
test('combined non-superuser camp official sees assigned routes without finance or audit', () => {
  const user = { can_access_campsite: true, permissions: {
    operations: true, check_in: true, ids: true, classes: true, announcements: true,
    edit_announcements: true, timetables: true, scores: true, record_scores: true,
    competitions: true, competition_host: true,
  } }
  const paths = visibleOperationsNavigation(user).map(item => item.to)
  const markup = renderToStaticMarkup(createElement(MemoryRouter, { initialEntries: ['/dic/operations'] },
    createElement(Nav, { user, onSelect: () => {} })))
  for (const route of ['', '/registration-overview', '/registrations', '/participants', '/houses', '/headcount',
    '/check-in', '/participant-ids', '/classes', '/timetables', '/announcements', '/competitions', '/scoring',
    '/individual-scoring', '/scoring-history']) {
    const path = `/dic/operations${route}`
    assert.ok(paths.includes(path), `${path} missing from available routes`)
    assert.equal(markup.split(`href="${path}"`).length - 1, 1, `${path} missing or duplicated in sidebar`)
  }
  for (const route of ['/finance', '/payments', '/reports', '/reporting-hub', '/activity']) {
    const path = `/dic/operations${route}`
    assert.ok(!paths.includes(path), `${path} wrongly available`)
    assert.ok(!markup.includes(`href="${path}"`), `${path} wrongly visible`)
  }
})
