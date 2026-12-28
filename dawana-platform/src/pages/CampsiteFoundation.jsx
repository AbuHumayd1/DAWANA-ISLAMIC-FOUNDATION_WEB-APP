import ArrivalMonitor from '../components/operations/ArrivalMonitor'
import CampCountdown,{useCampClock} from '../components/dic/CampCountdown'
import './CampCommandCentre.css'
import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { getOperationsData } from '../services/operationsApi'
import { campsiteModules, campsiteMetricValue, campsiteOverviewPath } from '../services/campsiteModules'
import { HelpDetails } from '../components/operations/OperationsControls'
import FinanceSummaryPanel from '../components/operations/FinanceSummaryPanel'

export function PlannedCampsiteModule({ moduleKey, user }) {
  const module = campsiteModules[moduleKey]
  if (!module || (module.permission && !user.permissions[module.permission])) {
    return <section className="ops-panel" role="alert"><h1>Access denied</h1><p>Your account does not have permission to view this module.</p></section>
  }
  if (module.implemented) return <section className="ops-panel"><h1>{module.title}</h1><p>{module.available}</p><Link to={`/dic/operations/${moduleKey}`}>Open {module.title}</Link></section>
  return <>
    <div className="ops-page-heading"><div><span className="ops-eyebrow">Campsite operations · Planned module</span><h1>{module.title}</h1><p>{module.summary}</p></div></div>
    <section className="ops-panel"><h2>Coming in a later phase</h2><p>{module.available}</p>
      <HelpDetails label="What is planned?"><p>{module.approvals}</p><ul className="campsite-plan-list">{module.planned.map(item => <li key={item}>{item}</li>)}</ul>
      <p>Records and reports will be kept separately for each camp. New forms and approvals will be added in later phases.</p></HelpDetails>
      {moduleKey === 'finance' && <Link className="ops-button ops-button-secondary" to="/dic/operations/payments">Review registration payment attempts</Link>}
      {moduleKey === 'reporting-hub' && user.permissions.export_reports && <Link className="ops-button ops-button-secondary" to="/dic/operations/reports">Open existing operational exports</Link>}
    </section>
  </>
}

const readinessMetrics = [
  ['awaiting_house_assignment', 'Awaiting a house'],
  ['active_ids', 'Active ID cards'],
  ['additional_attendees', 'Guests & officials'],
  ['total_recorded_arrivals', 'Total recorded arrivals'],
]

export function CampsiteMetrics({ metrics, definitions }) {
  return <section className="ops-metric-grid campsite-metrics command-essential-metrics" aria-label="Campsite readiness metrics">
    {readinessMetrics.map(([key,label]) => <article className="ops-metric-card" data-metric={key} key={key} title={definitions?.[key]}>
      <div className="ops-metric-copy"><span>{label}</span><strong className={metrics?.[key] == null ? 'ops-metric-unavailable' : undefined}>{campsiteMetricValue(metrics?.[key])}</strong></div>
    </article>)}
  </section>
}

export default function CampsiteFoundation({ user } = {}) {
  const edition = ''
  const [state, setState] = useState({ data: null, error: '', path: '' })
  const [refresh, setRefresh] = useState(0)
  useEffect(() => { const timer = window.setInterval(() => { if (!document.hidden) setRefresh(value => value+1) }, 30000); return () => window.clearInterval(timer) }, [])
  let path, pathError
  try { path = campsiteOverviewPath(edition) } catch (error) { pathError = error.message }
  useEffect(() => {
    if (!path) return
    let live = true
    const controller = new AbortController()
    getOperationsData(path, { signal: controller.signal })
      .then(data => { if (live) setState({ data, path, error: '' }) })
      .catch(error => { if (live) setState(old => ({ data: old.path === path && ![401,403].includes(error.status) ? old.data : null, path, error: error.message })) })
    return () => { live = false; controller.abort() }
  }, [path, refresh])
  const loading = path && state.path !== path
  const error = pathError || (state.path === path && state.error)
  const data = !loading ? state.data : null
  const clock = useCampClock(data?.edition)
  const phase = clock?.stage || 'unknown'
  const guidance = {before:"Registration, verification and camper readiness",arrival:"Check-in, identification and house allocation",during:"Programme, announcements and house competition",final:"Final-day feedback, departures and reporting",after:"Review the edition’s records and reports"}[phase]
  return <div className="camp-command-centre" data-phase={phase}>
    <div className="ops-page-heading"><div><span className="ops-eyebrow">DIC staff workspace</span><h1>Camp command centre</h1><p>{guidance || "Your camp information at a glance."}</p></div>{user?.can_access_campsite && user.permissions?.camper_account_recovery && <Link className="ops-button ops-button-secondary" to="/dic/operations/camper-account-recovery">Camper Account Recovery</Link>}</div>
    {error && !data ? <section className="ops-error" role="alert"><p>{error}</p><button className="ops-button ops-button-secondary" onClick={() => { setState({ data: null, error: '', path: '' }); setRefresh(value => value+1) }}>Retry overview</button></section>
      : loading || !data ? <section className="ops-panel" aria-busy="true" role="status">Loading authorised campsite information…</section>
        : <>
          {!data.edition ? <section className="ops-panel"><h2>No camp edition configured</h2><p>An authorised administrator must configure the camp before operational metrics are available.</p></section>
            : <><CampCountdown edition={data.edition} staff compact /><ArrivalMonitor edition={data.edition.id} data={data.arrival} error={error}/><h2 className="command-section-title">Other camp essentials</h2><CampsiteMetrics metrics={data.metrics} definitions={data.definitions} />
              {user?.can_access_campsite && user?.permissions?.finance && <FinanceSummaryPanel key={user.id} edition={data.edition.id} allowed />}
              </>}
        </>}
  </div>
}
