import { useEffect, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { getOperationsData, postOperationsData } from '../services/operationsApi'
import { ParticipantIDCard } from './ParticipantPortal'
import { createLatestResource } from '../services/requestScope'
import { eligibilityLabel } from '../services/participantIdentity'
import OperationsDialog from '../components/operations/OperationsDialog'
import ParticipantIDPrinting from './ParticipantIDPrinting'

export default function StaffParticipantIDs({ user }) {
  const [params] = useSearchParams()
  const printing = user.permissions.manage_ids && (params.get('view') === 'printing' || !user.permissions.ids)
  const view = params.get('view') === 'history' && user.permissions.audit ? 'history' : 'active'
  const hint = params.get('enrollment') || ''
  const initial = /^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(hint) ? hint : ''
  return <><div className="ops-page-heading"><div><h1>Participant IDs &amp; Cards</h1></div></div>
    <nav className="ops-id-scopes" aria-label="Identity workspace">
      {user.permissions.ids && <Link className="ops-button" to="?view=active" aria-current={!printing ? 'page' : undefined}>Manage IDs</Link>}
      {user.permissions.manage_ids && <Link className="ops-button" to="?view=printing" aria-current={printing ? 'page' : undefined}>Print cards</Link>}
    </nav>
    {printing ? <ParticipantIDPrinting embedded /> : user.permissions.ids && <ParticipantIDDirectory key={`${view}:${initial}`} user={user} view={view} initial={initial} />}
  </>
}

function ParticipantIDDirectory({ user, view, initial }) {
  const history = view === 'history'
  const [query, setQuery] = useState(initial)
  const [active, setActive] = useState(initial)
  const [page, setPage] = useState(1)
  const [listing, setListing] = useState({ data: null, loading: true, error: '' })
  const { data } = listing
  const [revision, setRevision] = useState(0)
  const [resource] = useState(() => createLatestResource(
    ({ query, page, view }, signal) => getOperationsData(`/enrollments/?q=${encodeURIComponent(query)}&page=${page}&view=${encodeURIComponent(view)}`, { signal }), setListing))
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const pending = useRef(false)
  const [card, setCard] = useState(null)
  const [reason, setReason] = useState('')
  const [selected, setSelected] = useState(null)
  const [message, setMessage] = useState('')
  const [source, setSource] = useState({})
  const [restrictions, setRestrictions] = useState({})
  const load = () => resource.run({ query: active, page, view })
  useEffect(() => {
    resource.run({ query: active, page, view })
    return () => resource.cancel()
  }, [resource, active, page, revision, view])
  const perform = async (action, update = true) => {
    if (pending.current) return false
    pending.current = true
    setLoading(true); setError(''); setMessage('')
    try {
      await action()
      if (update) {
        setSelected(null)
        setReason('')
        setMessage('Records updated.')
        await load()
      }
      return true
    } catch (e) { setError(e.message); return false } finally { pending.current = false; setLoading(false) }
  }
  const manage = (enrollment, action) => perform(() => postOperationsData(`/enrollments/${enrollment.id}/id/`, { action, reason, ...(action === 'review_source' ? { source_item_id: Number(source[enrollment.id]), restriction_reason: restrictions[enrollment.id] ?? enrollment.restriction_reason ?? '' } : {}) }))
  if (card) return <ParticipantIDCard staff card={card} onClose={() => setCard(null)} />
  return <>
    
    <nav className="ops-id-scopes" aria-label="Participant ID record scope"><Link className="ops-button" to="?view=active" aria-current={!history ? 'page' : undefined}>Active ID management</Link>{user.permissions.audit && <Link className="ops-button" to="?view=history" aria-current={history ? 'page' : undefined}>Administrative ID history</Link>}</nav>
    <p>{history ? 'Historical IDs include deleted and archived registrations. Issued records are retained; this view is read only.' : 'Only active registration sources appear in ordinary ID management.'}</p>
    <details className="ops-help"><summary>About participant IDs</summary><p>ID cards do not confirm arrival or authorise camp entry or departure. Issuing, replacing and revoking cards requires the existing staff permission.</p></details>
    {message && <p role="status" className="ops-success">{message}</p>}
    {((!selected && error) || listing.error) && <p className="participant-error" role="alert">{error || listing.error}</p>}
    <div className="staff-id-controls"><form className="ops-filterbar" onSubmit={(e) => { e.preventDefault(); if (loading) return; setPage(1); setActive(query); setError(''); setRevision((value) => value + 1) }}><label className="ops-filter">Participant number, booking reference or name<input disabled={loading} value={query} onChange={(e) => setQuery(e.target.value)} /></label><button className="ops-button ops-button-primary" disabled={loading}>Search</button></form>

    </div>
    {listing.loading && <button className="ops-button ops-button-secondary" onClick={() => resource.cancel(true)}>Cancel search</button>}
    {listing.error && <button className="ops-button ops-button-secondary" onClick={() => setRevision((value) => value + 1)}>Retry search</button>}
    {!data ? <p role="status">{listing.loading ? 'Loading participant identification...' : listing.cancelled ? 'Search cancelled.' : 'No search results loaded.'}</p> : <>
      <section className="ops-panel ops-id-directory" aria-label="Participant ID directory">
      {data.results.map(enrollment => <article className="ops-id-row" key={enrollment.id}>
        <div className="ops-id-person"><strong>{enrollment.name}</strong><small>{enrollment.participant_number} · {eligibilityLabel(enrollment.eligibility.code)}</small></div>
        <span className={enrollment.issue?.status === 'current' ? 'ops-id-badge is-current' : 'ops-id-badge'}>{enrollment.issue?.status === 'current' ? 'Issued' : enrollment.issue?.status || 'Not issued'}</span>
        <div className="ops-id-actions">
          <button className="ops-button ops-button-primary" disabled={history || loading || !enrollment.eligibility.eligible || enrollment.issue?.status !== 'current'} onClick={() => perform(async () => setCard(await getOperationsData(`/enrollments/${enrollment.id}/id/`)), false)}>View / print</button>
          {!history && user.permissions.manage_ids && <button className={enrollment.issue ? "ops-button ops-button-secondary" : "ops-button ops-button-primary"} disabled={loading || !enrollment.eligibility.eligible} onClick={() => { setReason(''); setSelected({ enrollment, action: enrollment.issue ? 'reissue' : 'issue' }) }}>{enrollment.issue ? 'Replace ID' : 'Issue ID'}</button>}
          {!history && (user.permissions.review_id_sources || user.permissions.manage_ids) && <details className="ops-id-more"><summary>More actions</summary><div className="ops-id-menu">
            {user.permissions.review_id_sources && <button className="ops-button ops-button-secondary" disabled={loading} onClick={() => { setReason(''); setSelected({ enrollment, action: 'review_source' }) }}>Review eligibility</button>}
            {user.permissions.manage_ids && <button className="ops-button ops-button-secondary" disabled={loading || enrollment.issue?.status !== 'current'} onClick={() => { setReason(''); setSelected({ enrollment, action: 'revoke' }) }}>Revoke ID</button>}
          </div></details>}
        </div>
        {history && enrollment.issue_history?.length > 0 && <details><summary>Issued ID history</summary>{enrollment.issue_history.map(issue => <p key={issue.version}>Version {issue.version} · issued {issue.issued_at} by {issue.issued_by} · {issue.revoked_at ? 'Revoked ' + issue.revoked_at : 'No recorded revocation'}</p>)}</details>}
      </article>)}</section>
      {selected && <OperationsDialog label="Confirm ID action" busy={loading} onDismiss={() => setSelected(null)}>
        <h2>{{issue:'Issue ID',reissue:'Replace ID',revoke:'Revoke ID',review_source:'Review eligibility'}[selected.action]}</h2><p>{selected.enrollment.name}</p>
        <form onSubmit={async e => { e.preventDefault(); await manage(selected.enrollment, selected.action) }}>
        {selected.action === 'review_source' && <><label className="ops-filter">Reviewed registration source<select required value={source[selected.enrollment.id] || ''} onChange={e => setSource({...source,[selected.enrollment.id]:e.target.value})}><option value="">Choose source</option>{selected.enrollment.sources.map(item => <option key={item.id} value={item.id}>{item.reference} · {item.status} / {item.payment_status}</option>)}</select></label><label className="ops-filter">Eligibility restriction<input maxLength={240} value={restrictions[selected.enrollment.id] ?? selected.enrollment.restriction_reason ?? ''} onChange={e => setRestrictions({...restrictions,[selected.enrollment.id]:e.target.value})}/></label><p>Saving this review revokes the current ID, if any.</p></>}
        <label className="ops-filter">Reason<input required={selected.action !== 'issue'} maxLength={240} value={reason} onChange={e => setReason(e.target.value)}/></label>
        {error && <p role="alert">{error}</p>}<div className="ops-id-actions"><button type="button" className="ops-button ops-button-secondary" disabled={loading} onClick={() => setSelected(null)}>Cancel</button><button type="submit" className="ops-button ops-button-primary" disabled={loading}>{loading ? 'Saving…' : 'Confirm'}</button></div></form>
      </OperationsDialog>}

      {data.results.length === 0 && <p>No enrollments match. Search the registration candidates below to prepare an enrollment.</p>}
      {data.pages > 1 && <div className="ops-pagination"><button disabled={loading || page <= 1} onClick={() => { setError(''); setPage(page - 1) }}>Previous</button><span>Page {data.page} of {data.pages}</span><button disabled={loading || page >= data.pages} onClick={() => { setError(''); setPage(page + 1) }}>Next</button></div>}
      {!history && user.permissions.manage_ids && data.registration_candidates.length > 0 && <section className="ops-panel staff-id-controls"><h2>Registration candidates</h2><p>Up to 25 matching participants. Preparing an enrollment creates an individual number; it does not verify payment or issue an ID.</p>{data.registration_candidates.map((item) => <div className="ops-detail-row" key={item.registration_item_id}><span>{item.name} · {item.edition} · {item.category}</span><button className="ops-button ops-button-secondary" disabled={loading} onClick={() => perform(() => postOperationsData('/enrollments/', { registration_item_id: item.registration_item_id }))}>Create participant number</button></div>)}</section>}
    </>}
  </>
}
