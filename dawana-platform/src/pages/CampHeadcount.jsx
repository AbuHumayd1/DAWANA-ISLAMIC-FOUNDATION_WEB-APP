import {useEffect,useState} from 'react'
import {useSearchParams} from 'react-router-dom'
import {getOperationsData,postOperationsData} from '../services/operationsApi'

const initialDemographics = {gender:'unknown',age_group:'unknown',attendee_category:'unknown'}
const demographicOptions = [
  ['gender','Gender',[['unknown','Not recorded'],['male','Male'],['female','Female']]],
  ['age_group','Age group',[['unknown','Not recorded'],['adult','Adult'],['child','Child']]],
  ['attendee_category','Attendee category',[['unknown','Not recorded'],['visitor','Visitor'],['lecturer','Lecturer'],['official','Official'],['unregistered_camper','Unregistered camper'],['other','Other']]],
]

export default function CampHeadcount({user}) {
  const [params] = useSearchParams()
  const edition = params.get('edition')
  const path = '/headcount/' + (edition ? '?'+new URLSearchParams({edition}) : '')
  const [data,setData] = useState(null), [name,setName] = useState(''), [error,setError] = useState(''), [busy,setBusy] = useState(false), [refresh,setRefresh] = useState(0)
  const [editing,setEditing] = useState(null)
  const [demographics,setDemographics] = useState(initialDemographics)
  useEffect(()=>{
    const controller = new AbortController()
    getOperationsData(path,{signal:controller.signal}).then(result=>{if(!controller.signal.aborted)setData(result)}).catch(e=>{if(!controller.signal.aborted)setError(e.message)})
    return ()=>controller.abort()
  },[path,refresh])
  async function save(action,id) {
    if(busy)return
    setBusy(true);setError('')
    try {
      await postOperationsData('/headcount/?edition='+data.edition.id,{action,id,name,...demographics})
      setName('');setDemographics(initialDemographics);setEditing(null);setRefresh(x=>x+1)
    }catch(e){setError(e.message)}finally{setBusy(false)}
  }
  return <div><header className="ops-page-heading"><div><span className="ops-eyebrow">Camp Management</span><h1>Camp Headcount</h1><p>Record visiting scholars, officials and other people who did not register online.</p></div></header>
    {error&&<p role="alert" className="ops-form-error">{error}</p>}
    {!data?<p role="status">Loading headcount…</p>:<>
      <p>{data.edition.name} · Recorded arrivals, not current occupancy</p>
      <div className="ops-summary-strip"><div><span>Total recorded arrivals</span><strong>{data.total}</strong></div><div><span>Registered check-ins</span><strong>{data.registered}</strong></div><div><span>Additional attendees</span><strong>{data.additional}</strong></div></div>
      <section className="ops-panel"><form className="ops-headcount-form" onSubmit={e=>{e.preventDefault();save(editing?'correct':'add',editing)}}><label className="ops-form-field">Full name<input required maxLength={200} value={name} onChange={e=>setName(e.target.value)} placeholder="Enter full name"/></label>{demographicOptions.map(([field,label,options])=><label key={field} className="ops-form-field">{label}<select value={demographics[field]} onChange={e=>setDemographics(old=>({...old,[field]:e.target.value}))}>{options.map(([value,title])=><option key={value} value={value}>{title}</option>)}</select></label>)}<button className="ops-button ops-button-primary" disabled={busy||!name.trim()}>{editing?'Save correction':'Add to headcount'}</button>{editing&&<button type="button" onClick={()=>{setName('');setDemographics(initialDemographics);setEditing(null)}}>Cancel</button>}</form></section>
      <section className="ops-panel ops-detail-panel"><h2>Additional attendees</h2>{!data.attendees.length?<p>No additional attendees recorded.</p>:<div className="ops-table-wrap"><table className="ops-table"><thead><tr><th>Name</th><th>Recorded</th>{user.permissions.audit&&<th>Actions</th>}</tr></thead><tbody>{data.attendees.map(row=><tr key={row.id}><td>{row.name}</td><td>{new Date(row.recorded_at).toLocaleString('en-NG',{timeZone:'Africa/Lagos'})}</td>{user.permissions.audit&&<td><button type="button" disabled={busy} onClick={()=>{setEditing(row.id);setName(row.name);setDemographics(Object.fromEntries(Object.keys(initialDemographics).map(field=>[field,row[field]||'unknown'])))}}>Correct</button><button type="button" disabled={busy} onClick={()=>{if(window.confirm('Remove this duplicate or incorrect arrival from the count? Audit history will be retained.'))save('void',row.id)}}>Remove</button></td>}</tr>)}</tbody></table></div>}</section>
    </>}
  </div>
}
