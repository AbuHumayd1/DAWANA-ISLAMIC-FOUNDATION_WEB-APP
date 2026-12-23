import {useEffect,useState} from 'react'
import {useSearchParams} from 'react-router-dom'
import {getOperationsData,postOperationsData} from '../services/operationsApi'
import {searchCampers} from '../services/headcount'

export default function CampHeadcount({user}) {
  const [params] = useSearchParams()
  const edition = params.get('edition')
  const path = '/headcount/' + (edition ? '?'+new URLSearchParams({edition}) : '')
  const [snapshot,setSnapshot] = useState(null), [name,setName] = useState(''), [formError,setFormError] = useState(''), [busy,setBusy] = useState(false), [refresh,setRefresh] = useState(0)
  const [editing,setEditing] = useState(null), [query,setQuery] = useState('')
  const data = snapshot?.path === path && snapshot.data
  const readError = snapshot?.path === path && snapshot.error
  useEffect(() => {
    const controller = new AbortController()
    let current, inFlight = false, lastFull = 0
    async function read(full = false) {
      if (document.hidden || inFlight || controller.signal.aborted) return
      inFlight = true
      const options = {signal: controller.signal, cache: 'no-store'}
      try {
        if (!full && current && Date.now() - lastFull < 60000) {
          const counts = await getOperationsData(path + (path.includes('?') ? '&' : '?') + 'summary=1', options)
          if (counts.additional === current.additional && counts.registered === current.registered && counts.edition.id === current.edition.id) {
            current = {...current, ...counts}
          } else {
            full = true
          }
        } else {
          full = true
        }
        if (full) {
          current = await getOperationsData(path, options)
          lastFull = Date.now()
        }
        if (!controller.signal.aborted) setSnapshot({path, data: current, error: ''})
      } catch (error) {
        if (!controller.signal.aborted) {
          setSnapshot(previous => ({path, data: previous?.path === path ? previous.data : null, error: error.message}))
        }
      } finally {
        inFlight = false
      }
    }
    const visible = () => { void read(true) }
    visible()
    const timer = window.setInterval(() => { void read() }, 8000)
    window.addEventListener('focus', visible)
    document.addEventListener('visibilitychange', visible)
    return () => {
      controller.abort()
      window.clearInterval(timer)
      window.removeEventListener('focus', visible)
      document.removeEventListener('visibilitychange', visible)
    }
  }, [path, refresh])
  async function save(action,id) {
    if(busy)return
    setBusy(true);setFormError('')
    try {
      await postOperationsData('/headcount/?edition='+data.edition.id,{action,id,name})
      setName('');setEditing(null);setRefresh(x=>x+1)
    }catch(e){setFormError(e.message)}finally{setBusy(false)}
  }
  const campers = data ? searchCampers(data.campers, query) : []
  return <div><header className="ops-page-heading"><div><span className="ops-eyebrow">Camp Management</span><h1>Camp Headcount</h1><p>Record visiting scholars, officials and other people who did not register online.</p></div></header>
    {formError&&<p role="alert" className="ops-form-error">{formError}</p>}
    {readError&&<p role="alert" className="ops-form-error">Could not refresh headcount. {data?'Showing the last available figures.':''} <button type="button" onClick={()=>setRefresh(x=>x+1)}>Retry</button></p>}
    {!data?<p role="status">Loading headcount…</p>:<>
      <p>{data.edition.name} · Recorded arrivals, not current occupancy</p>
      <div className="ops-summary-strip"><div><span>Total recorded arrivals</span><strong>{data.total}</strong></div><div><span>Registered check-ins</span><strong>{data.registered}</strong></div><div><span>Additional attendees</span><strong>{data.additional}</strong></div></div>
      <section className="ops-panel"><form className="ops-headcount-form" onSubmit={e=>{e.preventDefault();save(editing?'correct':'add',editing)}}><label className="ops-form-field">Full name<input required maxLength={200} value={name} onChange={e=>setName(e.target.value)} placeholder="Enter full name"/></label><button className="ops-button ops-button-primary" disabled={busy||!name.trim()}>{editing?'Save corrected name':'Add to headcount'}</button>{editing&&<button type="button" onClick={()=>{setName('');setEditing(null)}}>Cancel</button>}</form></section>
      <section className="ops-panel ops-detail-panel"><h2>Registered campers checked in</h2>
        <label className="ops-form-field">Search by name, camper number, class or house<input type="search" value={query} onChange={e=>setQuery(e.target.value)} /></label>
        {!campers.length?<p>{data.campers?.length?'No checked-in camper matches this search.':'No registered camper has checked in yet.'}</p>:<div className="ops-table-wrap"><table className="ops-table"><thead><tr><th>Name</th><th>Class</th><th>House</th><th>Status</th><th>Time</th></tr></thead><tbody>{campers.map(row=><tr key={row.participant_id}><td>{row.name}{row.participant_number&&<small className="ops-small-note" style={{display:'block'}}>{row.participant_number}</small>}</td><td>{row.academic_class||'Not assigned'}</td><td>{row.house||'Unallocated'}</td><td>Checked in</td><td>{new Date(row.checked_in_at).toLocaleString('en-NG',{timeZone:'Africa/Lagos'})}</td></tr>)}</tbody></table></div>}
      </section>
      <section className="ops-panel ops-detail-panel"><h2>Additional attendees</h2>{!data.attendees.length?<p>No additional attendees recorded.</p>:<div className="ops-table-wrap"><table className="ops-table"><thead><tr><th>Name</th><th>Recorded</th>{user.permissions.audit&&<th>Actions</th>}</tr></thead><tbody>{data.attendees.map(row=><tr key={row.id}><td>{row.name}</td><td>{new Date(row.recorded_at).toLocaleString('en-NG',{timeZone:'Africa/Lagos'})}</td>{user.permissions.audit&&<td><button type="button" disabled={busy} onClick={()=>{setEditing(row.id);setName(row.name)}}>Correct</button><button type="button" disabled={busy} onClick={()=>{if(window.confirm('Remove this duplicate or incorrect arrival from the count? Audit history will be retained.'))save('void',row.id)}}>Remove</button></td>}</tr>)}</tbody></table></div>}</section>
    </>}
  </div>
}
