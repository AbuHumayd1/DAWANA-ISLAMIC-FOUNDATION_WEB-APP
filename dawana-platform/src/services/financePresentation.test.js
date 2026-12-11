import test, { before, after } from 'node:test'
import assert from 'node:assert/strict'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'

let server, Overview, EntryForm
before(async () => {
  server = await createServer({ configFile: false, server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom' })
  const module = await server.ssrLoadModule('/src/pages/Finance.jsx')
  Overview = module.FinanceOverview; EntryForm = module.FinanceEntryForm
})
after(async () => { await server?.close() })
const summary = { registration_revenue_kobo: 10000, other_income_kobo: 3000,
  expenditure_kobo: 2000, net_position_kobo: 11000, approved_unpaid_kobo: 5000,
  approved_budget_kobo: 20000, remaining_budget_kobo: 18000 }
const render = (component, props) => renderToStaticMarkup(createElement(component, props))

test('overview contains exactly the three operational cash totals', () => {
  const html = render(Overview, { summary, permissions: { view_details: true, record_income: true, submit_expense: true } })
  assert.equal((html.match(/<article>/g) || []).length, 3)
  for (const label of ['Other money received', 'Total money received', 'Total money spent', 'Record money received', 'Record Expense', 'Recent transactions']) assert.ok(html.includes(label))
  for (const amount of ['30.00', '130.00', '20.00']) assert.ok(html.includes(amount))
  assert.doesNotMatch(html, /Money remaining|Registration revenue|Approvals, budgets/)
})

test('summary-only view disables entry actions and never renders supplied confidential rows', () => {
  const html = render(Overview, { summary: {}, permissions: {},
    entries: [{ id: 'private', title: 'confidential', kind: 'income', amount_kobo: 12345, date: '2026-01-01', status: 'approved' }] })
  assert.match(html, /disabled=""[^>]*>Record money received/)
  assert.match(html, /disabled=""[^>]*>Record Expense/)
  assert.doesNotMatch(html, /123\.45|confidential/)
  assert.match(html, /Unavailable/)
})

test('recording forms expose only amount, description and date', () => {
  for (const kind of ['income', 'expense']) {
    const html = render(EntryForm, { kind })
    const fields = [...html.matchAll(/name="([^"]+)"/g)].map(m => m[1])
    assert.deepEqual(fields, ['amount', 'title', 'date'])
    assert.match(html, /<input(?=[^>]*name="amount")(?=[^>]*required)[^>]*>/)
    assert.match(html, /<input(?=[^>]*name="date")(?=[^>]*required)[^>]*>/)
    const title = html.match(/<input[^>]*name="title"[^>]*>/)[0]
    assert.equal(title.includes('required'), kind === 'expense')
    assert.match(html, /Saved for approval/)
  }
})
