import ArrivalMonitor from '../components/operations/ArrivalMonitor'
import CampCountdown,{useCampClock} from '../components/dic/CampCountdown'
import './CampCommandCentre.css'
import { useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { getOperationsData } from '../services/operationsApi'
import { campsiteModules, campsiteMetricValue, campsiteOverviewPath } from '../services/campsiteModules'
import { HelpDetails } from '../components/operations/OperationsControls'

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

const metricDefinitions = [
  ['total_recorded_arrivals','Total recorded arrivals','Registered check-ins plus additional attendees'],
  ['additional_attendees','Additional attendees','Guests and officials recorded by name'],
  ['eligible_participants', 'Verified eligible campers', 'Confirmed payments or authorized tutors; entitlement checks passed'],
  ['registered_participants', 'Active registration attempts', 'Includes unpaid attempts; not confirmed camp registrations'],
  ['awaiting_payment_verification', 'Awaiting verification', 'Registration or payment pending'],
  ['assigned_participants', 'Assigned to houses', 'Recorded house assignments'],
  ['awaiting_house_assignment', 'Awaiting a house', 'Eligible, without an assignment'],
  ['active_ids', 'Active participant ID cards', 'Eligible, issued and unexpired'],
  ['requiring_attention', 'Needs attention', 'Staff review required'],
  ['checked_in', 'Initial check-ins', 'Physical arrival recorded'],
  ['eligible_not_arrived', 'Eligible campers yet to arrive', 'Verified eligibility without arrival record'],
  ['attendance', 'Campsite attendance', 'Daily attendance is not measured here'],
]

export function CampsiteMetrics({ metrics, definitions, phase }) {
  const priority = {arrival:['total_recorded_arrivals','checked_in','eligible_not_arrived','active_ids','awaiting_house_assignment'],during:['total_recorded_arrivals','checked_in','requiring_attention','attendance'],final:['total_recorded_arrivals','checked_in','attendance','requiring_attention'],after:['checked_in','attendance','eligible_participants']}[phase] || ['eligible_participants','awaiting_payment_verification','awaiting_house_assignment','active_ids']
  const ordered = [...metricDefinitions].sort((a,b)=>(priority.includes(a[0])?priority.indexOf(a[0]):99)-(priority.includes(b[0])?priority.indexOf(b[0]):99))
  return <><section className="ops-metric-grid campsite-metrics" aria-label="Campsite readiness metrics">
    {ordered.filter(([key]) => key in (metrics || {}) || !['checked_in','eligible_not_arrived','total_recorded_arrivals','additional_attendees'].includes(key)).map(([key,label,note]) => <article className="ops-metric-card" data-metric={key} key={key} title={definitions?.[key]}>
      <div className="ops-metric-copy"><span>{label}</span><strong className={metrics?.[key] == null ? 'ops-metric-unavailable' : undefined}>{campsiteMetricValue(metrics?.[key])}</strong><small>{note}</small></div>
    </article>)}
  </section><HelpDetails><p>ID cards and house assignments do not confirm that someone has arrived at camp.</p>
    <dl className="ops-metric-definitions">{ordered.filter(([key]) => key in (metrics || {}) || !['checked_in','eligible_not_arrived'].includes(key)).map(([key,label]) => <div key={key}><dt>{label}</dt><dd>{definitions?.[key] || 'Definition unavailable; refresh the overview.'}</dd></div>)}</dl>
  </HelpDetails></>
}

export default function CampsiteFoundation({ user }) {
  const [params, setParams] = useSearchParams()
  const edition = params.get('edition') || ''
  const [state, setState] = useState({ data: null, error: '', path: '' })
  const [refresh, setRefresh] = useState(0)
  useEffect(() => { const timer = window.setInterval(() => { if (!document.hidden) setRefresh(value => value+1) }, 60000); return () => window.clearInterval(timer) }, [])
  let path, pathError
  try { path = campsiteOverviewPath(edition) } catch (error) { pathError = error.message }
  useEffect(() => {
    if (!path) return
    let live = true
    const controller = new AbortController()
    getOperationsData(path, { signal: controller.signal })
      .then(data => { if (live) setState({ data, path, error: '' }) })
      .catch(error => { if (live) setState({ data: null, path, error: error.message }) })
    return () => { live = false; controller.abort() }
  }, [path, refresh])
  const loading = path && state.path !== path
  const error = pathError || (state.path === path && state.error)
  const data = !loading && !error ? state.data : null
  const clock = useCampClock(data?.edition)
  const phase = clock?.stage || 'unknown'
  const guidance = {before:"Registration, verification and camper readiness",arrival:"Check-in, identification and house allocation",during:"Programme, announcements and house competition",final:"Final-day feedback, departures and reporting",after:"Review the edition’s records and reports"}[phase]
  const shortcutPriority = {"before":["participants","houses","participant-ids","id-printing","classes","announcements","check-in","scoring","reporting-hub"],"arrival":["check-in","participant-ids","houses","participants","id-printing","classes","announcements","scoring","reporting-hub"],"during":["timetables","announcements","scoring","check-in","classes","participants","houses","participant-ids","id-printing","reporting-hub"],"final":["reporting-hub","feedback","check-in","announcements","scoring","participants","houses","participant-ids","id-printing","classes"],"after":["reporting-hub","feedback","scoring","participants","check-in","houses","participant-ids","id-printing","classes","announcements"]}[phase] || []
  const shortcut = key => ({ order: shortcutPriority.includes(key) ? shortcutPriority.indexOf(key) : 99 })
  const scoped = key => '/dic/operations/' + key + (data?.edition ? '?edition=' + encodeURIComponent(data.edition.id) : '')
  return <div className="camp-command-centre" data-phase={phase}>
    <div className="ops-page-heading"><div><span className="ops-eyebrow">DIC staff workspace</span><h1>Camp command centre</h1><p>{guidance || "Your camp information at a glance."}</p></div></div>
    {error ? <section className="ops-error" role="alert"><p>{error}</p><button className="ops-button ops-button-secondary" onClick={() => { setState({ data: null, error: '', path: '' }); setRefresh(value => value+1) }}>Retry overview</button>{edition && <button className="ops-button ops-button-secondary" onClick={() => setParams({})}>Use current edition</button>}</section>
      : loading || !data ? <section className="ops-panel" aria-busy="true" role="status">Loading authorised campsite information…</section>
        : <>
          <label className="ops-filter campsite-edition">Camp edition<select value={data.edition?.id || ''} onChange={event => setParams({ edition: event.target.value })}>
            {!data.edition && <option value="">No camp edition configured</option>}
            {(data.editions || []).map(item => <option key={item.id} value={item.id}>{item.name} ({item.year})</option>)}
          </select></label>
          {!data.edition ? <section className="ops-panel"><h2>No camp edition configured</h2><p>An authorised administrator must configure the camp before operational metrics are available.</p></section>
            : <><p className="campsite-context">Showing <strong>{data.edition.name}</strong>.</p>
              <ArrivalMonitor edition={data.edition.id}/><CampCountdown edition={data.edition} staff compact /><h2 className="command-section-title">{phase === 'before' ? 'Registration & readiness' : 'Camp operational overview'}</h2><CampsiteMetrics metrics={data.metrics} definitions={data.definitions} phase={phase} />
              <p className="ops-small-note">Metrics refresh every minute while this page is visible. Daily attendance is separate from initial arrival.</p></>}
        </>}
    <section className="ops-panel command-shortcuts"><h2>Operations shortcuts</h2><div className="campsite-module-grid">
      {user.permissions.check_in && <Link to={scoped("headcount")}><strong>Camp Headcount</strong><span>Record visiting scholars, officials and guests.</span></Link>}
      {user.permissions.timetables && <Link style={shortcut("timetables")} to={scoped("timetables")}><strong>Timetables</strong><span>Manage published programme and meals.</span></Link>}
      {user.permissions.feedback && <Link style={shortcut("feedback")} to={scoped("feedback")}><strong>Feedback</strong><span>Review authorised feedback summaries.</span></Link>}
      {user.permissions.classes && <Link style={shortcut('classes')} to={scoped('classes')}><svg className="command-shortcut-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 7l9-4 9 4-9 4-9-4zm3 3v7l6 3 6-3v-7"/></svg><strong>Classes</strong><span>Manage camp classes and camper assignments.</span></Link>}
      {user.permissions.announcements && <Link style={shortcut('announcements')} to={scoped('announcements')}><svg className="command-shortcut-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 10v4h4l11 5V5L7 10H3zm4 4 2 6"/></svg><strong>Announcements</strong><span>Review drafts, visibility windows and publication.</span></Link>}
        {user.permissions.export_reports && <Link style={shortcut('reporting-hub')} to={scoped('reporting-hub')}><svg className="command-shortcut-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 20V4h16v16H4zm4-4v-4m4 4V8m4 8v-6"/></svg><strong>Comprehensive reporting</strong><span>Permission-scoped analytics, CSV and printable reports.</span></Link>}
      <Link style={shortcut('check-in')} to={scoped('check-in')}><svg className="command-shortcut-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 8V4h4m8 0h4v4m0 8v4h-4m-8 0H4v-4m4-4 3 3 5-6"/></svg><strong>Camp Check-in</strong><span>Find participants and record physical arrival.</span></Link>
      {user.permissions.scores && <Link style={shortcut('scoring')} to={scoped('scoring')}><svg className="command-shortcut-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M8 4h8v7a4 4 0 0 1-8 0V4zm0 2H4v3a4 4 0 0 0 4 4m8-7h4v3a4 4 0 0 1-4 4m-4 2v5m-4 0h8"/></svg><strong>House scoring</strong><span>Combined leaderboard and scoring history.</span></Link>}
      <Link style={shortcut('participants')} to={scoped('participants')}><svg className="command-shortcut-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M16 21v-3a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v3m6-11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zm8 4a4 4 0 0 1 4 4v3"/></svg><strong>Participants</strong><span>Find registrations and participant details.</span></Link>
      <Link style={shortcut('houses')} to={scoped('houses')}><svg className="command-shortcut-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 10l9-7 9 7v10h-7v-7h-4v7H3z"/></svg><strong>House allocation</strong><span>See house assignments.</span></Link>
      {user.permissions.ids && <Link style={shortcut('participant-ids')} to={scoped('participant-ids')}><svg className="command-shortcut-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 5h18v14H3zM7 10h4m-4 4h4m4-4h3m-3 4h3"/></svg><strong>Participant IDs</strong><span>Check ID status and view cards.</span></Link>}
      {user.permissions.manage_ids && <Link style={shortcut('id-printing')} to={scoped('id-printing')}><svg className="command-shortcut-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M6 8V3h12v5M6 16H3V8h18v8h-3M6 13h12v8H6z"/></svg><strong>ID Card Printing</strong><span>Download cards and review print history.</span></Link>}
    </div></section>
      {Object.values(campsiteModules).some(module=>!module.implemented&&(!module.permission||user.permissions[module.permission]))&&<details className="ops-panel ops-upcoming"><summary>Planned camp tools</summary><p>These tools are planned and are not yet available.</p><div className="campsite-module-grid">
        {Object.entries(campsiteModules).filter(([, module]) => !module.implemented&&(!module.permission || user.permissions[module.permission])).map(([key,module]) => <Link to={`/dic/operations/${key}`} key={key}><strong>{module.title}</strong><span>{module.summary}</span><small>Planned</small></Link>)}
      </div></details>}
  </div>
}
