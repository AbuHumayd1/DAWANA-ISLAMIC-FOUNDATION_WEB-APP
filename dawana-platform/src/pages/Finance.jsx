import { useEffect, useRef, useState } from 'react'
import { forgetPages, getCsrfToken, getOperationsData, postOperationsData } from '../services/operationsApi'
import { readApiResponse } from '../services/apiResponse'
import { financeColumnLabel, financePath, financeSections, naira, entryActions, receivedKobo, recentFinanceRows, amountKobo, amountInput, expenseTotal, localFinanceDay, reportFilters, rangeValid, transactionStatus, transactionTitle, canChangeTransaction, acknowledgedFinanceSummary } from '../services/finance'
import './Finance.css'

const apiBase = (import.meta.env?.VITE_API_BASE_URL || '/api/v1').replace(/\/$/, '') + '/dic/operations'
const incomeCategories = [['donation', 'Donation'], ['sponsorship', 'Sponsorship'], ['other', 'Other income']]
const transactionKinds = [['all', 'All'], ['income', 'Other income'], ['expense', 'Expenses'], ['registration', 'Registration']]
const pastReports = [['registration', 'Registration revenue'], ['income', 'Other income'], ['expenses', 'Expenses']]
const emptyFilters = { kind: 'all', q: '', date_from: '', date_to: '', page: '1' }
const newItem = () => ({ key: crypto.randomUUID(), title: '', amount: '', payee: '', date: '', description: '' })
const legacyNames = { submit: 'Submit for approval', approve: 'Approve', reject: 'Reject', cancel: 'Cancel draft', pay: 'Confirm money paid', reverse: 'Reverse record' }
const compactReference = value => String(value || '').replace(/^manual-[0-9a-f-]{24,}([0-9a-f]{8})(-\d{2})?$/i, 'Ref $1$2')
const clearEmpty = values => Object.fromEntries(Object.entries(values).filter(([, v]) => v !== '' && v !== undefined && v !== null))
const workspaceQuery = JSON.stringify({ workspace: '1' })
export function financeListQuery(tab, filters) {
  if (tab === 'Reports') return JSON.stringify({ report_summary: '1' })
  if (tab === 'Overview' || (!filters.q && !filters.date_from && !filters.date_to && String(filters.page || '1') === '1')) return workspaceQuery
  return JSON.stringify({ ...clearEmpty(filters), compact: '1' })
}
export function workspacePage(data, kind = 'all') {
  const page = data?.workspace_pages?.[kind]
  if (!page || !data.transaction_index || !Array.isArray(page.keys)) return null
  const rows = page.keys.map(key => data.transaction_index[key])
  if (rows.some(row => !row)) return null
  return { ...data, transactions: rows, counts: { transactions: page.count }, page: 1 }
}
const financeDenied = error => error?.status === 401 || error?.status === 403

function ShortDate({ value }) {
  const date = /^\d{4}-\d{2}-\d{2}$/.test(value || '') ? new Date(value + 'T00:00:00Z') : null
  return date && !Number.isNaN(date.getTime()) ? <time dateTime={value}>{new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(date)}</time> : <span>{value || '—'}</span>
}

