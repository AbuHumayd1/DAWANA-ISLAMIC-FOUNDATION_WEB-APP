import test, { before, after } from 'node:test'
import assert from 'node:assert/strict'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'

let server, Overview, EntryForm, EditForm, Reports, Detail, History, pageFromWorkspace, listQuery
before(async () => {
  server = await createServer({ configFile: false, server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom' })
  const module = await server.ssrLoadModule('/src/pages/Finance.jsx')
  Overview = module.FinanceOverview; EntryForm = module.FinanceEntryForm
  EditForm = module.FinanceEditForm; Reports = module.FinanceReports; Detail = module.TransactionDetail; History = module.TransactionHistory; pageFromWorkspace = module.workspacePage; listQuery = module.financeListQuery
})
after(async () => { await server?.close() })
const summary = { registration_revenue_kobo: 10000, other_income_kobo: 3000, total_income_kobo: 13000,
  expenditure_kobo: 2000, available_balance_kobo: 11000, net_position_kobo: 11000, opening_balance_kobo: 0,
  closing_balance_kobo: 11000, approved_unpaid_kobo: 5000, approved_budget_kobo: 20000, remaining_budget_kobo: 18000 }
const render = (component, props) => renderToStaticMarkup(createElement(component, props))

test('overview shows four server totals, available balance and two direct recording actions', () => {
  const html = render(Overview, { summary, permissions: { view_details: true, record_final_income: true, record_final_expenses: true } })
  assert.equal((html.match(/<article>/g) || []).length, 4)
  for (const label of ['Registration revenue', 'Other income', 'Total income', 'Total expenses', 'Available balance', 'Record income', 'Record expenses', 'Recent transactions']) assert.ok(html.includes(label), label)
  for (const amount of ['100.00', '30.00', '130.00', '20.00', '110.00']) assert.ok(html.includes(amount), amount)
  assert.doesNotMatch(html, /Approved budget|Approved unpaid/)
  assert.doesNotMatch(html, /disabled=""/)
})

test('summary-only or draft-only permissions never expose rows or permit final posting', () => {
  for (const permissions of [{}, { record_final_income: true, record_final_expenses: true }]) {
    const html = render(Overview, { summary: {}, permissions,
      transactions: [{ id: 'private', title: 'confidential', kind: 'income', amount_kobo: 12345, date: '2026-01-01', status: 'approved' }] })
    assert.match(html, /disabled=""[^>]*>＋ Record income/)
    assert.match(html, /disabled=""[^>]*>＋ Record expenses/)
    assert.doesNotMatch(html, /123\.45|confidential/)
    assert.match(html, /Unavailable/)
  }
  const draft = render(Overview, { summary, permissions: { view_details: true, record_income: true, submit_expense: true } })
  assert.match(draft, /disabled=""[^>]*>＋ Record income/)
  assert.match(draft, /disabled=""[^>]*>＋ Record expenses/)
})

test('income form records the approved fields and no draft stage', () => {
  const html = render(EntryForm, { kind: 'income' })
  const fields = [...html.matchAll(/name="([^"]+)"/g)].map(m => m[1])
  assert.deepEqual(fields, ['amount', 'date', 'source_category', 'payee', 'description'])
  assert.match(html, /<input(?=[^>]*name="amount")(?=[^>]*required)[^>]*>/)
  assert.match(html, /<input(?=[^>]*name="date")(?=[^>]*required)[^>]*>/)
  assert.match(html, /Donation.*Sponsorship.*Other income/)
  assert.match(html, /Received from.*optional/)
  assert.match(html, /Save income/)
  assert.doesNotMatch(html, /Saved for approval/)
})

test('received date is a full-width required editable date on create and edit', () => {
  const record = render(EntryForm, { kind: 'income' })
  assert.match(record, /finance-received-date[^>]*>.*Date received.*Change date.*<input(?=[^>]*name="date")(?=[^>]*type="date")(?=[^>]*required)(?=[^>]*value="\d{4}-\d{2}-\d{2}")[^>]*>/)
  const entry = { id:'income', kind:'income', title:'Donation', amount_kobo:2000, status:'approved', date:'2026-12-20', version:1 }
  const edit = render(EditForm, { entry })
  assert.match(edit, /finance-received-date[^>]*>.*Date received.*<input(?=[^>]*name="date")(?=[^>]*value="2026-12-20")[^>]*>/)
  assert.doesNotMatch(record.match(/<input[^>]*name="date"[^>]*>/)[0], /readonly|disabled/i)
  assert.doesNotMatch(edit.match(/<input[^>]*name="date"[^>]*>/)[0], /readonly|disabled/i)
  assert.match(render(Detail, { entry, permissions:{view_details:true} }), /Date received/)
})

test('expense form offers general and linked funds, multiple item controls and optional details', () => {
  const html = render(EntryForm, { kind: 'expense', sources: [
    { id: 'donation', title: 'Donation', reference: 'DON-001', remaining_kobo: 10000000 }
  ] })
  for (const label of ['General camp funds', 'DON-001', 'Expense date', 'What was it spent on?', 'Add another expense', 'Total expenditure', 'Paid to, different date, notes', 'Save expense']) assert.ok(html.includes(label), label)
  assert.match(html, /<input(?=[^>]*name="title_0")(?=[^>]*required)[^>]*>/)
  assert.match(html, /<input(?=[^>]*name="amount_0")(?=[^>]*required)[^>]*>/)
  assert.match(html, /<details[^>]*>.*Paid to, different date, notes/)
  assert.doesNotMatch(html, /Saved for approval/)
})

test('only authorised manual rows receive edit controls and registration remains read-only', () => {
  const html = render(Overview, { summary, permissions: { view_details: true, edit_manual_income: true, edit_manual_expenses: true },
    transactions: [{ id:'a', kind:'registration', verified_kobo:10000, date:'2026-01-01', registration_state:'Deleted', can_edit:true },
      { id:'b', kind:'expense', title:'Food', amount_kobo:2000, status:'paid', can_edit:true, date:'2026-01-01' },
      { id:'c', kind:'income', title:'Draft donation', amount_kobo:1500, status:'draft', can_edit:false, date:'2026-01-01' }],
    onEdit: () => {} })
  assert.equal((html.match(/>Edit<\/button>/g) || []).length, 1)
  assert.match(html, /Deleted/)
  assert.match(html, /Received/)
  assert.match(html, /Draft · review/)
})

test('edit retains source, date, amount and optional fields; deletion is capability-gated', () => {
  const entry = { id:'b', kind:'expense', title:'Food', amount_kobo:2000, status:'paid', reference:'EXP-001', date:'2026-01-01', funding_income_id:'donation', version:1, can_delete:true }
  const sources = [{ id:'donation', title:'Donation', reference:'DON', remaining_kobo:8000 }]
  const html = render(EditForm, { entry, sources })
  assert.match(html, /value="20\.00"/)
  assert.match(html, /value="2026-01-01"/)
  assert.match(html, /value="donation" selected/)
  assert.match(html, /Save changes/)
  assert.match(html, /Delete<\/button>/)
  assert.doesNotMatch(render(EditForm, { entry: { ...entry, can_delete:false }, sources }), /Delete<\/button>/)
  assert.doesNotMatch(render(EditForm, { entry: { ...entry, status:'draft' }, sources }), /Source of funds/)
})

test('date-range reports show canonical period figures and exports; permissions fail closed', () => {
  const props = { summary, permissions: { view_details: true, export: true }, mode: 'range', range: { date_from:'2026-12-25', date_to:'2026-12-26' } }
  const html = render(Reports, props)
  for (const label of ['Opening balance', 'Income in period', 'Expenses in period', 'Closing balance', 'Download PDF', 'Excel (.xlsx)']) assert.ok(html.includes(label), label)
  const invalid = render(Reports, { ...props, range: { date_from:'2026-12-27', date_to:'2026-12-25' } })
  assert.match(invalid, /disabled=""[^>]*>↓ Download PDF/)
  assert.doesNotMatch(render(Reports, { ...props, permissions: { export: true } }), /Download PDF|130\.00/)
})

test('legacy draft deletion is directly discoverable but registration stays protected', () => {
  const props = {entry:{ id:'income', kind:'income', title:'Draft donation', status:'draft', amount_kobo:18550000, can_edit:true, can_delete:true }, permissions:{ view_details:true, edit_manual_income:true }}
  assert.match(render(Detail,props), /Delete transaction<\/button>/)
  assert.doesNotMatch(render(Detail,{...props,entry:{...props.entry,kind:'registration'}}),/Delete transaction<\/button>/)
  assert.doesNotMatch(render(Detail,{...props,permissions:{view_details:true}}),/Delete transaction<\/button>/)
})

test('missing report figures display loading placeholders, retained totals remain visible', () => {
  const props={permissions:{view_details:true,export:true}, mode:'all', range:{}, loading:true}
  const loading=render(Reports,props)
  assert.doesNotMatch(loading,/Unavailable/)
  assert.match(loading,/Updating report totals/)
  assert.match(render(Reports,{...props,summary}),/110\.00/)
})

test('background transaction refresh keeps known row actions enabled; new queries show loading not empty results', () => {
  const props={rows:[{ id:'legacy',kind:'income',status:'draft',title:'Donation',date:'2026-12-25',can_edit:true,can_delete:true }],
    permissions:{ view_details:true,edit_manual_income:true },filters:{},data:{},refreshing:true,onEdit:()=>{}}
  const html=render(History,props)
  assert.match(html, /aria-busy="true"/)
  assert.doesNotMatch(html, /Updating transactions/)
  assert.match(html, /class="finance-text-button"[^>]*>Edit<\/button>/)
  assert.doesNotMatch(html, /disabled=""[^>]*>Edit<\/button>/)
  const loading=render(History,{...props,rows:[],refreshing:false,loading:true})
  assert.match(loading,/aria-label="Loading transactions"/)
  assert.doesNotMatch(loading,/>Loading transactions/)
  assert.doesNotMatch(loading,/No matching transactions/)
})

test('all first-page filters and overview use same authoritative workspace query without request waterfall', () => {
  const filters={kind:'all',page:'1',q:'',date_from:'',date_to:''}
  for (const kind of ['all','income','expense','registration']) assert.equal(listQuery('Transactions',{...filters,kind}),listQuery('Overview',filters))
  assert.notEqual(listQuery('Transactions',{...filters,page:'2'}),listQuery('Overview',filters))
  assert.notEqual(listQuery('Transactions',{...filters,q:'donation'}),listQuery('Overview',filters))
  const row={id:'one',kind:'income',can_delete:true}
  const data={workspace_pages:{income:{keys:['income:one'],count:65}},transaction_index:{'income:one':row}}
  assert.deepEqual(pageFromWorkspace(data,'income').transactions,[row])
  assert.equal(pageFromWorkspace(data,'income').counts.transactions,65)
  assert.equal(pageFromWorkspace(data,'expense'),null)
  assert.equal(pageFromWorkspace({...data,transaction_index:{}},'income'),null)
})
