import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { getOperationsData } from '../../services/operationsApi'

export function useArrivalSnapshot(path) {
  const [state,setState] = useState({path:'',data:null,error:''})
  useEffect(()=>{
    if (!path) return
    let active=true, controller
    const refresh=()=>{
      if (document.hidden || controller) return
      controller=new AbortController()
      getOperationsData(path,{signal:controller.signal,cache:'no-store'})
        .then(data=>{if(active)setState({path,data,error:''})})
        .catch(error=>{if(active)setState(old=>({path,data:old.path===path?old.data:null,error:error.message}))})
        .finally(()=>{controller=null})
    }
    refresh()
    const timer=window.setInterval(refresh,30000)
    document.addEventListener('visibilitychange',refresh)
    return()=>{active=false;controller?.abort();window.clearInterval(timer);document.removeEventListener('visibilitychange',refresh)}
  },[path])
  return state.path===path?state:{data:null,error:''}
}

export function ArrivalTable({rows=[],showGroups=false}) {
  return <div className="ops-table-wrap"><table className="ops-table"><thead><tr><th>Name</th><th>Participant ID</th>{showGroups&&<><th>Class</th><th>House</th></>}<th>Registered</th><th>Checked in</th><th>Action</th></tr></thead><tbody>{rows.map((row,i)=><tr key={row.participant_id||i}><td>{row.name}</td><td>{row.number}</td>{showGroups&&<><td>{row.academic_class||'—'}</td><td>{row.house||'—'}</td></>}<td><span className={'ops-pill '+(row.registered?'ops-pill-success':'ops-pill-neutral')}>{row.registered?'Yes':'Review'}</span></td><td><span className={'ops-pill '+(row.checked_in?'ops-pill-success':'ops-pill-neutral')}>{row.checked_in?'Yes':'No'}</span></td><td>{!row.registered?'Registration desk':!row.checked_in?'Check-in desk':'Cleared'}</td></tr>)}</tbody></table>{!rows.length&&<p>No matching campers. Confirm against the registration desk before concluding a person is unregistered.</p>}</div>
}

export function ArrivalTotals({totals}) {
  if(!totals)return null
  return <div className="ops-summary-strip arrival-totals"><div><span>Verified registered</span><strong>{totals.registered}</strong></div><div><span>Checked in</span><strong>{totals.checked_in}</strong></div><div><span>Awaiting check-in</span><strong>{totals.awaiting_check_in}</strong></div><div><span>Registration review</span><strong>{totals.needs_registration_review}</strong></div></div>
}

function GroupSummary({label,groups,href}) {
  const [open,setOpen]=useState(false)
  if(!groups?.length)return null
  return <section className="arrival-group"><div className="arrival-group-heading"><strong>{label}</strong><button type="button" aria-expanded={open} onClick={()=>setOpen(v=>!v)}>{open?'Hide':'View'}</button></div>{open&&<><div className="arrival-group-list">{groups.map(g=><div key={g.name}><strong>{g.name}</strong><span>{g.checked_in} checked in · {g.registered} registered</span><small>{g.awaiting_check_in} awaiting check-in{g.needs_registration_review>0?' · '+g.needs_registration_review+' for review':''}</small></div>)}</div><Link className="ops-button ops-button-secondary" to={href}>Open {label.toLowerCase()}</Link></>}</section>
}

export default function ArrivalMonitor({edition}) {
  const {data,error}=useArrivalSnapshot(edition?'/arrival-monitor/?edition='+encodeURIComponent(edition):'')
  const scoped=key=>'/dic/operations/'+key+'?edition='+encodeURIComponent(edition)
  return <section className="ops-panel arrival-monitor"><div className="arrival-heading"><h2>Camp arrival monitor</h2><span className="arrival-refresh">{error?'Refresh unavailable':data?'Live · 30s':'Loading'}</span></div>{error&&<p role="alert">Unable to refresh. {data?'Last available figures shown.':''} {error}</p>}{!data&&!error&&<p role="status">Loading arrival summary…</p>}{data&&<><ArrivalTotals totals={data.totals}/><p className="ops-small-note">Updated {new Date(data.generated_at).toLocaleTimeString('en-NG',{timeZone:'Africa/Lagos',hour:'2-digit',minute:'2-digit',second:'2-digit'})} WAT · {data.totals.cleared} cleared</p><div className="arrival-reminder"><strong>Announcement desk</strong><p>{data.totals.awaiting_check_in} awaiting check-in{data.totals.needs_registration_review>0?' · '+data.totals.needs_registration_review+' for registration review':''}.</p><p>Unregistered campers: registration desk. Registered but not checked in: check-in desk.</p><small>Assist pending cases with safe welfare arrangements.</small><Link className="ops-button ops-button-primary" to={scoped('check-in')}>Open check-in desk</Link></div><GroupSummary label="Classes" groups={data.classes} href={scoped('classes')}/><GroupSummary label="Houses" groups={data.houses} href={scoped('houses')}/></>}</section>
}