function Field({ label, name, optional, children }) {
  return <label className="finance-field">{label}{optional && <span className="finance-optional"> (optional)</span>}{children || <input name={name} />}</label>
}
function Amount({ name = 'amount', ...props }) {
  return <input name={name} type="text" inputMode="decimal" maxLength={18} pattern="[0-9]+([.][0-9]{1,2})?" placeholder="0.00" required {...props} />
}
// Use a native editable date rather than a disguised text value. Chrome/Edge
// can open the picker anywhere on the control; Safari retains its native wheel.
function ReceivedDate({ value, onChange }) {
  return <label className="finance-field finance-received-date">
    <span>Date received <small className="finance-date-hint" aria-hidden="true">Change date</small></span>
    <input name="date" type="date" aria-label="Date received" required value={value} onChange={onChange}
      onClick={event => { try { event.currentTarget.showPicker?.() } catch { /* Native control remains editable. */ } }} />
  </label>
}
function IncomeCategory({ value, onChange }) {
  return <Field label="Income source"><select name="source_category" value={value} onChange={onChange} required>{incomeCategories.map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></Field>
}
function Funds({ sources = [], value, onChange }) {
  return <Field label="Source of funds"><select name="funding_income_id" value={value} onChange={onChange}>
    <option value="">General camp funds</option>{sources.map(source => <option key={source.id} value={source.id}>{source.title || 'Income'} · {naira(source.remaining_kobo)} left · {source.payee ? source.payee + ' · ' : ''}{compactReference(source.reference)}</option>)}
  </select></Field>
}
function OptionalFields({ edit = false, prefix = '', values, update }) {
  return <>
    <Field label={edit ? 'Paid to' : prefix + 'Paid to'} optional><input name="payee" maxLength="160" value={values.payee} onChange={e => update('payee', e.target.value)} /></Field>
    {!edit && <Field label="Different date" optional><input name="individual_date" type="date" value={values.date} onChange={e => update('date', e.target.value)} /></Field>}
    <Field label="Notes" optional><textarea name="description" maxLength="10000" rows="2" value={values.description} onChange={e => update('description', e.target.value)} /></Field>
  </>
}
function FormFooter({ busy, label, onCancel, disabled, children }) {
  return <div className="finance-form-footer">{children || <button type="button" onClick={onCancel} disabled={busy}>Cancel</button>}<button type="submit" className="finance-primary" disabled={busy || disabled}>{busy ? 'Saving…' : label}</button></div>
}
function FormError({ error }) { return error ? <p className="finance-form-error" role="alert">{error}</p> : null }

// Reuse a request ID when retrying an identical payload, including a lost
// response. Never submit two concurrent mutations from a form.
function useIdempotentSave(onSubmit) {
  const attempt = useRef(null), pending = useRef(false)
  return async payload => {
    if (pending.current) return false
    // A changed payload after an ambiguous response must not obtain a new
    // token and accidentally duplicate a record. The server can safely
    // accept corrected data if nothing was committed, or reject a changed
    // replay when the original was already saved.
    if (!attempt.current) attempt.current = { token: crypto.randomUUID() }
    pending.current = true
    try {
      const saved = await onSubmit({ ...payload, request_id: attempt.current.token })
      if (saved) attempt.current = null
      return saved
    } finally { pending.current = false }
  }
}

export function FinanceEntryForm({ kind, busy = false, sources = [], onSubmit, onCancel = () => {} }) {
  const [amount, setAmount] = useState(''), [date, setDate] = useState(localFinanceDay)
  const [sourceCategory, setSourceCategory] = useState('donation'), [fundingId, setFundingId] = useState('')
  const [payee, setPayee] = useState(''), [description, setDescription] = useState('')
  // A deterministic first row is safe for SSR; subsequent IDs are generated
  // from browser crypto, and only used as render keys.
  const [items, setItems] = useState([{ key: 'first', title: '', amount: '', payee: '', date: '', description: '' }])
  const [error, setError] = useState('')
  const save = useIdempotentSave(onSubmit)
  const total = expenseTotal(items)
  const source = sources.find(item => String(item.id) === fundingId)
  const remaining = source && Number.isSafeInteger(source.remaining_kobo) && total !== null ? source.remaining_kobo - total : null
  const invalidFunding = !!fundingId && (!source || remaining === null || remaining < 0)
  const dateBeforeIncome = !!source?.date && items.some(item => (item.date || date) && (item.date || date) < source.date)
  const updateItem = (key, field, value) => setItems(current => current.map(item => item.key === key ? { ...item, [field]: value } : item))
  async function record(event) {
    event.preventDefault()
    if (busy) return
    setError('')
    if (!date) { setError('Choose the transaction date.'); return }
    if (kind === 'income') {
      if (!amountKobo(amount)) { setError('Enter a positive amount with up to two decimal places.'); return }
      await save({ action: 'record_income', amount: amount.trim(), date, source_category: sourceCategory, payee: payee.trim(), description: description.trim() })
      return
    }
    if (items.some(item => !item.title.trim() || !amountKobo(item.amount)) || total === null || !total) {
      setError('Enter a purpose and positive amount for every expense.'); return
    }
    if (invalidFunding) { setError('Choose available funds or reduce the allocated expenses.'); return }
    if (dateBeforeIncome) { setError('Linked expenses cannot predate the selected income.'); return }
    await save({ action: 'record_expenses', date, funding_income_id: fundingId || null,
      items: items.map(({ title, amount, payee, description, date: itemDate }) => ({
        title: title.trim(), amount: amount.trim(), payee: payee.trim(), description: description.trim(), ...(itemDate ? { date: itemDate } : {})
      })) })
  }
  return <form onSubmit={record} className="finance-form" aria-label={kind === 'income' ? 'Record income' : 'Record expenses'}>
    <div className="finance-form-body">
      {kind === 'income' ? <>
        <Field label="Amount received (₦)"><Amount className="finance-large-input" value={amount} onChange={e => setAmount(e.target.value)} /></Field>
        <ReceivedDate value={date} onChange={e => setDate(e.target.value)} />
        <IncomeCategory value={sourceCategory} onChange={e => setSourceCategory(e.target.value)} />
        <Field label="Received from" optional><input name="payee" maxLength="160" value={payee} onChange={e => setPayee(e.target.value)} /></Field>
        <Field label="Notes" optional><textarea name="description" rows="3" maxLength="10000" value={description} onChange={e => setDescription(e.target.value)} /></Field>
      </> : <>
        <Funds sources={sources} value={fundingId} onChange={e => setFundingId(e.target.value)} />
        <Field label="Expense date"><input name="date" type="date" value={date} required onChange={e => setDate(e.target.value)} /></Field>
        {source && <div className="finance-context"><span>Unallocated before this entry</span><strong>{naira(source.remaining_kobo)}</strong></div>}
        <div className="finance-items">
          {items.map((item, index) => <fieldset className="finance-item" key={item.key}>
            <legend>Expense {index + 1}</legend>
            {items.length > 1 && <button type="button" className="finance-quiet-danger" aria-label={'Remove expense ' + (index + 1)} onClick={() => setItems(current => current.filter(row => row.key !== item.key))} disabled={busy}>Remove</button>}
            <div className="finance-item-row">
              <Field label="What was it spent on?"><input name={'title_' + index} required maxLength="160" value={item.title} onChange={e => updateItem(item.key, 'title', e.target.value)} /></Field>
              <Field label="Amount (₦)"><Amount name={'amount_' + index} value={item.amount} onChange={e => updateItem(item.key, 'amount', e.target.value)} /></Field>
            </div>
            <details className="finance-optional-fields"><summary>Paid to, different date, notes</summary><OptionalFields values={item} update={(field, value) => updateItem(item.key, field, value)} prefix="" /></details>
          </fieldset>)}
        </div>
        <button type="button" className="finance-add" disabled={busy || items.length >= 50} onClick={() => setItems(current => [...current, newItem()])}>＋ Add another expense</button>
        <div className="finance-calculation" aria-live="polite"><div><span>Total expenditure</span><strong>{naira(total)}</strong></div>
          {fundingId && <div className={remaining < 0 ? 'finance-overallocated' : ''}><span>Remaining from this income</span><strong>{naira(remaining)}</strong></div>}
        </div>
        {invalidFunding && <p className="finance-form-error" role="alert">Allocated expenses exceed the remaining income or the source is unavailable.</p>}{dateBeforeIncome && <p className="finance-form-error" role="alert">Linked expenses cannot predate the selected income.</p>}
      </>}
      <FormError error={error} />
    </div>
    <FormFooter busy={busy} label={kind === 'income' ? 'Save income' : items.length === 1 ? 'Save expense' : 'Save ' + items.length + ' expenses'} onCancel={onCancel} disabled={kind !== 'income' && (invalidFunding || dateBeforeIncome)} />
  </form>
}

export function FinanceEditForm({ entry, sources = [], busy, onSubmit, onDelete, onCancel }) {
  const income = entry.kind === 'income'
  const canAllocate = !income && entry.status === 'paid'
  const [values, setValues] = useState(() => ({
    title: entry.title || '', amount: amountInput(entry.amount_kobo), date: entry.date || localFinanceDay(), source_category: entry.source_category || 'other',
    payee: entry.payee || '', description: entry.description || '', funding_income_id: String(entry.funding_income_id || '')
  }))
  const [error, setError] = useState('')
  const update = (key, value) => setValues(current => ({ ...current, [key]: value }))
  const amount = amountKobo(values.amount)
  const source = sources.find(item => String(item.id) === values.funding_income_id)
  const available = source && Number.isSafeInteger(source.remaining_kobo) ? source.remaining_kobo +
    (String(entry.funding_income_id || '') === values.funding_income_id ? entry.amount_kobo : 0) : null
  const remaining = income
    ? amount !== null && Number.isSafeInteger(entry.allocated_kobo) ? amount - entry.allocated_kobo : null
    : Number.isSafeInteger(available) && amount !== null ? available - amount : null
  const dateBeforeSource = canAllocate && !!source?.date && values.date && values.date < source.date
  const blocked = (income && remaining !== null && remaining < 0) || (canAllocate && values.funding_income_id && (remaining === null || remaining < 0))
  async function save(e) {
    e.preventDefault()
    if (busy) return
    setError('')
    if (amount === null || !values.date || !values.title.trim()) { setError('Enter the title, date and a positive amount.'); return }
    if (blocked || dateBeforeSource) { setError('Check the linked funds and expense date.'); return }
    await onSubmit({ action: 'edit_manual', id: entry.id, version: entry.version, title: values.title.trim(), amount: values.amount.trim(),
      date: values.date, payee: values.payee.trim(), description: values.description.trim(),
      ...(income ? { source_category: values.source_category } : { funding_income_id: canAllocate ? values.funding_income_id || null : null }) })
  }
  return <form className="finance-form" aria-label="Edit transaction" onSubmit={save}>
    <div className="finance-form-body">
      <div className="finance-context"><span>{transactionStatus(entry)} {income ? 'income' : 'expense'} · {entry.reference}</span><strong>{naira(entry.amount_kobo)}</strong></div>
      <Field label={income ? 'Description' : 'What was it spent on?'}><input name="title" value={values.title} onChange={e => update('title', e.target.value)} required maxLength="160" /></Field>
      <Field label="Amount (₦)"><Amount className="finance-large-input" value={values.amount} onChange={e => update('amount', e.target.value)} /></Field>
      {income ? <ReceivedDate value={values.date} onChange={e => update('date', e.target.value)} />
        : <Field label="Expense date"><input name="date" type="date" value={values.date} onChange={e => update('date', e.target.value)} required /></Field>}
      {income ? <IncomeCategory value={values.source_category} onChange={e => update('source_category', e.target.value)} /> : canAllocate ? <Funds sources={sources} value={values.funding_income_id} onChange={e => update('funding_income_id', e.target.value)} /> : null}
      <Field label={income ? 'Received from' : 'Paid to'} optional><input name="payee" maxLength="160" value={values.payee} onChange={e => update('payee', e.target.value)} /></Field>
      <Field label="Notes" optional><textarea name="description" rows="3" value={values.description} maxLength="10000" onChange={e => update('description', e.target.value)} /></Field>
      {(income || values.funding_income_id) && <div className="finance-calculation"><div><span>Income remaining</span><strong>{naira(remaining)}</strong></div></div>}
      {blocked && <p className="finance-form-error" role="alert">This amount is below the existing allocations or exceeds the remaining funds.</p>}{dateBeforeSource && <p className="finance-form-error" role="alert">The expense date cannot predate the linked income.</p>}
      <small>Changes are audited. Original record history is retained.</small>
      <FormError error={error} />
    </div>
    <FormFooter busy={busy} label="Save changes" onCancel={onCancel} disabled={blocked || dateBeforeSource}>
      <button type="button" onClick={onCancel} disabled={busy}>Cancel</button>
      {entry.can_delete && <button type="button" className="finance-danger" disabled={busy} onClick={onDelete}>Delete</button>}
    </FormFooter>
  </form>
}

function TransactionRows({ rows, permissions, onDetail, onEdit, busy = false }) {
  if (!rows.length) return <p className="finance-empty">No matching transactions.</p>
  return <div className="finance-table"><table><thead><tr><th>Transaction</th><th>Type</th><th>Status</th><th className="finance-amount">amount (NGN)</th><th><span className="finance-sr">Actions</span></th></tr></thead>
    <tbody>{rows.map(row => {
      const type = row.kind === 'registration' ? 'Registration' : row.kind === 'income' ? 'Other income' : 'Expense'
      const status = transactionStatus(row)
      const meta = row.kind === 'registration' ? [row.reference, row.registration_state].filter(Boolean) : [row.payee, row.funding_income_label?.split(' · ').map(compactReference).join(' · '), compactReference(row.reference)].filter(Boolean)
      const canEdit = canChangeTransaction(row, permissions)
      const amount = row.kind === 'registration' ? row.verified_kobo : row.amount_kobo
      const final = status === 'Recorded' || status === 'Received'
      return <tr key={row.kind + ':' + row.id}>
        <td className="finance-row-title"><strong>{transactionTitle(row)}</strong><small><ShortDate value={row.date} />{meta.map((part, i) => <span key={i}> · <span>{part}</span></span>)}</small></td>
        <td className="finance-row-kind"><span className={'finance-chip ' + (row.kind === 'expense' ? 'expense' : '')}>{type}</span></td>
        <td className="finance-row-status"><span className={'finance-chip ' + (!final ? 'finance-nonfinal' : '')}>{status}</span></td>
        <td className={'finance-amount ' + (final ? row.kind === 'expense' ? 'expense' : 'income' : 'muted')}>{final && Number.isSafeInteger(amount) && amount !== 0 ? row.kind === 'expense' ? '−' : amount > 0 ? '+' : '' : ''}{naira(amount)}</td>
        <td className="finance-row-actions"><button type="button" disabled={busy} className="finance-text-button" onClick={() => onDetail?.(row)}>Details</button>
          {canEdit && onEdit && <button type="button" disabled={busy} className="finance-text-button" onClick={() => onEdit(row)}>Edit</button>}</td>
      </tr>
    })}</tbody></table></div>
}

export function FinanceOverview({ summary = {}, permissions = {}, transactions, payments = [], entries = [], busy = false, loading = false, onAction, onDetail, onEdit }) {
  // Old readers/tests can still supply already-authorized rows; prefer the
  // server's unified transaction slice, never create a client-side ledger.
  const rows = permissions.view_details ? (transactions || recentFinanceRows(payments, entries).map(row => ({ ...row.record, kind: row.record.kind || 'registration' }))).slice(0, 5) : []
  const totalIncome = Number.isSafeInteger(summary.total_income_kobo) ? summary.total_income_kobo : receivedKobo(summary)
  const balance = Object.hasOwn(summary, 'available_balance_kobo') ? summary.available_balance_kobo : summary.net_position_kobo
  const metricMoney = value => loading && !Number.isSafeInteger(value) ? "—" : naira(value)
  return <section className="finance-overview" aria-label="Finance overview" aria-busy={loading}>
    <div className="finance-balance"><div><span>Available balance</span><strong>{metricMoney(balance)}</strong><small>Recorded balance · not bank settlement</small></div><span className="finance-balance-period">All time</span></div>
    <div className="finance-metrics">{[
      ['Registration revenue', summary.registration_revenue_kobo], ['Other income', summary.other_income_kobo],
      ['Total income', totalIncome], ['Total expenses', summary.expenditure_kobo],
    ].map(([label, value]) => <article key={label}><span>{label}</span><strong className={label === 'Total expenses' ? 'expense' : ''}>{metricMoney(value)}</strong></article>)}</div>
    <div className="finance-quick-actions"><button type="button" className="finance-primary" disabled={busy || !permissions.view_details || !permissions.record_final_income} onClick={() => onAction?.('income')}>＋ Record income</button>
      <button type="button" disabled={busy || !permissions.view_details || !permissions.record_final_expenses} onClick={() => onAction?.('expense')}>＋ Record expenses</button></div>
    {permissions.view_details && (!permissions.record_final_income || !permissions.record_final_expenses) && <p className="finance-note">Final recording requires additional finance authority.</p>}
    {permissions.view_details ? <section className="finance-panel"><header className="finance-panel-head"><h2>Recent transactions</h2><button type="button" className="finance-text-button" onClick={() => onAction?.('Transactions')}>View all →</button></header>
      <TransactionRows rows={rows} permissions={permissions} onDetail={onDetail} onEdit={onEdit} busy={busy} /></section> : !loading && <p className="finance-note">Transaction-detail permission is required.</p>}
  </section>
}

export function TransactionHistory({ rows, permissions, filters, onFilters, data, busy, refreshing, loading, onDetail, onEdit }) {
  const [search, setSearch] = useState(filters.q || ''), [from, setFrom] = useState(filters.date_from || ''), [through, setThrough] = useState(filters.date_to || '')
  const valid = rangeValid({ date_from: from, date_to: through })
  const count = data.counts?.transactions ?? data.transaction_count ?? rows.length
  const page = Number(data.page || filters.page || 1)
  function apply(event) {
    event.preventDefault()
    if (valid) onFilters({ ...filters, q: search.trim(), date_from: from, date_to: through, page: '1' })
  }
  return <section className="finance-panel" aria-label="Transaction history">
    <form className="finance-history-filters" onSubmit={apply}>
      <div className="finance-search"><input aria-label="Search transactions" type="search" placeholder="Search transactions" value={search} onChange={e => setSearch(e.target.value)} maxLength="160" /><button type="submit" disabled={!valid || busy}>Search</button></div>
      <div className="finance-filter-kinds" aria-label="Transaction type">{transactionKinds.map(([kind, label]) => <button type="button" aria-pressed={(filters.kind || 'all') === kind} key={kind} disabled={busy} onClick={() => onFilters({ ...filters, kind, page: '1' })}>{label}</button>)}</div>
      <details className="finance-date-filter"><summary>{filters.date_from || filters.date_to ? 'Dates applied' : 'Date filter'}</summary><div className="finance-date-fields"><Field label="From"><input type="date" value={from} onChange={e => setFrom(e.target.value)} /></Field><Field label="Through"><input type="date" min={from || undefined} value={through} onChange={e => setThrough(e.target.value)} /></Field>
        <button type="submit" disabled={busy || !valid}>Apply dates</button><button type="button" disabled={busy} onClick={() => { setFrom(''); setThrough(''); onFilters({ ...filters, date_from: '', date_to: '', page: '1' }) }}>Clear dates</button></div>
        {!valid && <p role="alert">The end date must be on or after the start date.</p>}</details>
    </form>
    <div className="finance-transactions-results" aria-busy={loading || refreshing}>
      {loading ? <div className="finance-transaction-skeletons" role="status" aria-label="Loading transactions">{Array.from({ length: 5 }, (_, index) => <div key={index} aria-hidden="true"><span/><span/><span/></div>)}</div> : <TransactionRows rows={rows} permissions={permissions} onDetail={onDetail} onEdit={onEdit} busy={busy} />}
    </div>
    {!loading && count > 0 && <div className="finance-pagination">
      <span>{count} {count === 1 ? 'record' : 'records'}</span><div><button type="button" aria-label="Previous page" disabled={busy || refreshing || page <= 1} onClick={() => onFilters({ ...filters, page: String(page - 1) })}>‹</button><span>Page {page}</span><button type="button" aria-label="Next page" disabled={busy || refreshing || page * 50 >= count} onClick={() => onFilters({ ...filters, page: String(page + 1) })}>›</button></div>
    </div>}
  </section>
}

export function FinanceReports({ summary = {}, permissions = {}, mode, setMode, range, setRange, busy, loading, onExport }) {
  const valid = mode === 'all' || rangeValid(range)
  const ready = Number.isSafeInteger(summary.closing_balance_kobo)
  const reportMoney = value => loading && !Number.isSafeInteger(value) ? '—' : naira(value)
  if (!permissions.view_details || !permissions.export) return <p>Finance export permission is required.</p>
  return <section className="finance-form finance-report-form" aria-label="Financial reports"><div className="finance-form-body">
    <h2>Financial report</h2>
    <div className="finance-filter-kinds finance-report-mode"><button type="button" aria-pressed={mode === 'all'} onClick={() => setMode('all')}>All records</button><button type="button" aria-pressed={mode === 'range'} onClick={() => setMode('range')}>Date range</button></div>
    {mode === 'range' && <div className="finance-form-row">
      <Field label="From"><input type="date" value={range.date_from} onChange={e => setRange(current => ({ ...current, date_from: e.target.value }))} /></Field>
      <Field label="Through"><input type="date" min={range.date_from || undefined} value={range.date_to} onChange={e => setRange(current => ({ ...current, date_to: e.target.value }))} /></Field>
    </div>}
    {!valid && <p className="finance-form-error" role="alert">The end date must be on or after the start date.</p>}
    <div className="finance-calculation" aria-busy={loading}>
      <div><span>Opening balance</span><strong>{reportMoney(summary.opening_balance_kobo)}</strong></div>
      <div><span>{mode === 'range' ? 'Income in period' : 'Total income'}</span><strong>{reportMoney(summary.total_income_kobo)}</strong></div>
      <div><span>{mode === 'range' ? 'Expenses in period' : 'Total expenses'}</span><strong>{reportMoney(summary.expenditure_kobo)}</strong></div>
      <div><span>Closing balance</span><strong>{reportMoney(summary.closing_balance_kobo)}</strong></div>
    </div>
    {loading && <p className="finance-note" role="status">Updating report totals…</p>}
    <p className="finance-note">Includes verified registration revenue, other income, expenses and linked allocations.</p>
    <div className="finance-report-actions"><button type="button" className="finance-primary" disabled={busy || loading || !valid || !ready} onClick={() => onExport('summary', 'pdf')}>↓ Download PDF</button><button type="button" disabled={busy || loading || !valid || !ready} onClick={() => onExport('summary', 'xlsx')}>↓ Excel (.xlsx)</button></div>
    <details className="finance-optional-fields finance-other-exports"><summary>Individual reports</summary>{pastReports.map(([key, label]) => <div className="finance-report-row" key={key}><strong>{label}</strong><div className="finance-report-actions"><button type="button" disabled={busy || loading || !valid || !ready} onClick={() => onExport(key, 'pdf')}>PDF</button><button type="button" disabled={busy || loading || !valid || !ready} onClick={() => onExport(key, 'xlsx')}>Excel</button></div></div>)}</details>
  </div></section>
}

function LegacyControls({ data, permissions, busy, onMutate, onDetail }) {
  const allowed = permissions.manage_budget || permissions.reconcile
  if (!allowed) return null
  const submit = (e, action) => { e.preventDefault(); const form = e.currentTarget; const payload = Object.fromEntries(new FormData(form)); onMutate({ action, ...payload }) }
  return <details className="finance-legacy"><summary>Finance controls</summary>
    {permissions.manage_budget && <>
      <h3>Budgets and categories</h3><p className="finance-note">Budget revisions are commitments, not cash expenditure.</p>
      <FinanceTable rows={data.budgets || []} columns={['category', 'amount_kobo', 'actual_kobo', 'remaining_kobo', 'utilisation_percent', 'over_budget']} onDetail={onDetail} />
      <h3>Revision history</h3><FinanceTable rows={data.budget_history || []} columns={['category', 'amount_kobo', 'approved_by', 'date', 'reason']} onDetail={onDetail} />
      <form className="finance-legacy-form" onSubmit={e => submit(e, 'budget')}><h3>Approve revised category allocation</h3><Field label="Expense category"><select required name="category"><option value="">Choose category</option>{(data.categories || []).filter(c => c.kind === 'expense' && c.active).map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field><Field label="Amount (₦)"><Amount /></Field><Field label="Reason"><textarea name="reason" required /></Field><button disabled={busy}>Record approved revision</button></form>
      <form className="finance-legacy-form" onSubmit={e => submit(e, 'category')}><h3>Add authorised finance category</h3><Field label="Category name"><input name="name" maxLength="160" required /></Field><Field label="Type"><select name="kind"><option value="income">Income</option><option value="expense">Expense / budget</option></select></Field><Field label="Reason"><textarea name="reason" required /></Field><button disabled={busy}>Add category</button></form>
    </>}
    {permissions.reconcile && <form className="finance-legacy-form" onSubmit={e => submit(e, 'reconcile')}><h3>Record provider evidence</h3><Field label="Payment attempt"><select name="attempt" required><option value="">Choose attempt</option>{(data.payments || []).map(p => <option key={p.id} value={p.id}>{p.reference}</option>)}</select></Field><Field label="Outcome"><select name="outcome">{['matched', 'exception', 'refund', 'reversal'].map(s => <option key={s}>{s}</option>)}</select></Field><Field label="Amount (₦)"><Amount /></Field><Field label="Reference"><input name="reference" maxLength="100" required /></Field><Field label="Evidence"><textarea name="evidence" required /></Field><Field label="Reason"><textarea name="reason" required /></Field><p className="finance-note">Evidence only. This cannot verify a payment or change registration eligibility.</p><button disabled={busy}>Record reconciliation evidence</button></form>}
  </details>
}
function FinanceTable({ rows, columns, onDetail }) {
  return rows.length ? <div className="finance-legacy-table"><table><thead><tr>{columns.map(c => <th key={c}>{financeColumnLabel(c)}</th>)}<th>Details</th></tr></thead><tbody>{rows.map((row, i) => <tr key={row.id || i}>{columns.map(c => <td key={c} data-label={financeColumnLabel(c)}>{c.endsWith('_kobo') ? naira(row[c]) : String(row[c] ?? '')}</td>)}<td><button type="button" onClick={() => onDetail(row)}>View</button></td></tr>)}</tbody></table></div> : <p>No matching records.</p>
}
export function TransactionDetail({ entry, edition, permissions, busy, onEdit, onDelete, onMutate, onReceipt, onBack }) {
  const [reason, setReason] = useState('')
  const manual = ['income', 'expense'].includes(entry.kind)
  const fields = ['title', 'kind', 'category', 'date', 'amount_kobo', 'payee', 'description', 'funding_income_label', 'allocated_kobo', 'remaining_kobo', 'reference', 'status', 'created_by', 'creation_date', 'created_at', 'updated_by', 'updated_at', 'registration_state', 'verified_kobo', 'excluded_reason', 'method', 'responsible', 'evidence']
  const values = fields.filter(key => entry[key] !== '' && entry[key] != null).map(key => [key, entry[key]])
  const additional = Object.entries(entry).filter(([key, value]) => !fields.includes(key) && !['can_edit', 'can_delete', 'manual_final', 'kind'].includes(key) && value !== '' && value != null)
  const available = canChangeTransaction(entry, permissions)
  // Historical status transitions remain available to the original roles.
  // Modern final records are changed only via audited edit/delete commands.
  const canFinalize = manual && entry.legacy_simple && entry.can_finalize_legacy
  const actions = manual && !entry.manual_final && !entry.is_deleted ? entryActions(entry, permissions).filter(action => action !== 'reverse' || !available) : []
  return <section className="finance-form"><div className="finance-form-body">
    <h2>{transactionTitle(entry)}</h2>
    <dl className="finance-detail-list">{values.map(([key, value]) => <div key={key}><dt>{key === 'date' && entry.kind === 'income' ? 'Date received' : financeColumnLabel(key)}</dt><dd>{key.endsWith('_kobo') ? naira(value) : String(value)}</dd></div>)}</dl>
    {additional.length > 0 && <details className="finance-optional-fields"><summary>More record information</summary><dl className="finance-detail-list">{additional.map(([key, value]) => <div key={key}><dt>{financeColumnLabel(key)}</dt><dd>{key.endsWith('_kobo') ? naira(value) : typeof value === 'object' ? JSON.stringify(value, null, 2) : String(value)}</dd></div>)}</dl></details>}
    {entry.kind === 'registration' && <p className="finance-note">Registration receipts are read-only. Reconciliation cannot verify payments or alter registration status.</p>}
    {canFinalize && <div className="finance-legacy-finalise">
      <p>Legacy entry: not included in totals.</p>
      <p className="finance-note">Confirm only if the money was actually {entry.kind === 'income' ? 'received' : 'spent'}. This action is audited.</p>
      <button type="button" className="finance-primary" disabled={busy} onClick={() => {
        const attested = window.confirm('Confirm this money was actually ' + (entry.kind === 'income' ? 'received' : 'spent') + '? The transaction will be included in financial totals.')
        if (attested) onMutate({ action: 'finalize_legacy', id: entry.id, version: entry.version, attested: true })
      }}>Confirm {entry.kind === 'income' ? 'received' : 'spent'}</button>
    </div>}
    {actions.length > 0 && <div className="finance-legacy-actions"><Field label="Action justification"><input value={reason} onChange={e => setReason(e.target.value)} required /></Field><div>{actions.map(action => <button type="button" key={action} disabled={busy || !reason.trim()} onClick={() => onMutate({ action, id: entry.id, version: entry.version, reason: reason.trim() })}>{legacyNames[action]}</button>)}</div></div>}
    {entry.has_receipt && <a className="finance-receipt-link" href={apiBase + financePath(edition, { receipt: entry.id })}>Download private receipt</a>}
    {manual && entry.status === 'draft' && permissions[entry.kind === 'income' ? 'record_income' : 'submit_expense'] && <form className="finance-legacy-form" onSubmit={onReceipt}>
      <Field label="Private receipt (PDF, PNG, JPEG; up to 2 MB)"><input name="receipt" type="file" accept="application/pdf,image/png,image/jpeg" required /></Field><Field label="Reason"><textarea name="reason" required /></Field><button disabled={busy}>Attach receipt</button>
    </form>}
  </div><div className="finance-form-footer"><button type="button" onClick={onBack} disabled={busy}>Close details</button>{available && entry.can_delete && <button type="button" className="finance-danger" disabled={busy} onClick={() => onDelete?.()}>Delete transaction</button>}{available && <button type="button" className="finance-primary" disabled={busy} onClick={() => onEdit(entry)}>Edit transaction</button>}</div></section>
}

function DeleteConfirmation({ entry, busy, onCancel, onConfirm }) {
  const confirmRef = useRef(null)
  useEffect(() => { confirmRef.current?.focus() }, [])
  const blocked = entry.kind === 'income' && Number.isSafeInteger(entry.allocated_kobo) && entry.allocated_kobo > 0
  return <section ref={confirmRef} tabIndex={-1} className="finance-delete-confirm" role="alertdialog" aria-label="Delete transaction confirmation">
    <h3>{blocked ? 'Income has linked expenses' : 'Delete this transaction?'}</h3>
    {blocked ? <p>{naira(entry.allocated_kobo)} is linked to this income. Edit those expenses and assign them to another income or general camp funds before deleting.</p> : <p>{transactionTitle(entry)} · {naira(entry.amount_kobo)}. This changes the financial totals, but the audit history is retained.</p>}
    <div><button type="button" onClick={onCancel} disabled={busy}>{blocked ? 'Back' : 'Cancel'}</button>{!blocked && <button type="button" className="finance-danger" onClick={onConfirm} disabled={busy}>Delete transaction</button>}</div>
  </section>
}

export default function Finance() {
  const [editions, setEditions] = useState([]), [edition, setEdition] = useState('')
  const [cachedPages, setCachedPages] = useState({})
  const [data, setData] = useState(null), [overviewSummary, setOverviewSummary] = useState(null), [loadedQuery, setLoadedQuery] = useState(''), [tab, setTab] = useState('Overview'), [screen, setScreen] = useState(null)
  const [filters, setFilters] = useState(emptyFilters), [error, setError] = useState(''), [busy, setBusy] = useState(false)
  const [revision, refresh] = useState(0), [notice, setNotice] = useState(''), [deleting, setDeleting] = useState(false)
  const [metadataRevision, refreshMetadata] = useState(0), [metadataLoading, setMetadataLoading] = useState(true), [refreshing, setRefreshing] = useState(false)
  const [reportMode, setReportMode] = useState('all'), [range, setRange] = useState({ date_from: '', date_to: '' })
  const [reportSummary, setReportSummary] = useState(null), [reportLoading, setReportLoading] = useState(false)
  const pendingMutation = useRef(false), mounted = useRef(false), headingRef = useRef(null), errorRef = useRef(null), noticeRef = useRef(null)
  const accessEpoch = useRef(0), mainRead = useRef(null), reportRead = useRef(null), bootstrapRead = useRef(null), bootstrapDone = useRef(false), lastRefresh = useRef(0)
  const [readFailed, setReadFailed] = useState(false), [reportLoadedQuery, setReportLoadedQuery] = useState('')
  const [workspaceSupported, setWorkspaceSupported] = useState(true)
  const query = tab === 'Transactions' && !workspaceSupported ? JSON.stringify({ ...clearEmpty(filters), compact: '1' }) : financeListQuery(tab, filters)
  const reportQuery = JSON.stringify(reportFilters(reportMode, range))
  const validReport = rangeValid(range) || reportMode === 'all'

  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  const clearPrivate = () => { accessEpoch.current++; bootstrapRead.current?.abort(); mainRead.current?.abort(); reportRead.current?.abort(); setData(null); setCachedPages({}); setOverviewSummary(null); setReportSummary(null); setScreen(null); setDeleting(false); setRefreshing(false); setReportLoading(false); forgetPages() }
  useEffect(() => {
    const controller = new AbortController()
    bootstrapRead.current = controller
    const epoch = accessEpoch.current
    setMetadataLoading(true)
    getOperationsData('/finance/?bootstrap=1&workspace=1', { signal: controller.signal, cache: 'no-store' }).then(result => {
      if (controller.signal.aborted || epoch !== accessEpoch.current) return
      if (result.edition) {
        bootstrapDone.current = true
        setWorkspaceSupported(!result.permissions?.view_details || !!result.workspace_pages)
        setData(result); setOverviewSummary(result.summary); setLoadedQuery(workspaceQuery); setCachedPages({ [workspaceQuery]: result })
        setEditions([result.edition]); setEdition(String(result.edition.id))
      }
    }).catch(e => { if (!controller.signal.aborted) { if (financeDenied(e)) clearPrivate(); setError(e.message) } })
      .finally(() => { if (!controller.signal.aborted) setMetadataLoading(false) })
    return () => controller.abort()
  }, [metadataRevision])
  useEffect(() => {
    if (!edition || JSON.parse(query).report_summary) { setRefreshing(false); return }
    if (bootstrapDone.current && query === workspaceQuery && revision === 0) {
      bootstrapDone.current = false
      return
    }
    bootstrapDone.current = false
    const controller = new AbortController()
    mainRead.current = controller
    const epoch = accessEpoch.current
    setRefreshing(true); setReadFailed(false)
    getOperationsData(financePath(edition, JSON.parse(query)), { signal: controller.signal, cache: 'no-store' }).then(result => {
      if (controller.signal.aborted || epoch !== accessEpoch.current) return
      if (query === workspaceQuery) setWorkspaceSupported(!result.permissions?.view_details || !!result.workspace_pages)
      setData(result); setLoadedQuery(query); setReadFailed(false); setError('')
      setCachedPages(previous => {
        if (!result.permissions?.view_details) return {}
        // Bounded, in-memory cache; only exact server query keys are reusable.
        const next = { ...previous }
        delete next[query]
        next[query] = result
        const keys = Object.keys(next).filter(key => key !== workspaceQuery)
        while (keys.length > 5) delete next[keys.shift()]
        return next
      })
      const filterValues = JSON.parse(query)
      if (!filterValues.date_from && !filterValues.date_to) setOverviewSummary(result.summary)
      if (!result.permissions?.export) { setReportSummary(null); reportRead.current?.abort(); setReportLoading(false) }
      if (!result.permissions?.view_details) { setScreen(null); setDeleting(false); setReportSummary(null) }
      else {
        setScreen(current => {
          if (current?.type === 'record' && !result.permissions[current.kind === 'income' ? 'record_final_income' : 'record_final_expenses']) return null
          if (current?.type === 'edit' && !canChangeTransaction(current.entry, result.permissions)) return null
          return current
        })
      }
    }).catch(e => { if (!controller.signal.aborted) { if (financeDenied(e)) clearPrivate(); else setReadFailed(true); setError(e.message) } })
      .finally(() => { if (!controller.signal.aborted) setRefreshing(false) })
    return () => controller.abort()
  }, [edition, query, revision])
  const canReport = !!(data?.permissions?.view_details && data?.permissions?.export)
  useEffect(() => {
    if (!edition || tab !== 'Reports' || !validReport || !canReport) { setReportLoading(false); return }
    const controller = new AbortController()
    reportRead.current = controller
    const epoch = accessEpoch.current
    setReportLoading(true)
    getOperationsData(financePath(edition, { ...JSON.parse(reportQuery), report_summary: '1' }), { signal: controller.signal, cache: 'no-store' }).then(result => {
      if (!controller.signal.aborted && epoch === accessEpoch.current) {
        setReportSummary(result.summary); setReportLoadedQuery(reportQuery); setError('')
      }
    }).catch(e => { if (!controller.signal.aborted) { if (financeDenied(e)) clearPrivate(); setError(e.message) } })
      .finally(() => { if (!controller.signal.aborted) setReportLoading(false) })
    return () => controller.abort()
  }, [edition, tab, reportQuery, validReport, canReport, revision])
  useEffect(() => {
    // Cross-account figures refresh while this screen is open. Do not clear
    // form inputs or overwrite a pending save; permission refusals clear data.
    if (!edition) return
    const update = () => {
      if (document.visibilityState === 'visible' && !pendingMutation.current && !refreshing && !reportLoading && Date.now() - lastRefresh.current > 2000) {
        lastRefresh.current = Date.now(); refresh(r => r + 1)
      }
    }
    const timer = window.setInterval(update, 30000)
    document.addEventListener('visibilitychange', update)
    window.addEventListener('focus', update)
    return () => { window.clearInterval(timer); document.removeEventListener('visibilitychange', update); window.removeEventListener('focus', update) }
  }, [edition, refreshing, reportLoading])
  useEffect(() => { const expire = () => clearPrivate(); window.addEventListener('operations-session-expired', expire); return () => window.removeEventListener('operations-session-expired', expire) }, [])
  useEffect(() => { if (screen) headingRef.current?.focus() }, [screen])
  useEffect(() => { if (error) errorRef.current?.focus() }, [error])
  useEffect(() => { if (notice) noticeRef.current?.focus() }, [notice])
  function reload() {
    setError('')
    if (!edition) refreshMetadata(r => r + 1)
    else refresh(r => r + 1)
  }
  function changeTab(next) { setScreen(null); setDeleting(false); setTab(next); setError(''); setNotice('') }
  function goBack() { setScreen(null); setDeleting(false); setError('') }
  function onAction(next) {
    if (next === 'Transactions') changeTab(next)
    else { setError(''); setNotice(''); setScreen({ type: 'record', kind: next }) }
  }
  function onDetail(entry) { setError(''); setScreen({ type: 'detail', entry }); setDeleting(false) }
  function onEdit(entry) { setError(''); setScreen({ type: 'edit', entry }); setDeleting(false) }
  async function mutate(payload) {
    if (pendingMutation.current || busy) return false
    pendingMutation.current = true; mainRead.current?.abort(); reportRead.current?.abort(); setRefreshing(false); setBusy(true); setError(''); setNotice('')
    try {
      const result = await postOperationsData(financePath(edition), payload)
      if (!mounted.current) return false
      const confirmedSummary = acknowledgedFinanceSummary(result)
      if (confirmedSummary) setOverviewSummary(confirmedSummary)
      setNotice(payload.action === 'record_income' ? 'Income recorded.' : payload.action === 'record_expenses' ? (payload.items.length === 1 ? 'Expense recorded.' : payload.items.length + ' expenses recorded.') : payload.action === 'edit_manual' ? 'Changes saved.' : payload.action === 'delete_manual' ? 'Transaction deleted.' : payload.action === 'finalize_legacy' ? 'Legacy entry confirmed and included in totals.' : 'Financial action recorded.')
      setCachedPages({}); setLoadedQuery(''); setScreen(null); setDeleting(false); setRefreshing(true); refresh(r => r + 1)
      return true
    } catch (e) {
      if (mounted.current) { if (financeDenied(e)) clearPrivate(); setError((!e.status || e.status >= 500) ? (e.message || 'The save could not be confirmed.') + ' Retry this same form before recording again.' : e.message) }
      return false
    } finally { pendingMutation.current = false; if (mounted.current) setBusy(false) }
  }
  async function exportReport(report, output) {
    if (busy || pendingMutation.current || !validReport || !canReport) return
    pendingMutation.current = true; setBusy(true); setError('')
    try {
      const response = await fetch(apiBase + financePath(edition, { ...JSON.parse(reportQuery), export: report, output }), { credentials: 'include', cache: 'no-store' })
      if (!response.ok) await readApiResponse(response)
      const expectedType = output === 'pdf' ? 'application/pdf' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      if (!(response.headers.get('Content-Type') || '').includes(expectedType)) throw new Error('The report download returned an unexpected file. Please retry.')
      const blob = await response.blob()
      if (!mounted.current) return
      const url = URL.createObjectURL(blob), link = document.createElement('a')
      link.href = url; link.download = 'dic-finance-' + report + '.' + output
      document.body.append(link); link.click(); link.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000)
    } catch (e) { if (mounted.current) { if (financeDenied(e)) clearPrivate(); setError(e.message) } }
    finally { pendingMutation.current = false; if (mounted.current) setBusy(false) }
  }
  async function attachReceipt(event) {
    event.preventDefault()
    if (pendingMutation.current || busy || !screen?.entry) return
    pendingMutation.current = true; setBusy(true); setError('')
    try {
      const form = new FormData(event.currentTarget)
      form.set('action', 'receipt'); form.set('id', screen.entry.id); form.set('version', String(screen.entry.version))
      const token = await getCsrfToken()
      const response = await fetch(apiBase + financePath(edition), { method: 'POST', credentials: 'include', cache: 'no-store', headers: { 'X-CSRFToken': token }, body: form })
      await readApiResponse(response)
      if (mounted.current) { setCachedPages({}); setLoadedQuery(''); setScreen(null); refresh(r => r + 1); setNotice('Private receipt attached.') }
    } catch (e) { if (mounted.current) { if (financeDenied(e)) clearPrivate(); setError(e.message) } }
    finally { pendingMutation.current = false; if (mounted.current) setBusy(false) }
  }

  const permissions = data?.permissions || {}, summary = data?.summary || {}
  const cached = permissions.view_details && cachedPages[query]
  const currentResponse = loadedQuery === query ? data : cached
  const currentData = query === workspaceQuery && permissions.view_details
    ? (workspacePage(currentResponse, tab === 'Transactions' ? filters.kind : 'all') || (tab === 'Overview' ? currentResponse : null)) : currentResponse
  const sources = permissions.view_details ? data?.income_sources || [] : []
  const rows = permissions.view_details ? currentData?.transactions || [] : []
  const title = screen?.type === 'record' ? screen.kind === 'income' ? 'Record income' : 'Record expenses' : screen?.type === 'edit' ? 'Edit ' + screen.entry.kind : screen?.type === 'detail' ? 'Transaction details' : 'Finance Centre'
  return <div className="finance-page">
    <header className="ops-page-heading finance-executive-heading"><div><span className="ops-eyebrow">{editions.find(row => String(row.id) === edition)?.name || 'DIC 2026'}</span><h1 ref={headingRef} tabIndex={-1}>{title}</h1>{screen && <button type="button" className="finance-text-button finance-back" onClick={goBack} disabled={busy}>← {tab === 'Transactions' ? 'Transactions' : 'Finance Centre'}</button>}</div></header>
    {!screen && <nav className="finance-executive-tabs" aria-label="Finance sections">{financeSections.map(section => <button type="button" key={section} aria-current={tab === section ? 'page' : undefined} disabled={busy || metadataLoading || !data} onClick={() => changeTab(section)}>{section}</button>)}</nav>}
    {error && <div ref={errorRef} tabIndex={-1} className="finance-error" role="alert">{error} {!busy && !screen && <button type="button" onClick={reload}>Retry</button>}</div>}
    {notice && <p ref={noticeRef} tabIndex={-1} role="status" className="finance-success">{notice}{refreshing ? ' Updating figures…' : ''}</p>}
    {metadataLoading || (!data && edition && !error) ? <p role="status">Loading Finance…</p> : null}
    {!metadataLoading && !error && !edition && <p role="status">No active camp edition is available.</p>}
    {!data && !screen && tab === 'Overview' && !error && <FinanceOverview loading busy />}
    {data && <>
      {screen?.type === 'record' && permissions.view_details && (screen.kind === 'income' ? permissions.record_final_income : permissions.record_final_expenses) && <FinanceEntryForm key={screen.kind} kind={screen.kind} busy={busy} sources={sources} onCancel={goBack} onSubmit={mutate} />}
      {screen?.type === 'detail' && permissions.view_details && <TransactionDetail entry={screen.entry} edition={edition} permissions={permissions} busy={busy} onEdit={onEdit} onDelete={() => setDeleting(true)} onMutate={mutate} onReceipt={attachReceipt} onBack={goBack} />}
      {screen?.type === 'edit' && canChangeTransaction(screen.entry, permissions) && <>
        <FinanceEditForm key={screen.entry.id} entry={screen.entry} sources={sources} busy={busy} onSubmit={mutate} onDelete={() => setDeleting(true)} onCancel={goBack} />
      </>}
      {deleting && screen?.entry?.can_delete && canChangeTransaction(screen.entry, permissions) && <DeleteConfirmation entry={screen.entry} busy={busy} onCancel={() => setDeleting(false)} onConfirm={() => mutate({ action: 'delete_manual', id: screen.entry.id, version: screen.entry.version })} />}
      {!screen && tab === 'Overview' && <>
        <FinanceOverview summary={overviewSummary || (currentData ? summary : {})} permissions={permissions} transactions={currentData ? rows : []} busy={busy || !currentData} onAction={onAction} onDetail={onDetail} onEdit={onEdit} />
        {refreshing && !notice && <small className="finance-note" role="status">Refreshing figures…</small>}{readFailed && <p className="finance-note" role="status">Figures could not refresh. They may be out of date.</p>}
      </>}
      {!screen && tab === 'Transactions' && (permissions.view_details ? <>
        <TransactionHistory data={currentData || {}} rows={currentData ? rows : []} permissions={permissions} filters={filters} busy={busy} refreshing={refreshing && !!currentData} loading={!currentData && !error} onFilters={setFilters} onDetail={onDetail} onEdit={onEdit} />
        <LegacyControls data={currentData || {}} permissions={permissions} busy={busy} onMutate={mutate} onDetail={onDetail} />
      </> : <p>Finance transaction-detail permission is required.</p>)}
      {!screen && tab === 'Reports' && <FinanceReports summary={reportLoadedQuery === reportQuery ? reportSummary || {} : reportMode === 'all' ? overviewSummary || {} : {}} permissions={permissions} mode={reportMode} setMode={setReportMode} range={range} setRange={setRange} busy={busy} loading={reportLoading || ((reportLoadedQuery !== reportQuery || !reportSummary) && validReport && canReport && !error)} onExport={exportReport} />}
    </>}
  </div>
}
