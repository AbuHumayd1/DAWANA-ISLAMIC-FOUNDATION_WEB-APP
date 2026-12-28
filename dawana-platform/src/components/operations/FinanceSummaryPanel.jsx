import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { getOperationsData } from '../../services/operationsApi'
import './FinanceSummaryPanel.css'

const fields = [
  ['registration_revenue_kobo', 'Registration revenue'],
  ['other_income_kobo', 'Other income'],
  ['total_income_kobo', 'Total income'],
  ['expenditure_kobo', 'Total expenses'],
  ['available_balance_kobo', 'Available balance'],
]
const money = kobo => Number.isSafeInteger(kobo)
  ? new Intl.NumberFormat('en-NG', { style: 'currency', currency: 'NGN' }).format(kobo / 100)
  : 'Unavailable'

// Deliberately render ONLY the server's five authoritative totals. No local
// arithmetic, registration eligibility assumptions or cached transaction rows.
export function FinanceSummaryMetrics({ summary }) {
  return <dl className="ops-finance-summary-values">
    {fields.map(([key, label]) => <div key={key} data-finance-metric={key}>
      <dt>{label}</dt><dd>{money(summary?.[key])}</dd>
    </div>)}
  </dl>
}

export default function FinanceSummaryPanel({ edition, allowed }) {
  const path = allowed && /^[1-9]\d*$/.test(String(edition))
    ? '/finance/?' + new URLSearchParams({ edition: String(edition), summary: '1' }) : ''
  const [state, setState] = useState({ path: '', summary: null, error: '' })
  const [retry, setRetry] = useState(0)

  useEffect(() => {
    if (!path) return
    let stopped = false, pending = false, lastStarted = 0, controller
    const reset = () => {
      controller?.abort()
      setState({ path, summary: null, error: '' })
    }
    const load = async (force = false) => {
      if (stopped || document.hidden || pending || (!force && Date.now() - lastStarted < 2000)) return
      controller = new AbortController()
      const current = controller
      pending = true
      lastStarted = Date.now()
      try {
        const data = await getOperationsData(path, { signal: current.signal, cache: 'no-store' })
        if (!stopped && !document.hidden && !current.signal.aborted) {
          setState({ path, summary: data.summary || null, error: data.summary ? '' : 'Finance totals are unavailable.' })
        }
      } catch (error) {
        // Never keep even aggregate finance values on permission denial or
        // other failures. No cross-page or persistent cache is used here.
        if (!stopped && !current.signal.aborted) setState({ path, summary: null, error: error.message || 'Finance totals are unavailable.' })
      } finally {
        pending = false
        if (!stopped && current.signal.aborted && !document.hidden) load(true)
      }
    }
    const visible = () => { if (document.hidden) reset(); else load(true) }
    const focus = () => load()
    load(true)
    const timer = window.setInterval(focus, 12000)
    window.addEventListener('focus', focus)
    document.addEventListener('visibilitychange', visible)
    window.addEventListener('operations-session-expired', reset)
    return () => {
      stopped = true
      controller?.abort()
      clearInterval(timer)
      window.removeEventListener('focus', focus)
      document.removeEventListener('visibilitychange', visible)
      window.removeEventListener('operations-session-expired', reset)
    }
  }, [path, retry])

  if (!path) return null
  const same = state.path === path
  const summary = same ? state.summary : null
  const error = same ? state.error : ''
  return <section className="ops-finance-summary ops-panel" aria-label="Finance overview">
    <header className="ops-panel-heading"><div><h2>Finance overview</h2><span className="ops-finance-summary-caption">Recorded balance · not bank settlement</span></div><Link to="/dic/operations/finance" className="ops-text-link">Finance Centre →</Link></header>
    {summary ? <FinanceSummaryMetrics summary={summary} /> : error
      ? <div className="ops-finance-summary-status" role="alert"><span>{error}</span><button className="ops-button ops-button-secondary" onClick={() => setRetry(n => n + 1)}>Retry</button></div>
      : <p className="ops-finance-summary-status" role="status">Loading finance totals…</p>}
  </section>
}
