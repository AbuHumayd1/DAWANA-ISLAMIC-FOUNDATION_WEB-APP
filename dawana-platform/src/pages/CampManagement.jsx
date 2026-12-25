import { useEffect, useId, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { getOperationsData, postOperationsData } from '../services/operationsApi'
import { assignmentPayload, draftPayload, localDateTime, managementPath } from '../services/campManagement'
import { ArrivalTable, ArrivalTotals, useArrivalSnapshot } from '../components/operations/ArrivalMonitor'
import OperationsDialog from '../components/operations/OperationsDialog'
import './CampManagement.css'

function useResource(path) {
  const [state, setState] = useState({ path: '', data: null, error: '' }), [revision, reload] = useState(0)
  const key = `${path}:${revision}`
  useEffect(() => {
    if (!path) return undefined
    const controller = new AbortController()
    getOperationsData(path, { signal: controller.signal }).then(data => {
      if (!controller.signal.aborted) setState({ path: key, data, error: '' })
    }).catch(error => { if (!controller.signal.aborted) setState({ path: key, data: null, error: error.message }) })
    return () => controller.abort()
  }, [key, path])
  return { data: state.path === key ? state.data : null, error: state.path === key ? state.error : '', reload: () => reload(value => value + 1) }
}

function useMutation(onSaved) {
  const [busy, setBusy] = useState(false), [message, setMessage] = useState(''), [error, setError] = useState('')
  const pending = useRef(false), transport = useRef(null)
  useEffect(() => {
    const controller = new AbortController(); transport.current = controller
    return () => controller.abort()
  }, [])
  async function save(path, payload, afterSaved) {
    if (pending.current) return false
    pending.current = true; setBusy(true); setMessage(''); setError('')
    try {
      const result = await postOperationsData(path, payload, { signal: transport.current?.signal })
      if (transport.current?.signal.aborted) return false
      const count = result?.assigned_count
      setMessage(Number.isInteger(count) ? `${count} camper${count === 1 ? '' : 's'} allocated.` : 'Change saved successfully.'); onSaved(); afterSaved?.(result); return true
    } catch (failure) {
      if (!transport.current?.signal.aborted) setError(failure.message || 'The change could not be saved.')
      return false
    } finally {
      pending.current = false
      if (!transport.current?.signal.aborted) setBusy(false)
    }
  }
  return { save, busy, message, error }
}

function Status({ resource }) {
  return resource.error ? <p role="alert">{resource.error} <button type="button" onClick={resource.reload}>Retry</button></p>
    : !resource.data ? <p role="status">Loading camp records…</p> : null
}

export function ManagementPager({ data, onPage }) {
  return data && data.pages > 1 ? <nav className="cm-pager" aria-label="Record pages"><button type="button" disabled={data.page <= 1} onClick={() => onPage(data.page - 1)}>Previous</button><span>Page {data.page} of {data.pages} · {data.count} records</span><button type="button" disabled={data.page >= data.pages} onClick={() => onPage(data.page + 1)}>Next</button></nav> : null
}

function ManagementShell({ title, children }) {
  const options = useResource('/camp-management/options/')
  const selectedEdition = options.data?.editions.find(row => row.is_active)
  const edition = selectedEdition ? String(selectedEdition.id) : ''
  return <section className="cm-page"><div className="ops-page-heading"><div><span className="ops-eyebrow">{selectedEdition?.name || 'Camp administration'}</span><h1>{title}</h1></div></div>
    <Status resource={options} />
    {options.data && !selectedEdition && <p role="alert">No active camp edition is configured.</p>}
    {selectedEdition && children(edition, selectedEdition)}
  </section>
}

export function ClassesOperations() {
  return <ManagementShell title="Camp Classes">{(edition, record) => <ClassWorkspace key={edition} edition={edition} autoAvailable={record.supports_auto_allocation} />}</ManagementShell>
}

export function ClassEditor({ row, busy, onSave, onCancel }) {
  const id = useId(), [name, setName] = useState(row?.name || ''), [active, setActive] = useState(row?.active ?? true)
  return <form className="ops-panel cm-form" onSubmit={event => { event.preventDefault(); onSave({ name: name.trim(), active, ...(row ? { version: row.version } : {}) }) }}>
    <h2>{row ? 'Edit class' : 'Create class'}</h2><fieldset disabled={busy}><label htmlFor={`${id}-name`}>Class name</label><input id={`${id}-name`} required maxLength={120} value={name} onChange={event => setName(event.target.value)} />
      <label className="cm-check"><input type="checkbox" checked={active} onChange={event => setActive(event.target.checked)} />Active class</label>
      {row?.active && !active && <div><p>Deactivation hides this class from camper projections. Assignments and history are retained.</p><label className="cm-check"><input type="checkbox" required />I confirm this deactivation.</label></div>}
      <div className="cm-actions"><button type="submit">{busy ? 'Saving…' : 'Save class'}</button><button type="button" onClick={onCancel}>Cancel</button></div>
    </fieldset>
  </form>
}

export function AssignmentEditor({ camper, target, busy, onSave, onCancel, embedded = false }) {
  const [reason, setReason] = useState(''), [error, setError] = useState('')
  const transfer = Boolean(camper.assignment)
  return <form className={embedded ? "cm-form cm-assignment-review" : "ops-panel cm-form"} onSubmit={event => {
    event.preventDefault(); setError('')
    try { onSave(assignmentPayload(camper, target, reason)) } catch (failure) { setError(failure.message) }
  }}><h2>{transfer ? 'Review class transfer' : 'Review class assignment'}</h2><p>{camper.name}: {camper.assignment?.class_name || 'Unassigned'} → {target.name}</p>
    <fieldset disabled={busy}><label className="cm-field">Reason<textarea required maxLength={500} value={reason} onChange={event => setReason(event.target.value)} /></label>
      <label className="cm-check"><input type="checkbox" required />I confirm the camper, edition and destination class.</label>
      <div className="cm-actions"><button type="submit">{busy ? 'Saving…' : transfer ? 'Confirm transfer' : 'Confirm assignment'}</button><button type="button" onClick={onCancel}>Cancel</button></div></fieldset>{error && <p role="alert">{error}</p>}
  </form>
}

function ClassRegisterDialog({edition,row,onClose}) {
  const path = '/classes/'+row.id+'/register/?edition='+encodeURIComponent(edition)
  const resource = useArrivalSnapshot(path)
  const [day,setDay] = useState('')
  const base = (import.meta.env?.VITE_API_BASE_URL || '/api/v1').replace(/\/$/, '') + '/dic/operations'
  const selected = day || resource.data?.start_date || ''
  const url = base+path+'&scope=all'
  return <OperationsDialog label={'Print '+row.name+' register'} onDismiss={onClose}>
    <h2>{row.name} — class registers</h2>{resource.error&&<p role="alert">{resource.error} — verify latest status at the desk.</p>}{!resource.data&&!resource.error&&<p>Loading register…</p>}
    {resource.data&&<><ArrivalTotals totals={resource.data.totals}/><ArrivalTable rows={resource.data.members}/><p>{resource.data.total} assigned campers. Both registers include every assigned camper.</p>
      <div className="cm-actions"><a className="ops-button ops-button-secondary" href={url+'&output=register'}>Download class register (PDF)</a><a className="ops-button ops-button-secondary" href={url+'&output=register&format=xlsx'}>Excel register</a></div>
      <label className="cm-field">Meal register date<input type="date" min={resource.data.start_date} max={resource.data.end_date} value={selected} onChange={e=>setDay(e.target.value)}/></label>
      <div className="cm-actions"><a className="ops-button ops-button-primary" href={url+'&output=meals&date='+encodeURIComponent(selected)}>Download attendance and meal register (PDF)</a><a className="ops-button ops-button-secondary" href={url+'&output=meals&format=xlsx&date='+encodeURIComponent(selected)}>Excel meal register</a></div>
    </>}
    <button type="button" onClick={onClose}>Close</button>
  </OperationsDialog>
}

function ClassWorkspace({ edition, autoAvailable }) {
  const [register,setRegister] = useState(null)
  const [workspaceParams,setWorkspaceParams] = useSearchParams()
  const assignmentsOpen = workspaceParams.get('view') === 'assignments'
  const openAssignments = (classId = '') => { setPeopleFilters(value => ({ ...value, academic_class: classId, page: 1 })); setWorkspaceParams({view:'assignments', ...(classId ? {class:String(classId)} : {})}); setCamper(null) }
  const [filters, setFilters] = useState({ q: '', active: 'true', page: 1 }), [peopleFilters, setPeopleFilters] = useState({ q: '', assignment_state: '', academic_class: workspaceParams.get('class') || '', page: 1 })
  const [editor, setEditor] = useState(null), [target, setTarget] = useState(null), [camper, setCamper] = useState(null), [autoOpen, setAutoOpen] = useState(false)
  const classes = useResource(managementPath('/classes/', edition, filters)), people = useResource(assignmentsOpen ? managementPath('/class-assignments/', edition, peopleFilters) : '')
  const [destinationPage, setDestinationPage] = useState(1)
  const [reconcileOpen, setReconcileOpen] = useState(false)
  const destinations = useResource(camper ? managementPath('/classes/', edition, { active: 'true', page: destinationPage }) : '')
  const closeAssignment = () => { setCamper(null); setTarget(null); setDestinationPage(1) }
  const mutation = useMutation(() => { destinations.reload(); classes.reload(); people.reload(); setAutoOpen(false); setEditor(null); closeAssignment() })
  function reload() { setEditor(null); closeAssignment(); classes.reload(); people.reload() }
  return <>
    <div className="cm-heading cm-workspace-toolbar"><button type="button" onClick={() => assignmentsOpen ? setWorkspaceParams({}) : openAssignments()}>{assignmentsOpen ? "Back to camp classes" : "Camper assignments"}</button><button type="button" onClick={() => { reload(); destinations.reload() }} disabled={mutation.busy}>Refresh</button></div>
    <div aria-live="polite">{mutation.message && <p role="status">{mutation.message}</p>}{mutation.error && !camper && !autoOpen && <p role="alert">{mutation.error} Close the editor and reload if the record changed.</p>}</div>
    {!assignmentsOpen && <section className="ops-panel cm-class-directory"><div className="cm-heading"><h2>Camp classes</h2><button type="button" disabled={mutation.busy} onClick={() => setEditor({ create: true })}>Create class</button></div>
      <form className="cm-filters" onSubmit={event => { event.preventDefault(); const values = new FormData(event.currentTarget); setFilters({ q: values.get('q'), active: values.get('active'), page: 1 }) }}>
        <label>Search classes<input name="q" type="search" maxLength={120} /></label><label>Status<select name="active" defaultValue="true"><option value="true">Active</option><option value="">All classes</option><option value="false">Inactive</option></select></label><button type="submit">Apply filters</button>
      </form><Status resource={classes} />
      {classes.data && <><div className="cm-table-wrap"><table><caption>Camp classes</caption><thead><tr><th scope="col">Class</th><th scope="col">Status</th><th scope="col">Assigned campers</th><th scope="col">Actions</th></tr></thead><tbody>{classes.data.results.map(row => <tr key={row.id}><th scope="row">{row.name}</th><td><span className={'ops-pill '+(row.active?'ops-pill-success':'ops-pill-neutral')}>{row.active ? 'Active' : 'Inactive'}</span></td><td className="cm-count">{row.assigned_count}</td><td><div className="cm-actions"><button type="button" disabled={mutation.busy} onClick={() => setEditor(row)}>Edit</button><button type="button" disabled={mutation.busy} onClick={() => openAssignments(row.id)}>View campers</button>{row.active && <button type="button" onClick={()=>setRegister(row)}>Print register</button>}</div></td></tr>)}</tbody></table></div>
        {!classes.data.results.length && <p>No classes match these filters. Create a class or change the search.</p>}<ManagementPager data={classes.data} onPage={page => setFilters(value => ({ ...value, page }))} /></>}
    </section>}
    {register && <ClassRegisterDialog key={register.id} edition={edition} row={register} onClose={()=>setRegister(null)}/>}
    {editor && <OperationsDialog label={editor.create ? "Create class" : "Edit class"} busy={mutation.busy} onDismiss={() => setEditor(null)}><ClassEditor key={editor.id ? `${editor.id}:${editor.version}` : 'create'} row={editor.create ? null : editor} busy={mutation.busy} onCancel={() => setEditor(null)} onSave={data => mutation.save(managementPath(editor.id ? `/classes/${editor.id}/` : '/classes/', edition), data)} />{mutation.error && <p role="alert">{mutation.error}</p>}</OperationsDialog>}
    {assignmentsOpen && <section className="ops-panel cm-assignment-directory"><div className="cm-heading"><h2>Camper assignments</h2>{autoAvailable && <button type="button" className="ops-button ops-button-primary" disabled={mutation.busy} onClick={() => setAutoOpen(true)}>Auto-allocate</button>}{autoAvailable && <button type="button" disabled={mutation.busy} onClick={() => setReconcileOpen(true)}>Reconcile classes</button>}</div>
      {!autoAvailable && <p>Automatic allocation is available only for the active DIC 2026 edition.</p>}
      <form className="cm-filters" onSubmit={event => { event.preventDefault(); const values = new FormData(event.currentTarget); setPeopleFilters({ q: values.get('q'), assignment_state: values.get('assignment_state'), academic_class: '', page: 1 }); setCamper(null) }}>
        <label>Search campers<input name="q" type="search" maxLength={200} /></label><label>Assignment status<select name="assignment_state"><option value="">All registered campers</option><option value="unassigned">Without an assignment</option><option value="assigned">Assigned to active class</option><option value="inactive_class">Assignment to inactive class</option></select></label><button type="submit">Search</button>
      </form>{peopleFilters.academic_class && <p>Filtered to class #{peopleFilters.academic_class}.</p>}<Status resource={people} />
      {people.data && <><ul className="cm-record-list">{people.data.results.map(row => <li key={row.id}><div><strong>{row.name}</strong><p>{row.assignment ? `${row.assignment.class_name}${row.assignment.active ? '' : ' · inactive, not shown in Camper World'}` : 'Not assigned'}</p>{row.recommended_class && <small>Recommended: {row.recommended_class}</small>}</div><button type="button" disabled={mutation.busy} onClick={() => { setTarget(null); setCamper(row) }}>{row.assignment ? 'Transfer' : 'Assign class'}</button></li>)}</ul>{!people.data.results.length && <p>No campers match this edition and these filters.</p>}<ManagementPager data={people.data} onPage={page => setPeopleFilters(value => ({ ...value, page }))} /></>}
    </section>}
    {camper && <OperationsDialog label="Camp class assignment" busy={mutation.busy} onDismiss={closeAssignment}>
      <div className="cm-form"><div className="cm-heading"><h2>{camper.assignment ? 'Transfer' : 'Assign'}: {camper.name}</h2>{!target && <button type="button" disabled={mutation.busy} onClick={closeAssignment}>Cancel</button>}</div>
        <Status resource={destinations} /><label className="cm-field">Destination camp class<select value={target?.id || ''} disabled={mutation.busy} onChange={event => setTarget(destinations.data?.results.find(row => String(row.id) === event.target.value) || null)}><option value="">Choose class</option>{destinations.data?.results.filter(row => row.active && row.id !== camper.assignment?.academic_class).map(row => <option key={row.id} value={row.id}>{row.name}</option>)}</select></label>
        {!target && <ManagementPager data={destinations.data} onPage={setDestinationPage} />}
      </div>
      {mutation.error && <p role="alert">{mutation.error} Cancel and refresh if the record has changed.</p>}
      {target && <AssignmentEditor embedded key={`${camper.id}:${target.id}`} camper={camper} target={target} busy={mutation.busy} onCancel={closeAssignment} onSave={data => mutation.save(managementPath('/class-assignments/', edition), data)} />}
    </OperationsDialog>}
    {autoOpen && <OperationsDialog label="Automatic class allocation" busy={mutation.busy} onDismiss={() => setAutoOpen(false)}><h2>Allocate unassigned campers</h2><p>Assign eligible paid campers using their age on 23 December 2026. Existing assignments will not change.</p>{mutation.error && <p role="alert">{mutation.error}</p>}<div className="cm-actions"><button type="button" disabled={mutation.busy} onClick={() => setAutoOpen(false)}>Cancel</button><button type="button" className="ops-button ops-button-primary" disabled={mutation.busy} onClick={() => mutation.save(managementPath('/class-assignments/', edition), { action: 'auto_allocate' })}>{mutation.busy ? 'Allocating…' : 'Confirm allocation'}</button></div></OperationsDialog>}
    {reconcileOpen && <ReconciliationDialog edition={edition} onClose={() => setReconcileOpen(false)} onSaved={() => { classes.reload(); people.reload() }} />}
    {assignmentsOpen && <ManagementHistory key={`classes:${edition}`} edition={edition} domain="classes" />}
  </>
}

export function ReconciliationDialog({ edition, onClose, onSaved }) {
  const [preview, setPreview] = useState(null), [selected, setSelected] = useState([])
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [message, setMessage] = useState('')
  const pending = useRef(false), transport = useRef(null)
  useEffect(() => {
    transport.current = new AbortController()
    return () => transport.current.abort()
  }, [])
  async function request(apply = false) {
    if (pending.current) return
    pending.current = true; setBusy(true); setError(''); setMessage('')
    try {
      const result = await postOperationsData(managementPath('/class-assignments/', edition),
        apply ? { action: 'reconcile_apply', plan: preview.plan, selected } : { action: 'reconcile_preview' },
        { signal: transport.current?.signal })
      if (transport.current?.signal.aborted) return
      if (apply) {
        setPreview(null); setSelected([]); setMessage(result.transferred_count + ' campers transferred.'); onSaved()
      } else { setPreview(result); setSelected([]) }
    } catch (failure) {
      if (!transport.current?.signal.aborted) {
        setError(failure.message || 'Reconciliation failed. Review a fresh preview.')
        setPreview(null); setSelected([])
      }
    } finally {
      pending.current = false
      if (!transport.current?.signal.aborted) setBusy(false)
    }
  }
  return <OperationsDialog label="Reconcile Camp Classes" busy={busy} onDismiss={onClose}>
    <h2>Reconcile Camp Classes</h2>
    <p>Review paid campers whose current class differs from their age-based recommendation. Only selected transfers will change. Leave intentional manual assignments unselected.</p>
    {error && <p role="alert">{error}</p>}{message && <p role="status">{message}</p>}
    <button type="button" disabled={busy} onClick={() => request()}>{busy ? 'Working…' : 'Preview recommended transfers'}</button>
    {preview && <><p>{preview.transfers.length} recommended transfers.</p>
      <fieldset disabled={busy}><legend>Choose campers to transfer</legend>
        {preview.transfers.map(row => <label className="cm-check" key={row.id}><input type="checkbox" checked={selected.includes(row.id)} onChange={event => setSelected(old => event.target.checked ? [...old, row.id] : old.filter(id => id !== row.id))}/><span>{row.name}: {row.current_class} → {row.target_class}</span></label>)}
      </fieldset>
      <button type="button" className="ops-button ops-button-primary" disabled={busy || !selected.length} onClick={() => request(true)}>Confirm {selected.length} selected transfers</button>
    </>}
    <button type="button" disabled={busy} onClick={onClose}>Close</button>
  </OperationsDialog>
}

export function AnnouncementPreview({ title, body, draftOnly = true }) {
  return <section className="cm-preview" aria-label="Announcement content preview"><h3>{title || 'Untitled announcement'}</h3><p>{body || 'No content yet.'}</p>{draftOnly && <small>Preview only. Saving a draft does not publish it.</small>}</section>
}

export function AnnouncementEditor({ row, busy, onSave, onCancel, canPublish = false }) {
  const [values, setValues] = useState({ title: row?.title || '', body: row?.body || '', starts_at: localDateTime(row?.starts_at), ends_at: localDateTime(row?.ends_at) }), [error, setError] = useState('')
  const update = key => event => setValues(current => ({ ...current, [key]: event.target.value }))
  return <form className="ops-panel cm-form" onSubmit={event => {
    event.preventDefault(); setError('')
    try { onSave(draftPayload(values, row), canPublish && event.nativeEvent.submitter?.value === 'review') } catch (failure) { setError(failure.message) }
  }}><h2>{row ? 'Edit announcement draft' : 'New announcement'}</h2><fieldset disabled={busy}>
    <label className="cm-field">Title<input required maxLength={160} value={values.title} onChange={update('title')} /></label>
    <label className="cm-field">Content<textarea required rows={4} maxLength={5000} value={values.body} onChange={update('body')} /></label>
    <details className="cm-announcement-options" ><summary>{values.starts_at || values.ends_at ? 'Scheduled visibility' : 'Schedule (optional)'}</summary>
      <div className="cm-filters"><label>Visible from<input type="datetime-local" step="1" value={values.starts_at} onChange={update('starts_at')} /></label><label>Visible until<input type="datetime-local" step="1" value={values.ends_at} onChange={update('ends_at')} /></label></div>
      <small>Device local time. Blank means no limit.</small></details>
    <details className="cm-announcement-options"><summary>Preview</summary><AnnouncementPreview title={values.title} body={values.body} /></details>
    <div className="cm-actions">{canPublish && <button className="ops-button ops-button-primary" type="submit" value="review">{busy ? 'Saving…' : 'Review & publish'}</button>}<button type="submit" value="draft" className={canPublish ? 'cm-announcement-secondary' : 'ops-button ops-button-primary'}>{busy ? 'Saving…' : 'Save draft'}</button><button type="button" onClick={onCancel}>Cancel</button></div></fieldset>{error && <p role="alert">{error}</p>}
  </form>
}

export function PublicationEditor({ row, busy, onSave, onCancel }) {
  const [reason, setReason] = useState('')
  const action = row.status === 'draft' ? 'publish' : 'withdraw'
  return <form className="ops-panel cm-form" onSubmit={event => { event.preventDefault(); onSave({ action, version: row.version, reason: reason.trim() }) }}>
    <h2>{action === 'publish' ? 'Review publication' : 'Review withdrawal'}</h2><AnnouncementPreview title={row.title} body={row.body} draftOnly={false} />
    {(row.starts_at || row.ends_at) && <small>From {row.starts_at ? new Date(row.starts_at).toLocaleString() : 'now'} · Until {row.ends_at ? new Date(row.ends_at).toLocaleString() : 'withdrawn'}</small>}
    <p>{action === 'publish' ? 'Audience: this camp’s campers and guardians.' : 'Return to draft; keep history.'}</p>
    <fieldset disabled={busy}><label className="cm-field">Reason<textarea required maxLength={500} value={reason} onChange={event => setReason(event.target.value)} /></label><label className="cm-check"><input type="checkbox" required />I confirm this {action === 'publish' ? 'publication' : 'withdrawal'} and the selected edition.</label><div className="cm-actions"><button className="ops-button ops-button-primary" type="submit">{busy ? 'Saving…' : action === 'publish' ? 'Confirm publication' : 'Confirm withdrawal'}</button><button type="button" onClick={onCancel}>Cancel</button></div></fieldset>
  </form>
}

export function AnnouncementsOperations({ user }) {
  return <ManagementShell title="Announcements">{edition => <AnnouncementWorkspace key={edition} edition={edition} user={user} />}</ManagementShell>
}

function AnnouncementWorkspace({ edition, user }) {
  const [filters, setFilters] = useState({ q: '', status: '', page: 1 }), [editor, setEditor] = useState(null), [publication, setPublication] = useState(null)
  const resource = useResource(managementPath('/announcements/', edition, filters))
  const mutation = useMutation(() => { resource.reload(); setEditor(null); setPublication(null) })
  const canEdit = user.permissions.edit_announcements, canPublish = user.permissions.publish_announcements
  const dismiss = () => { setEditor(null); setPublication(null) }
  const saveDraft = (data, review) => mutation.save(managementPath(editor.id ? `/announcements/${editor.id}/` : '/announcements/', edition), data, saved => {
    // Use the newly persisted version returned by the existing draft endpoint.
    // Never publish automatically; the next modal requires explicit confirmation.
    if (review && canPublish && saved?.id && saved?.version && saved.status === 'draft') setPublication(saved)
  })
  const feedback = <div aria-live="polite">{mutation.message && <p role="status">{mutation.message}</p>}{mutation.error && <p role="alert">{mutation.error} Close and refresh if the record has changed.</p>}</div>
  return <div className="cm-announcements">
    <section className="ops-panel cm-announcement-list">
      <div className="cm-heading"><div><h2>Camp announcements</h2><small>Campers &amp; guardians</small></div><div className="cm-actions">{canEdit && <button className="ops-button ops-button-primary" type="button" disabled={mutation.busy} onClick={() => setEditor({ create: true })}>＋ New announcement</button>}<button type="button" disabled={mutation.busy} onClick={resource.reload}>Refresh</button></div></div>
      {!editor && !publication && feedback}
      <div className="cm-announcement-toolbar">
        <div className="cm-status-tabs" aria-label="Publication status">{[['', 'All'], ['draft','Drafts'], ['published','Published']].map(([status,label]) => <button key={label} type="button" aria-pressed={filters.status === status} onClick={() => setFilters(value => ({ ...value, status, page: 1 }))}>{label}</button>)}</div>
        <form className="cm-announcement-search" onSubmit={event => { event.preventDefault(); const values = new FormData(event.currentTarget); setFilters(value => ({ ...value, q: values.get('q'), page: 1 })) }}><input aria-label="Search announcements" placeholder="Search announcements" name="q" type="search" maxLength={160} defaultValue={filters.q}/><button type="submit">Search</button></form>
      </div>
      <Status resource={resource} />
      {resource.data && <><ul className="cm-record-list cm-announcement-records">{resource.data.results.map(row => <li key={row.id}>
        <div><div className="cm-announcement-record-title"><h3>{row.title}</h3><span className="cm-announcement-state" data-state={row.visibility}>{row.visibility === 'visible' ? 'Published' : row.visibility}</span></div>
        <details className="cm-announcement-options"><summary>Read announcement</summary><p className="cm-announcement-body">{row.body}</p>{(row.starts_at || row.ends_at) && <small>{row.starts_at ? new Date(row.starts_at).toLocaleString() : 'No start limit'} · {row.ends_at ? new Date(row.ends_at).toLocaleString() : 'No end limit'}</small>}</details></div>
        <div className="cm-actions">{row.status === 'draft' && canEdit && <button type="button" disabled={mutation.busy} onClick={() => setEditor(row)}>Edit</button>}{canPublish && <button className={row.status === 'draft' ? 'ops-button ops-button-primary' : undefined} type="button" disabled={mutation.busy} onClick={() => setPublication(row)}>{row.status === 'draft' ? 'Publish' : 'Withdraw'}</button>}</div></li>)}</ul>{!resource.data.results.length && <p>No announcements yet.</p>}<ManagementPager data={resource.data} onPage={page => setFilters(value => ({ ...value, page }))} /></>}
    </section>
    {(editor || publication) && <OperationsDialog key={publication ? 'review' : 'write'} label={publication ? 'Review announcement' : 'Write announcement'} busy={mutation.busy} onDismiss={dismiss}><div className="cm-announcement-modal">
      {feedback}
      {editor && <AnnouncementEditor key={editor.id ? `${editor.id}:${editor.version}` : 'create'} row={editor.create ? null : editor} busy={mutation.busy} canPublish={canPublish} onCancel={dismiss} onSave={saveDraft} />}
      {publication && <PublicationEditor key={`${publication.id}:${publication.version}`} row={publication} busy={mutation.busy} onCancel={dismiss} onSave={data => mutation.save(managementPath(`/announcements/${publication.id}/publication/`, edition), data)} />}
    </div></OperationsDialog>}
    <ManagementHistory key={`announcements:${edition}`} domain="announcements" edition={edition} />
  </div>
}

function ManagementHistory({ domain, edition }) {
  const [open, setOpen] = useState(false)
  return <section className="ops-panel"><h2>{domain === 'classes' ? 'Class and assignment history' : 'Announcement history'}</h2><button type="button" aria-expanded={open} onClick={() => setOpen(value => !value)}>{open ? 'Hide history' : 'View history'}</button>{open && <HistoryRows domain={domain} edition={edition} />}</section>
}

function HistoryRows({ domain, edition }) {
  const [page, setPage] = useState(1)
  const resource = useResource(managementPath(`/camp-management/${domain}/history/`, edition, { page }))
  return <><p>History records changes, not restorable content versions. Earlier audit entries may not contain before/after snapshots. Staff identity is shown only with audit permission.</p><button type="button" onClick={resource.reload}>Refresh history</button><Status resource={resource} />
    {resource.data && <><ul className="cm-history">{resource.data.results.map(row => <li key={row.id}><strong>{row.action}</strong><p>{row.target_type} #{row.target_id} · {new Date(row.time).toLocaleString()}{row.actor ? ` · ${row.actor}` : ''}</p>{row.reason && <p>Reason: {row.reason}</p>}<details><summary>Before and after</summary><pre>{JSON.stringify({ before: row.before, after: row.after }, null, 2)}</pre></details></li>)}</ul>{!resource.data.results.length && <p>No recorded changes for this edition.</p>}<ManagementPager data={resource.data} onPage={setPage} /></>}
  </>
}
