import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { getOperationsData, postOperationsData, getCheckInPrintUrl, pageCacheGeneration, peekCheckInBootstrap, takeCheckInBootstrap } from '../services/operationsApi'
import { applyConfirmedCheckIn, checkInPath, checkInTime } from '../services/checkIn'
import { createCheckInPageReader, sameCheckInScope } from '../services/checkInPages'
import CamperScanner from '../components/operations/CamperScanner'

export function CheckInResults({ rows, canCheckIn, busy, onCheckIn, canViewMovements = false, onMovement, historical = false, actionError = null }) {
  return <div className="checkin-list compact-checkin-list">{rows.map(row => <article className="ops-panel checkin-person" key={row.participant_id} aria-busy={busy === row.participant_id || undefined}>
    <div><Link className="ops-reference" to={`/dic/operations/participants/${row.participant_id}`}><strong>{row.name}</strong></Link>
      {historical && <p className="ops-small-note">{row.registration_lifecycle || row.registration_status}{row.check_in?.staff ? ` · By ${row.check_in.staff}` : ''}</p>}
      {!row.eligibility.eligible && !row.check_in && <p className="ops-small-note">{row.eligibility.label}</p>}
      {!row.check_in && actionError?.participantId === row.participant_id && <p role="alert" className="ops-form-error">{actionError.message}</p>}</div>
    <div className="checkin-arrival">{row.check_in ? <><strong>Checked in</strong><span>{checkInTime(row.check_in.time)}</span></>
      : <><strong>{busy === row.participant_id ? 'Recording arrival…' : 'Not yet arrived'}</strong>{canCheckIn && <button type="button" className="ops-button ops-button-primary"
        disabled={!row.eligibility.eligible || Boolean(busy)} onClick={() => onCheckIn(row)}>{busy === row.participant_id ? 'Checking in…' : 'Check In'}</button>}</>}</div>
    {canViewMovements && <button type="button" className="ops-button ops-button-secondary" disabled={Boolean(busy)} onClick={() => onMovement(row)}>Movement</button>}
  </article>)}</div>
}

export function CheckInPlaceholder() {
  return <div className="checkin-placeholder" role="status" aria-label="Preparing check-in" aria-busy="true">
    <div className="ops-panel checkin-controls" aria-hidden="true"><span className="ops-skeleton checkin-placeholder-search" /><span className="ops-skeleton checkin-placeholder-button" /></div>
    <div className="ops-metric-grid" aria-hidden="true">{Array.from({ length: 4 }, (_, i) => <div className="ops-skeleton checkin-placeholder-metric" key={i} />)}</div>
    <div className="ops-skeleton-list" aria-hidden="true">{Array.from({ length: 7 }, (_, i) => <div className="ops-skeleton checkin-placeholder-row" key={i} />)}</div>
  </div>
}

