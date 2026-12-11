import { useEffect, useRef, useState } from 'react'
import { getOperationsData, postOperationsData } from '../services/operationsApi'
import { financeColumnLabel, financePath, financeSections, naira, entryActions, receivedKobo, recentFinanceRows } from '../services/finance'
import './Finance.css'

const reports = ['registration', 'income', 'expenses', 'summary']
const reportLabels = { registration: 'Registration revenue', income: 'Other income', expenses: 'Expenses', summary: 'Financial summary' }
const localDay = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Lagos', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
export default function Finance() {
  const [editions, setEditions] = useState([]), [edition, setEdition] = useState('')
  const [data, setData] = useState(null), [tab, setTab] = useState('Overview')
  const [filters, setFilters] = useState({}), [error, setError] = useState(''), [busy, setBusy] = useState(false)
  const [revision, refresh] = useState(0), [detail, setDetail] = useState(null), [notice, setNotice] = useState('')
  const [metadataRevision, refreshMetadata] = useState(0), [metadataLoading, setMetadataLoading] = useState(true)
  useEffect(() => {
    const controller = new AbortController()
    getOperationsData('/finance/?metadata=1', { signal: controller.signal }).then(result => {
      setEditions(result.editions || []); setEdition(String(result.editions?.find(row => row.is_active)?.id || ''))
    }).catch(e => { if (e.name !== 'AbortError') setError(e.message) })
      .finally(() => { if (!controller.signal.aborted) setMetadataLoading(false) })
    return () => controller.abort()
  }, [metadataRevision])
  useEffect(() => {
    if (!edition) return
    const controller = new AbortController()
    getOperationsData(financePath(edition, filters), { signal: controller.signal }).then(result => { setData(result); setError(''); setDetail(null) })
      .catch(e => { if (e.name !== 'AbortError') setError(e.message) })
      .finally(() => { if (!controller.signal.aborted) setBusy(false) })
    return () => controller.abort()
  }, [edition, filters, revision])
  function reload() {
    setData(null); setDetail(null); setError('')
    if (!edition) { setMetadataLoading(true); refreshMetadata(r => r + 1) }
    else refresh(r => r + 1)
  }
  function changeFilters(next) { setData(null); setDetail(null); setError(''); setFilters(next) }
  async function mutate(payload) {
    if (busy || !window.confirm('Confirm this financial action? Original records and audit history will be retained.')) return
    setBusy(true); setError(''); setNotice('')
    try { await postOperationsData(financePath(edition), payload); setNotice('Financial action recorded.'); reload(); return true }
    catch (e) { setError(e.message); return false } finally { setBusy(false) }
  }
  function submit(event, action) {
    event.preventDefault()
    const values = Object.fromEntries(new FormData(event.currentTarget))
    mutate({ action, ...values })
  }
  async function exportReport(report, output) {
    setBusy(true); setError('')
    try {
      const base = (import.meta.env?.VITE_API_BASE_URL || '/api/v1').replace(/\/$/, '')
      const response = await fetch(`${base}/dic/operations${financePath(edition, { ...filters, export: report, output })}`, { credentials: 'include' })
      if (!response.ok) { const body = await response.json(); throw new Error(body.detail || 'Finance export failed.') }
      const url = URL.createObjectURL(await response.blob()), link = document.createElement('a')
      link.href = url; link.download = `dic-finance-${report}.${output}`; link.click(); URL.revokeObjectURL(url)
    } catch (e) { setError(e.message) } finally { setBusy(false) }
  }
  async function attachReceipt(event) {
    event.preventDefault()
    if (busy || !detail || !window.confirm('Attach this private supporting receipt to the draft?')) return
    setBusy(true); setError('')
    try {
      const form = new FormData(event.currentTarget)
      form.set('action', 'receipt'); form.set('id', detail.id); form.set('version', String(detail.version))
      const base = (import.meta.env?.VITE_API_BASE_URL || '/api/v1').replace(/\/$/, '')
      const csrf = await fetch(`${base}/dic/operations/auth/csrf/`, { credentials: 'include', cache: 'no-store' })
      if (!csrf.ok) throw new Error('Could not establish a secure receipt upload.')
      const token = await csrf.json()
      const response = await fetch(`${base}/dic/operations${financePath(edition)}`, { method: 'POST', credentials: 'include', headers: { 'X-CSRFToken': token.csrfToken }, body: form })
      if (!response.ok) { const body = await response.json(); throw new Error(body.detail || 'Receipt upload failed.') }
      reload(); setNotice('Private receipt attached.')
    } catch (e) { setError(e.message) } finally { setBusy(false) }
  }
  const permissions = data?.permissions || {}, summary = data?.summary || {}
  const kind = tab === 'Other income' ? 'income' : 'expense'
  return <div className="finance-page">
    <header className="ops-page-heading finance-executive-heading"><div><span className="ops-eyebrow">Finance workspace</span><h1>Finance</h1><p>Money received, money spent and what remains.</p></div></header>
    <p className="finance-edition-label">{editions.find(row => String(row.id) === edition)?.name || ""}</p>
    <nav className="finance-executive-tabs" aria-label="Finance sections">{financeSections.map(section => <button type="button" key={section} aria-current={tab === section ? 'page' : undefined} onClick={() => { setTab(section); setDetail(null); changeFilters({}) }}>{section}</button>)}</nav>
    {tab !== "Reports" && tab !== "Overview" && <details className="finance-tools"><summary>Search and filters{Object.keys(filters).some(key => key !== 'page') ? ' (filters active)' : ''}</summary><form key={edition} className="finance-filters" onSubmit={e => { e.preventDefault(); changeFilters(Object.fromEntries([...new FormData(e.currentTarget)].filter(([, v]) => v))) }}>
      <label>Search reference or title<input name="q" /></label><label>From<input name="date_from" type="date" /></label><label>Through<input name="date_to" type="date" /></label>
      <label>Record status<input name="status" placeholder="e.g. successful, submitted, paid" /></label>
      <label>Booking payment status<select name="payment_status"><option value="">All</option>{['pending', 'paid', 'failed', 'refunded'].map(status => <option key={status}>{status}</option>)}</select></label>
      <label>Registration category<select name="category"><option value="">All</option>{data?.registration_categories.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
      <label>Finance category<select name="finance_category"><option value="">All</option>{data?.categories.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
      <button disabled={busy || !edition}>Apply filters</button><button type="button" onClick={() => changeFilters({})}>Clear filters</button>
    </form></details>}
    {error && <div role="alert" className="ops-error">{error} <button type="button" disabled={busy} onClick={reload}>Retry</button></div>}
    {notice && <p role="status">{notice}</p>}{(metadataLoading || busy || (edition && !data && !error)) && <p role="status">Loading Finance…</p>}
    {!metadataLoading && !error && !edition && <p role="status">No active camp edition is available.</p>}
    {data && <>
      {tab !== 'Overview' && <h2>{tab}</h2>}
      {tab === 'Overview' && <FinanceOverview summary={summary} permissions={permissions} payments={data.payments} entries={data.entries} busy={busy} onAction={next => { setTab(next); changeFilters({}); setNotice('') }} onDetail={setDetail} />}
      {!permissions.view_details && tab !== 'Overview' && <p>Finance transaction-detail permission is required.</p>}
      {permissions.view_details && <>
        {tab === 'Registration revenue' && <div className="finance-metrics"><article><span>Total registration revenue</span><strong>{naira(summary.registration_revenue_kobo)}</strong></article></div>}
        {['Registration revenue', 'Reconciliation'].includes(tab) && <FinanceTable rows={data.payments} columns={['reference', 'date', 'status', 'payment_status', 'registration_state', 'amount_kobo', 'verified_kobo', 'exception', 'reconciliation']} onDetail={setDetail} />}
        {['Other income', 'Expenses'].includes(tab) && <>
          {permissions[kind === 'income' ? 'record_income' : 'submit_expense'] && <FinanceEntryForm kind={kind} busy={busy} onSubmit={mutate} />}
          <FinanceTable rows={data.entries.filter(e => e.kind === kind)} columns={['title', 'date', 'amount_kobo', 'status']} onDetail={setDetail} />
        </>}
        {detail && <section className="finance-detail"><h2>Financial record detail</h2><dl>{Object.entries(detail).map(([key, value]) => <div key={key}><dt>{key.replaceAll('_', ' ')}</dt><dd>{key.endsWith('_kobo') ? naira(value) : typeof value === 'object' ? JSON.stringify(value, null, 2) : String(value ?? '')}</dd></div>)}</dl>{detail.kind && <><label>Action justification<input id="finance-action-reason" /></label>{entryActions(detail, permissions).map(action => <button disabled={busy} key={action} onClick={() => mutate({ action, id: detail.id, version: detail.version, reason: document.getElementById('finance-action-reason').value })}>{action === 'pay' ? 'Confirm money paid' : action}</button>)}</>}{detail.has_receipt && <a href={`${(import.meta.env?.VITE_API_BASE_URL || '/api/v1').replace(/\/$/, '')}/dic/operations${financePath(edition, { receipt: detail.id })}`}>Download private receipt</a>}{detail.kind && detail.status === 'draft' && permissions[detail.kind === 'income' ? 'record_income' : 'submit_expense'] && <form onSubmit={attachReceipt}><label>Private receipt (PDF, PNG, JPEG; up to 2 MB)<input name="receipt" type="file" accept="application/pdf,image/png,image/jpeg" required /></label><Fields names={['reason']} /><button disabled={busy}>Attach receipt</button></form>}<button onClick={() => setDetail(null)}>Close detail</button></section>}
        {tab === 'Budgets' && <><p>Budget revisions and actual spending are edition-wide; transaction filters do not change these balances.</p><FinanceTable rows={data.budgets} columns={['category', 'amount_kobo', 'actual_kobo', 'remaining_kobo', 'utilisation_percent', 'over_budget']} onDetail={setDetail} /><h2>Revision history</h2><FinanceTable rows={data.budget_history} columns={['category', 'amount_kobo', 'approved_by', 'date', 'reason']} onDetail={setDetail} />{permissions.manage_budget && <><form className="finance-form" onSubmit={e => submit(e, 'budget')}><h2>Approve revised category allocation</h2><label>Expense category<select required name="category"><option value="">Choose category</option>{data.categories.filter(c => c.kind === 'expense' && c.active).map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label><Fields names={['amount', 'reason']} /><button disabled={busy}>Record approved revision</button></form><form className="finance-form" onSubmit={e => submit(e, 'category')}><h2>Add authorised finance category</h2><Fields names={['name', 'reason']} /><label>Type<select name="kind"><option value="income">Income</option><option value="expense">Expense / budget</option></select></label><button disabled={busy}>Add category</button></form></>}</>}
        {tab === 'Reconciliation' && permissions.reconcile && <form className="finance-form" onSubmit={e => submit(e, 'reconcile')}><h2>Record provider evidence</h2><label>Payment attempt<select required name="attempt"><option value="">Choose attempt</option>{data.payments.map(p => <option key={p.id} value={p.id}>{p.reference}</option>)}</select></label><label>Outcome<select name="outcome">{['matched', 'exception', 'refund', 'reversal'].map(s => <option key={s}>{s}</option>)}</select></label><Fields names={['amount', 'reference', 'evidence', 'reason']} /><p>This records evidence only. It cannot verify a payment or change registration eligibility.</p><button disabled={busy}>Record reconciliation evidence</button></form>}
        {tab === 'Reports' && (permissions.export && permissions.view_details ? <><h2>Financial reports</h2><div className="finance-report-list">{reports.map(report => <div className="finance-report-row" key={report}><strong>{reportLabels[report]}</strong><div className="finance-report-actions"><button disabled={busy} onClick={() => exportReport(report, 'xlsx')}>Excel</button><a target="_blank" rel="noopener noreferrer" href={(import.meta.env?.VITE_API_BASE_URL||'/api/v1').replace(/\/$/,'')+'/dic/operations'+financePath(edition,{...filters,export:report,output:'pdf'})}>PDF</a></div></div>)}</div></> : <p>Finance export permission is required.</p>)}
        {['Registration revenue', 'Other income', 'Expenses', 'Reconciliation', 'Budgets'].includes(tab) && <div className="finance-pagination"><button disabled={busy || (data.page || 1) <= 1} onClick={() => changeFilters({ ...filters, page: String((data.page || 1) - 1) })}>Previous</button><span>Page {data.page || 1} · Up to 50 records per list</span><button disabled={busy || !Object.values(data.counts || {}).some(count => count > (data.page || 1) * 50)} onClick={() => changeFilters({ ...filters, page: String((data.page || 1) + 1) })}>Next</button></div>}
      </>}
    </>}
  </div>
}

export function FinanceOverview({ summary, permissions, payments = [], entries = [], busy = false, onAction, onDetail }) {
  const rows = permissions.view_details ? recentFinanceRows(payments, entries) : []
  return <section aria-label="Finance overview">
    <div className="finance-metrics">{[
      ['Total money received', receivedKobo(summary)], ['Total money spent', summary.expenditure_kobo],
      ['Other money received', summary.other_income_kobo],
    ].map(([label, value]) => <article key={label}><span>{label}</span><strong>{naira(value)}</strong></article>)}</div>
    <div className="finance-quick-actions">
      <button type="button" disabled={busy || !permissions.view_details || !permissions.record_income} onClick={() => onAction('Other income')}>Record money received</button>
      <button type="button" disabled={busy || !permissions.view_details || !permissions.submit_expense} onClick={() => onAction('Expenses')}>Record Expense</button>
    </div>
    {(!permissions.view_details || !permissions.record_income || !permissions.submit_expense) && <p className="finance-note">Entry actions require transaction-detail access and the relevant recording permission.</p>}
    <h2>Recent transactions</h2>
    {permissions.view_details ? <>

      <FinanceTable rows={rows} columns={['source', 'amount_kobo', 'date', 'status', 'registration_state']} onDetail={row => onDetail(row.record)} />
    </> : <p>Transaction-detail permission is required to see recent transactions.</p>}
  </section>
}

export function FinanceEntryForm({ kind, busy, onSubmit }) {
  const attempt = useRef(null), pending = useRef(false)
  async function record(event) {
    event.preventDefault()
    if (pending.current || busy) return
    const form = event.currentTarget
    const values = Object.fromEntries(new FormData(form))
    const fingerprint = JSON.stringify([kind, values])
    if (!attempt.current || attempt.current.fingerprint !== fingerprint)
      attempt.current = { fingerprint, token: crypto.randomUUID() }
    pending.current = true
    try {
      const saved = await onSubmit({ action: 'create_simple', kind, ...values, request_id: attempt.current.token })
      if (saved) { attempt.current = null; form.reset() }
    } finally { pending.current = false }
  }
  return <form key={kind} onSubmit={record} className="finance-form" aria-label={kind === 'income' ? 'Record money received' : 'Record expense'}>
    <h2>{kind === 'income' ? 'Record money received' : 'Record expense'}</h2>
    <label>Amount (NGN)<input name="amount" type="number" min="0.01" step="0.01" required /></label>
    <label>{kind === 'income' ? 'What is this for? (Optional)' : 'What was the money spent on?'}<input name="title" maxLength={160} required={kind === 'expense'} /></label>
    <label>Date<input name="date" type="date" defaultValue={localDay()} required /></label>
    <button disabled={busy}>Record {kind === 'income' ? 'income' : 'expense'}</button>
    <small>Saved for approval. {kind === 'expense' ? 'Confirm payment before it counts as money spent.' : 'Approved income is included in totals.'}</small>
  </form>
}

const fieldLabels = { title: 'What is this for?', amount: 'Amount (NGN)', date: 'Date', method: 'Payment method',
  reference: 'Payment or document reference', reason: 'Reason for this record', payee: 'Received from / paid to',
  responsible: 'Responsible official', description: 'Additional notes', evidence: 'Payment evidence reference', name: 'Category name' }
function Fields({ names }) {
  return names.map(name => <label key={name}>{fieldLabels[name] || name.replaceAll('_', ' ')}{['description', 'evidence', 'reason'].includes(name) ? <textarea name={name} required={name === 'reason'} maxLength="10000" /> : <input name={name} required={['title', 'name', 'amount', 'date', 'method', 'reference'].includes(name)} type={name === 'date' ? 'date' : name === 'amount' ? 'number' : 'text'} min={name === 'amount' ? '0.01' : undefined} step={name === 'amount' ? '0.01' : undefined} maxLength={name === 'method' ? 40 : name === 'reference' ? 100 : 160} />}</label>)
}
function FinanceTable({ rows, columns, onDetail }) {
  if (!rows.length) return <p>No matching records.</p>
  return <div className="finance-table" tabIndex="0" role="region" aria-label="Financial records"><table><thead><tr>{columns.map(c => <th key={c}>{financeColumnLabel(c)}</th>)}<th>Detail</th></tr></thead><tbody>{rows.map((row, index) => <tr key={row.id || index}>{columns.map(c => <td key={c} data-label={financeColumnLabel(c)}>{c.endsWith('_kobo') ? naira(row[c]) : String(row[c] ?? '')}</td>)}<td><button onClick={() => onDetail(row)}>View</button></td></tr>)}</tbody></table></div>
}
