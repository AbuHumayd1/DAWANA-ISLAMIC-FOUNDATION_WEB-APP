import { useEffect, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { getOperationsData, postOperationsData, getCheckInPrintUrl } from '../services/operationsApi'
import { checkInPath, checkInTime } from '../services/checkIn'
import CamperScanner from '../components/operations/CamperScanner'

export function CheckInResults({ rows, canCheckIn, busy, onCheckIn, canViewMovements = false, onMovement, historical = false }) {
  return <div className="checkin-list compact-checkin-list">{rows.map(row => <article className="ops-panel checkin-person" key={row.participant_id}>
    <div><Link className="ops-reference" to={`/dic/operations/participants/${row.participant_id}`}><strong>{row.name}</strong></Link>
      {historical && <p className="ops-small-note">{row.registration_lifecycle || row.registration_status}{row.check_in?.staff ? ` · By ${row.check_in.staff}` : ''}</p>}
      {!row.eligibility.eligible && !row.check_in && <p className="ops-small-note">{row.eligibility.label}</p>}</div>
    <div className="checkin-arrival">{row.check_in ? <><strong>Checked in</strong><span>{checkInTime(row.check_in.time)}</span></>
      : <><strong>Not yet arrived</strong>{canCheckIn && <button type="button" className="ops-button ops-button-primary"
        disabled={!row.eligibility.eligible || Boolean(busy)} onClick={() => onCheckIn(row)}>{busy === row.participant_id ? 'Checking in…' : 'Check In'}</button>}</>}</div>
    {canViewMovements && <button type="button" className="ops-button ops-button-secondary" disabled={Boolean(busy)} onClick={() => onMovement(row)}>Movement</button>}
  </article>)}</div>
}

export default function CampCheckIn({ user }) {
  const [params, setParams] = useSearchParams()
  const view = params.get('view') || 'active'
  const edition = view === 'history' ? params.get('edition') || '' : ''
  const search = params.get('search') || ''
  const page = Number(params.get('page') || 1)
  const [draftState, setDraft] = useState({ search, value: search })
  const draft = draftState.search === search ? draftState.value : search
  const [state, setState] = useState({ path: '', data: null, error: '' })
  const [refresh, setRefresh] = useState(0)
  const [busy, setBusy] = useState('')
  const [scanner, setScanner] = useState(null)
  const [notice, setNotice] = useState({ path: '', message: '' })
  const submitting = useRef(false)
  const currentPath = useRef('')
  let path, pathError
  try { path = checkInPath(edition, search, page, view) } catch (error) { pathError = error.message }
  useEffect(() => {
    currentPath.current = path
    return () => { currentPath.current = '' }
  }, [path])
  useEffect(() => {
    if (!path) return
    let live = true
    const controller = new AbortController()
    getOperationsData(path, { signal: controller.signal }).then(data => {
      if (live) setState({ path, data, error: '' })
    }).catch(error => { if (live) setState({ path, data: null, error: error.message }) })
    return () => { live = false; controller.abort() }
  }, [path, refresh])
  const error = pathError || (state.path === path ? state.error : '')
  const data = !error && state.path === path ? state.data : null
  const reload = () => { setState({ path: '', data: null, error: '' }); setRefresh(value => value + 1) }
  const query = (nextEdition, nextSearch, nextPage = 1) => {
    setScanner(null)
    setParams({ ...(view === 'history' ? { view } : {}), ...(view === 'history' && nextEdition ? { edition: String(nextEdition) } : {}), ...(nextSearch ? { search: nextSearch } : {}), page: String(nextPage) })
  }
  async function arrive(row) {
    if (submitting.current || !data?.edition || !row.eligibility.eligible || !user.permissions.check_in) return
    if (!window.confirm(`Record initial camp arrival for ${row.name}?`)) return
    submitting.current = true
    const submittedPath = path
    setBusy(row.participant_id); setNotice({ path: '', message: '' })
    try {
      const result = await postOperationsData(checkInPath(data.edition.id), { participant_id: row.participant_id })
      if (currentPath.current === submittedPath) {
        setNotice({ path: submittedPath, message: result.created ? `${row.name} checked in.` : `${row.name} was already checked in. The original record is unchanged.` })
        reload()
      }
    } catch (failure) {
      if (currentPath.current === submittedPath) { setNotice({ path: submittedPath, message: failure.message }); reload() }
    } finally { submitting.current = false; setBusy('') }
  }
  return <section className="executive-checkin-page">
    <div className="ops-page-heading"><div><span className="ops-eyebrow">Physical arrival at camp</span><h1>Camp Check-in</h1><p>Verify tickets and record physical arrivals. Unverified registrations needing review are listed under Registrations.</p></div>{view === 'active' && data?.edition && user.permissions.ids && (user.permissions.check_in || user.permissions.movement_view) && <button type="button" className="ops-button ops-button-primary" disabled={Boolean(busy)} onClick={() => setScanner({ edition: data.edition.id, participant: null })}><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="M8 3H5a2 2 0 0 0-2 2v3m13-5h3a2 2 0 0 1 2 2v3m0 8v3a2 2 0 0 1-2 2h-3m-8 0H5a2 2 0 0 1-2-2v-3M3 12h18"/></svg>Scan ID or ticket</button>}</div>
    <nav aria-label="Check-in record scope"><Link to="?view=active" aria-current={view === 'active' ? 'page' : undefined}>Active check-in</Link>{user.permissions.audit && <> · <Link to="?view=history" aria-current={view === 'history' ? 'page' : undefined}>Administrative check-in history</Link></>}</nav>
    {view === 'history' && <p>Historical arrivals · Read only</p>}
    <p role="status" aria-live="polite">{notice.path === path ? notice.message : ''}</p>
    {error ? <section className="ops-error" role="alert"><p>{error}</p><button className="ops-button" onClick={reload}>Retry</button><button className="ops-button" onClick={() => setParams({})}>Use current edition</button></section>
      : !data ? <p role="status" aria-busy="true">Loading check-in list…</p> : <>
        <form className="ops-panel checkin-controls" onSubmit={event => { event.preventDefault(); query(data.edition?.id, draft.trim()) }}>
          {view === 'history' && <label>Historical edition<select value={data.edition?.id || ''} onChange={event => query(event.target.value, search)}>{data.editions.map(item => <option value={item.id} key={item.id}>{item.name}</option>)}</select></label>}
          <label>Participant name or registration number<input type="search" value={draft} maxLength={200} onChange={event => setDraft({ search, value: event.target.value })} /></label>
          <button className="ops-button ops-button-primary" disabled={Boolean(busy)}>Search</button>
          <button type="button" className="ops-button ops-button-secondary" onClick={() => query(data.edition?.id, '')}>Clear</button>
          <button type="button" className="ops-button ops-button-secondary" disabled={Boolean(busy)} onClick={reload}>Refresh</button>
          {data.edition && user.permissions.export_reports && <a className="ops-button ops-button-secondary" target="_blank" rel="noopener noreferrer" href={getCheckInPrintUrl(data.edition.id, search) + (view === 'history' ? '&view=history' : '')}>Print list</a>}
        </form>
        {scanner && scanner.edition === data.edition?.id && <CamperScanner key={`${scanner.edition}:${scanner.participant?.participant_id || 'scan'}`} edition={scanner.edition} user={user} participant={scanner.participant} onClose={() => setScanner(null)} onSaved={message => { setScanner(null); setNotice({ path, message }); reload() }} />}
        {data.edition && <p className="campsite-context">{data.edition.name}</p>}
        {data.totals && <section className="ops-metric-grid" aria-label="Check-in totals">{[['registered',view==='active'?'Gate list':'Registered'],['checked_in','Checked In'],['not_yet_arrived','Not Yet Arrived'],['needs_attention','Needs Review']].map(([key,label]) => <article className="ops-metric-card" key={key}><div className="ops-metric-copy"><span>{label}</span><strong>{data.totals[key]}</strong></div></article>)}</section>}
        {!user.permissions.check_in && <p className="ops-small-note">You can view arrivals. An administrator must explicitly grant Camp Check-in permission before you can check participants in.</p>}
        <CheckInResults rows={data.results} historical={view === 'history'} canCheckIn={view === 'active' && user.permissions.check_in} busy={busy} onCheckIn={arrive} canViewMovements={user.permissions.movement_view} onMovement={row => setScanner({ edition: data.edition.id, participant: row })} />
        {!data.results.length && <section className="ops-panel"><p>{data.edition ? 'No participants match this search.' : 'No camp edition configured.'}</p></section>}
        {data.count > 0 && <div className="checkin-pagination"><button className="ops-button ops-button-secondary" disabled={page <= 1 || Boolean(busy)} onClick={() => query(data.edition.id, search, page-1)}>Previous</button><span>Page {page} of {Math.ceil(data.count / data.page_size)} · {data.count} participants</span><button className="ops-button ops-button-secondary" disabled={page * data.page_size >= data.count || Boolean(busy)} onClick={() => query(data.edition.id, search, page+1)}>Next</button></div>}
      </>}
  </section>
}