export default function CampCheckIn({ user }) {
  const [params, setParams] = useSearchParams()
  const view = params.get('view') || 'active'
  const edition = view === 'history' ? params.get('edition') || '' : ''
  const search = params.get('search') || ''
  const page = Number(params.get('page') || 1)
  const [draftState, setDraft] = useState({ search, value: search })
  const draft = draftState.search === search ? draftState.value : search
  let path, pathError
  try { path = checkInPath(edition, search, page, view) } catch (error) { pathError = error.message }
  const [state, setState] = useState(() => {
    const data = path && peekCheckInBootstrap(path)
    return { path: data ? path : '', data: data || null, error: '' }
  })
  const [refresh, setRefresh] = useState(0)
  const [reader] = useState(() => createCheckInPageReader((path, options) => Promise.resolve(takeCheckInBootstrap(path) || getOperationsData(path, options)), pageCacheGeneration))
  const [busy, setBusy] = useState('')
  const [scanner, setScanner] = useState(null)
  const [notice, setNotice] = useState({ path: '', message: '' })
  const [actionError, setActionError] = useState(null)
  const submitting = useRef(false)
  const currentPath = useRef('')
  const readVersion = useRef(0)
  useEffect(() => {
    currentPath.current = path
    return () => { currentPath.current = '' }
  }, [path])
  useEffect(() => () => reader.clear(), [reader])
  useEffect(() => {
    if (!path) { reader.cancel(); return }
    let live = true
    const version = readVersion.current
    const denied = failure => {
      if (currentPath.current && [401, 403].includes(failure.status)) {
        reader.clear()
        readVersion.current += 1
        setState({ path: currentPath.current, data: null, error: failure.message })
      }
    }
    reader.read(path).then(data => {
      if (!live || version !== readVersion.current) return
      setState({ path, data, error: '' })
      // Warm only the next page, while keeping previous snapshots in RAM.
      // No prefetch for historical records or inactive browser tabs.
      if (view === 'active' && !document.hidden && !submitting.current && page * data.page_size < data.count) {
        const nextPath = checkInPath(edition, search, page + 1, view)
        if (!reader.peek(nextPath)) reader.read(nextPath).catch(denied)
      }
    }).catch(failure => {
      if ([401, 403].includes(failure.status)) { denied(failure); return }
      if (!live || version !== readVersion.current) return
      if (failure.name === 'AbortError') return
      setState(previous => ({ path, data: previous.path === path ? previous.data : null, error: failure.message }))
    })
    return () => { live = false }
  }, [path, refresh, reader, page, edition, search, view])
  const cached = !pathError && state.path !== path ? reader.peek(path) : null
  const transitioning = !pathError && !cached && state.path !== path && state.data && sameCheckInScope(state.path, path)
  const data = !pathError ? (state.path === path ? state.data : cached || (transitioning ? state.data : null)) : null
  const displayedPage = transitioning ? Number(new URLSearchParams(state.path.split('?')[1]).get('page')) : page
  const error = pathError || (state.path === path && !data ? state.error : '')
  const refreshError = data && state.path === path && state.error
  // Keep the mounted list, search, page and scroll position while reconciling.
  // Invalidate synchronous callbacks immediately; an older GET must never
  // overwrite a newer POST acknowledgement before the next effect runs.
  const reload = useCallback(() => { reader.clear(); readVersion.current += 1; setRefresh(value => value + 1) }, [reader, setRefresh])
  useEffect(() => {
    const resume = () => { if (!document.hidden && !submitting.current) reload() }
    window.addEventListener('focus', resume)
    return () => window.removeEventListener('focus', resume)
  }, [reload])
  const query = (nextEdition, nextSearch, nextPage = 1) => {
    setScanner(null)
    setParams({ ...(view === 'history' ? { view } : {}), ...(view === 'history' && nextEdition ? { edition: String(nextEdition) } : {}), ...(nextSearch ? { search: nextSearch } : {}), page: String(nextPage) })
  }
  async function arrive(row) {
    if (transitioning || submitting.current || !data?.edition || row.check_in || !row.eligibility.eligible || !user.permissions.check_in || view !== 'active') return
    // The explicit Check In button records the physically present camper.
    // The backend still checks permissions, CSRF, eligibility and duplicates.
    submitting.current = true
    readVersion.current += 1
    reader.clear()
    const submittedPath = path
    const submittedEdition = data.edition.id
    setBusy(row.participant_id); setNotice({ path: '', message: '' }); setActionError(null)
    try {
      const result = await postOperationsData(checkInPath(submittedEdition), { participant_id: row.participant_id })
      // Only the server's original arrival time/staff is accepted, including
      // the idempotent already-checked-in response from another official.
      if (typeof result?.created !== 'boolean' || !result.check_in?.time || !Number.isFinite(Date.parse(result.check_in.time)) || typeof result.check_in.staff !== 'string') {
        throw new Error('The server did not confirm the arrival. Refresh before retrying.')
      }
      if (currentPath.current === submittedPath) {
        setState(previous => previous.path === submittedPath && previous.data?.edition?.id === submittedEdition
          ? { ...previous, data: applyConfirmedCheckIn(previous.data, row.participant_id, result.check_in), error: '' }
          : previous)
        setNotice({ path: submittedPath, message: result.created ? `${row.name} checked in.` : `${row.name} was already checked in. The original record is unchanged.`, row: true })
      }
      // Reconcile other officials' changes without blocking the next arrival.
      if (currentPath.current) reload()
    } catch (failure) {
      if (currentPath.current) {
        if ([401, 403].includes(failure.status)) {
          readVersion.current += 1
          reader.clear()
          setState({ path: currentPath.current, data: null, error: failure.message })
        } else {
          if (currentPath.current === submittedPath) setActionError({ path: submittedPath, participantId: row.participant_id, message: failure.message })
          // A timed-out POST might have committed. Re-read instead of claiming
          // it failed or losing the list; retries remain server-idempotent.
          reload()
        }
      }
    } finally { submitting.current = false; setBusy('') }
  }
  return <section className="executive-checkin-page">
    <div className="ops-page-heading"><div><span className="ops-eyebrow">Physical arrival at camp</span><h1>Camp Check-in</h1><p>Verify tickets and record physical arrivals. Unverified registrations needing review are listed under Registrations.</p></div>{view === 'active' && data?.edition && user.permissions.ids && (user.permissions.check_in || user.permissions.movement_view) && <button type="button" className="ops-button ops-button-primary" disabled={Boolean(transitioning) || Boolean(busy)} onClick={() => setScanner({ edition: data.edition.id, participant: null })}><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="M8 3H5a2 2 0 0 0-2 2v3m13-5h3a2 2 0 0 1 2 2v3m0 8v3a2 2 0 0 1-2 2h-3m-8 0H5a2 2 0 0 1-2-2v-3M3 12h18"/></svg>Scan ID or ticket</button>}</div>
    <nav aria-label="Check-in record scope"><Link to="?view=active" aria-current={view === 'active' ? 'page' : undefined}>Active check-in</Link>{user.permissions.audit && <> · <Link to="?view=history" aria-current={view === 'history' ? 'page' : undefined}>Administrative check-in history</Link></>}</nav>
    {view === 'history' && <p>Historical arrivals · Read only</p>}
    <p className={notice.row || !notice.message ? 'sr-only' : undefined} role="status" aria-live="polite">{notice.path === path ? notice.message : ''}</p>
    {error ? <section className="ops-error" role="alert"><p>{error}</p><button className="ops-button" onClick={reload}>Retry</button><button className="ops-button" onClick={() => setParams({})}>Use current edition</button></section>
      : !data ? <CheckInPlaceholder /> : <>
        <form className="ops-panel checkin-controls" onSubmit={event => { event.preventDefault(); query(data.edition?.id, draft.trim()) }}>
          {view === 'history' && <label>Historical edition<select value={data.edition?.id || ''} onChange={event => query(event.target.value, search)}>{data.editions.map(item => <option value={item.id} key={item.id}>{item.name}</option>)}</select></label>}
          <label>Participant name or registration number<input type="search" value={draft} maxLength={200} onChange={event => setDraft({ search, value: event.target.value })} /></label>
          <button className="ops-button ops-button-primary" disabled={Boolean(busy)}>Search</button>
          <button type="button" className="ops-button ops-button-secondary" onClick={() => query(data.edition?.id, '')}>Clear</button>
          <button type="button" className="ops-button ops-button-secondary" disabled={Boolean(busy)} onClick={reload}>Refresh</button>
          {data.edition && user.permissions.export_reports && <a className="ops-button ops-button-secondary" target="_blank" rel="noopener noreferrer" href={getCheckInPrintUrl(data.edition.id, search) + (view === 'history' ? '&view=history' : '')}>Print list</a>}
        </form>
        {scanner && scanner.edition === data.edition?.id && <CamperScanner key={`${scanner.edition}:${scanner.participant?.participant_id || 'scan'}`} edition={scanner.edition} user={user} participant={scanner.participant} onClose={() => setScanner(null)} onSaved={message => { setScanner(null); setNotice({ path, message }); reload() }} />}
        {refreshError && <p className="ops-form-error" role="alert">Could not refresh the list. {refreshError} <button type="button" onClick={reload}>Retry</button></p>}
        {data.edition && <p className="campsite-context">{data.edition.name}</p>}
        {data.totals && <section className="ops-metric-grid" aria-label="Check-in totals">{[['registered',view==='active'?'Gate list':'Registered'],['checked_in','Checked In'],['not_yet_arrived','Not Yet Arrived'],['needs_attention','Needs Review']].map(([key,label]) => <article className="ops-metric-card" key={key}><div className="ops-metric-copy"><span>{label}</span><strong>{data.totals[key]}</strong></div></article>)}</section>}
        {!user.permissions.check_in && <p className="ops-small-note">You can view arrivals. An administrator must explicitly grant Camp Check-in permission before you can check participants in.</p>}
        <CheckInResults rows={data.results} historical={view === 'history'} canCheckIn={view === 'active' && user.permissions.check_in} busy={transitioning ? 'page-navigation' : busy} actionError={actionError?.path === path ? actionError : null} onCheckIn={arrive} canViewMovements={user.permissions.movement_view} onMovement={row => setScanner({ edition: data.edition.id, participant: row })} />
        {!data.results.length && <section className="ops-panel"><p>{data.edition ? 'No participants match this search.' : 'No camp edition configured.'}</p></section>}
        {data.count > 0 && <div className="checkin-pagination"><button className="ops-button ops-button-secondary" disabled={Boolean(transitioning) || displayedPage <= 1 || Boolean(busy)} onClick={() => query(data.edition.id, search, displayedPage-1)}>Previous</button><span aria-live="polite">Page {displayedPage} of {Math.ceil(data.count / data.page_size)} · {data.count} participants{transitioning && <small className="ops-small-note"> · Opening page {page}…</small>}</span><button className="ops-button ops-button-secondary" disabled={Boolean(transitioning) || displayedPage * data.page_size >= data.count || Boolean(busy)} onClick={() => query(data.edition.id, search, displayedPage+1)}>Next</button></div>}
      </>}
  </section>
}
