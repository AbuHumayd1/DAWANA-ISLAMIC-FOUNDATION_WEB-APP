export const financeSections = ['Overview', 'Transactions', 'Reports']
export function receivedKobo(summary = {}) {
  const values = [summary.registration_revenue_kobo, summary.other_income_kobo]
  if (!values.every(Number.isSafeInteger)) return null
  const total = values[0] + values[1]
  return Number.isSafeInteger(total) ? total : null
}

// Presentation of already authorized, loaded rows only; never a second ledger.
export function recentFinanceRows(payments = [], entries = []) {
  return [
    ...payments.map(row => ({ id: `payment-${row.id}`, source: 'Online registration',
      amount_kobo: row.verified_kobo, date: row.date, registration_state: row.registration_state || '',
      status: row.verified_kobo > 0 ? 'Received' : `Not received (${row.excluded_reason || row.status})`, record: row })),
    ...entries.map(row => ({ id: `entry-${row.id}`, source: row.kind === 'income' ? 'Other income' : 'Expense',
      amount_kobo: row.amount_kobo, date: row.date, registration_state: 'Not applicable', status: row.status, record: row })),
  ].sort((a, b) => String(b.date).localeCompare(String(a.date)) || a.id.localeCompare(b.id)).slice(0, 10)
}
export function naira(kobo) {
  if (!Number.isSafeInteger(kobo)) return 'Unavailable'
  return new Intl.NumberFormat('en-NG', { style: 'currency', currency: 'NGN' }).format(kobo / 100)
}
export function financePath(edition, filters = {}) {
  if (!/^[1-9]\d*$/.test(String(edition))) throw new Error('Choose a camp edition.')
  return `/finance/?${new URLSearchParams({ edition: String(edition), ...filters })}`
}
export function entryActions(entry, permissions) {
  const result = []
  if (entry.status === 'draft' && permissions[entry.kind === 'income' ? 'record_income' : 'submit_expense']) result.push('submit')
  if (entry.status === 'submitted' && permissions.approve) result.push('approve', 'reject')
  if (entry.status === 'approved' && entry.kind === 'expense' && permissions.confirm_payment) result.push('pay')
  if (['draft', 'submitted'].includes(entry.status) && permissions.approve) result.push('cancel')
  if (['approved', 'paid'].includes(entry.status) && permissions.reconcile) result.push('reverse')
  return result
}

export function financeColumnLabel(column) {
  return column.endsWith('_kobo') ? column.slice(0, -5).replaceAll('_', ' ') + ' (NGN)' : column.replaceAll('_', ' ')
}

// Validate an exact decimal amount for display and allocation previews. The
// server remains the authority for every financial mutation and total.
export function amountKobo(value) {
  const match = String(value ?? '').trim().match(/^(\d+)(?:\.(\d{1,2}))?$/)
  if (!match) return null
  const cents = Number(match[1]) * 100 + Number((match[2] || '').padEnd(2, '0'))
  return Number.isSafeInteger(cents) && cents > 0 ? cents : null
}
export function amountInput(kobo) {
  return Number.isSafeInteger(kobo) ? (kobo / 100).toFixed(2) : ''
}
export function expenseTotal(items = []) {
  let total = 0
  for (const item of items) {
    const cents = amountKobo(item.amount)
    if (cents === null) {
      if (String(item.amount ?? '').trim()) return null
      continue
    }
    total += cents
    if (!Number.isSafeInteger(total)) return null
  }
  return total
}
export function localFinanceDay(now = new Date()) {
  const values = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Lagos', year: 'numeric', month: '2-digit', day: '2-digit'
  }).formatToParts(now).map(({ type, value }) => [type, value]))
  return values.year + '-' + values.month + '-' + values.day
}
export function reportFilters(mode, range = {}) {
  return mode === 'range' ? Object.fromEntries(['date_from', 'date_to'].filter(k => range[k]).map(k => [k, range[k]])) : {}
}
export function rangeValid(range = {}) {
  return !range.date_from || !range.date_to || range.date_from <= range.date_to
}
export function transactionStatus(row) {
  if (row.kind === 'registration') return row.verified_kobo > 0 ? 'Received' : 'Not received'
  if ((row.status === 'approved' && row.kind === 'income') || (row.status === 'paid' && row.kind === 'expense')) return 'Recorded'
  if (row.legacy_simple && !row.manual_final && ['draft', 'submitted', 'approved'].includes(row.status)) return 'Legacy · not in totals'
  if (row.status === 'draft') return 'Draft · review'
  if (row.status === 'approved') return 'Approved · unpaid'
  return String(row.status || 'Unavailable').replace(/^./, c => c.toUpperCase())
}
export function transactionTitle(row) {
  return row.title || (row.kind === 'registration' ? 'Online registration' : row.kind === 'income' ? 'Other income' : 'Expense')
}
export function canChangeTransaction(entry, permissions = {}) {
  return !!(permissions.view_details && entry?.can_edit && (
    entry.kind === 'income' ? permissions.edit_manual_income :
      entry.kind === 'expense' ? permissions.edit_manual_expenses : false))
}

// A mutation may carry the authoritative all-time snapshot. Accept it only
// when all cash totals are present as exact kobo integers; a legacy response
// without a snapshot simply triggers the normal refetch.
export function acknowledgedFinanceSummary(response) {
  const summary = response?.summary
  const keys = ['registration_revenue_kobo', 'other_income_kobo', 'total_income_kobo', 'expenditure_kobo', 'available_balance_kobo']
  return summary && keys.every(key => Number.isSafeInteger(summary[key])) ? summary : null
}
