import test from 'node:test'
import assert from 'node:assert/strict'
import { financePath, naira, entryActions, financeSections, receivedKobo, recentFinanceRows, amountKobo, amountInput, expenseTotal, reportFilters, rangeValid, localFinanceDay, canChangeTransaction, transactionStatus, acknowledgedFinanceSummary } from './finance.js'

test('finance paths require an edition and encode filters', () => {
  for (const id of ['', '0', '-1', 'a&b']) assert.throws(() => financePath(id))
  assert.equal(financePath(2, { q: 'x&y' }), '/finance/?edition=2&q=x%26y')
})
test('finance formats exact kobo and never invents unavailable totals', () => {
  assert.match(naira(12345), /123\.45/)
  assert.match(naira(-100), /1\.00/)
  assert.equal(naira(null), 'Unavailable')
})
test('expense approval and cash confirmation are independent', () => {
  assert.deepEqual(entryActions({ status: 'submitted', kind: 'expense' }, {}), [])
  assert.deepEqual(entryActions({ status: 'submitted', kind: 'expense' }, { approve: true }), ['approve', 'reject', 'cancel'])
  assert.deepEqual(entryActions({ status: 'approved', kind: 'expense' }, { confirm_payment: true }), ['pay'])
  assert.deepEqual(entryActions({ status: 'approved', kind: 'income' }, { confirm_payment: true }), [])
})
test('paid entries can only be reversed with reconciliation authority', () => {
  assert.deepEqual(entryActions({ status: 'paid', kind: 'expense' }, { approve: true }), [])
  assert.deepEqual(entryActions({ status: 'paid', kind: 'expense' }, { reconcile: true }), ['reverse'])
})
test('finance offers all operational subsections within the existing module', () => {
  assert.deepEqual(financeSections, ['Overview', 'Transactions', 'Reports'])
})

test('received display combines only backend receipt totals and refuses unavailable or unsafe values', () => {
  assert.equal(receivedKobo({ registration_revenue_kobo: 10001, other_income_kobo: 234 }), 10235)
  assert.equal(receivedKobo({ registration_revenue_kobo: 0, other_income_kobo: 0 }), 0)
  assert.equal(receivedKobo({}), null)
  assert.equal(receivedKobo({ registration_revenue_kobo: 100, other_income_kobo: null }), null)
  assert.equal(receivedKobo({ registration_revenue_kobo: Number.MAX_SAFE_INTEGER, other_income_kobo: 1 }), null)
})

test('recent rows retain server-verified adjusted income and original workflow statuses without mutating records', () => {
  const payment = { id: 'p', date: '2026-01-01', amount_kobo: 10000, verified_kobo: 8000, status: 'successful' }
  const pending = { id: 'q', date: '2026-01-03', amount_kobo: 90000, verified_kobo: 0, status: 'pending', excluded_reason: 'order_not_paid' }
  const expense = { id: 'e', date: '2026-01-02', kind: 'expense', amount_kobo: 2000, status: 'approved' }
  const before = JSON.stringify([payment, pending, expense])
  const rows = recentFinanceRows([payment, pending], [expense])
  assert.deepEqual(rows.map(row => row.date), ['2026-01-03', '2026-01-02', '2026-01-01'])
  assert.equal(rows[0].amount_kobo, 0)
  assert.match(rows[0].status, /Not received/)
  assert.equal(rows[1].status, 'approved')
  assert.equal(rows[2].amount_kobo, 8000)
  assert.equal(rows[2].record, payment)
  assert.equal(JSON.stringify([payment, pending, expense]), before)
  assert.deepEqual(recentFinanceRows(), [])
  assert.equal(recentFinanceRows([], Array.from({ length: 12 }, (_, id) => ({ ...expense, id }))).length, 10)
})

test('allocation previews use exact integer kobo, never rounding invalid values', () => {
  assert.equal(amountKobo('100000.00'), 10000000)
  assert.equal(amountKobo('0.01'), 1)
  assert.equal(amountInput(12345), '123.45')
  for (const value of ['', '0', '-1', '1.234', '1e4', 'Infinity', '90071992547409900']) assert.equal(amountKobo(value), null, value)
  assert.equal(expenseTotal([{ amount:'45000' }, { amount:'15000' }, { amount:'20000' }]), 8000000)
  assert.equal(10000000 - expenseTotal([{ amount:'45000' }, { amount:'15000' }, { amount:'20000' }]), 2000000)
  assert.equal(expenseTotal([{ amount:'2.001' }]), null)
  assert.equal(expenseTotal([{ amount:'0.10' }, { amount:'0.20' }]), 30)
})
test('report filters never inherit transaction search or type, and Lagos date defaults correctly', () => {
  const range = { date_from:'2026-12-25', date_to:'2026-12-26', q:'food', kind:'expense', page:'2' }
  assert.deepEqual(reportFilters('range', range), { date_from:'2026-12-25', date_to:'2026-12-26' })
  assert.deepEqual(reportFilters('all', range), {})
  assert.equal(rangeValid(range), true)
  assert.equal(rangeValid({ date_from:'2026-12-26', date_to:'2026-12-25' }), false)
  assert.equal(localFinanceDay(new Date('2026-12-25T23:30:00Z')), '2026-12-26')
})
test('transaction mutation capabilities fail closed and nonfinal statuses do not appear as received', () => {
  const permissions = { view_details:true, edit_manual_income:true, edit_manual_expenses:true }
  assert.equal(canChangeTransaction({ kind:'registration', can_edit:true }, permissions), false)
  assert.equal(canChangeTransaction({ kind:'expense', can_edit:true }, permissions), true)
  assert.equal(canChangeTransaction({ kind:'income', can_edit:false }, permissions), false)
  assert.equal(canChangeTransaction({ kind:'income', can_edit:true }, { edit_manual_income:true }), false)
  assert.equal(transactionStatus({ kind:'registration', verified_kobo:0 }), 'Not received')
  assert.equal(transactionStatus({ kind:'income', status:'draft' }), 'Draft · review')
  assert.equal(transactionStatus({ kind:'expense', status:'approved' }), 'Approved · unpaid')
  assert.equal(transactionStatus({ kind:'expense', status:'paid' }), 'Recorded')
})

test('manual acknowledgement uses only complete authoritative totals, never provisional values', () => {
  const summary = { registration_revenue_kobo: 10000, other_income_kobo: 3000, total_income_kobo: 13000,
    expenditure_kobo: 2000, available_balance_kobo: 11000 }
  assert.equal(acknowledgedFinanceSummary({ summary }), summary)
  assert.equal(acknowledgedFinanceSummary({ id:'legacy' }), null)
  assert.equal(acknowledgedFinanceSummary({ summary: { ...summary, available_balance_kobo: null } }), null)
})
