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
  return <div className="ops-summary-strip"><div><span>Verified registered</span><strong>{totals.registered}</strong></div><div><span>Checked in</span><strong>{totals.checked_in}</strong></div><div><span>Awaiting check-in</span><strong>{totals.awaiting_check_in}</strong></div><div><span>Registration review</span><strong>{totals.needs_registration_review}</strong></div></div>
}

export default function ArrivalMonitor({edition}) {
  const {data,error}=useArrivalSnapshot(edition?'/arrival-monitor/?edition='+encodeURIComponent(edition):'')
  const [query,setQuery]=useState('')
  const [status,setStatus]=useState('all')
  const [group,setGroup]=useState('all')
  const [page,setPage]=useState(1)
  const rows=(data?.rows||[]).filter(r=>(status==='all'||(status==='pending'&&r.registered&&!r.checked_in)||(status==='review'&&!r.registered)||(status==='cleared'&&r.registered&&r.checked_in))&&(group==='all'||(group.startsWith('c:')?r.academic_class===group.slice(2):r.house===group.slice(2)))&&[r.name,r.number,r.registration_number].some(v=>String(v||'').toLowerCase().includes(query.trim().toLowerCase())))
  const current=Math.min(page,Math.max(1,Math.ceil(rows.length/25)))
  return <section className="ops-panel arrival-monitor"><h2>Camp arrival monitor</h2><p>Live desk register · refreshes every 30 seconds while visible.</p>{error&&<p role="alert">Unable to refresh. {error} {data?'Last available snapshot shown; verify before clearance.':''}</p>}{!data&&!error&&<p role="status">Loading arrival records…</p>}{data&&<><ArrivalTotals totals={data.totals}/><p className="ops-small-note">Updated {new Date(data.generated_at).toLocaleString('en-NG',{timeZone:'Africa/Lagos'})} WAT · {data.totals.cleared} cleared for routine services.</p><div className="arrival-reminder"><strong>Announcement desk</strong><p>{data.totals.awaiting_check_in} verified campers have not checked in. {data.totals.needs_registration_review} active records require registration review.</p><p>All campers who have not registered should visit the registration desk. Registered campers who have not checked in should proceed to the check-in desk.</p><p>Provide supervised welfare assistance while resolving outstanding records. Unregistered people without records cannot be counted automatically.</p><Link to="/dic/operations/check-in">Open check-in desk</Link></div>{[['Classes',data.classes],['Houses',data.houses]].map(([label,groups])=>groups.length>0&&<details key={label}><summary>{label} — arrival breakdown</summary><div className="ops-table-wrap"><table className="ops-table"><thead><tr><th>{label}</th><th>Registered</th><th>Checked in</th><th>Awaiting check-in</th><th>Review</th></tr></thead><tbody>{groups.map(g=><tr key={g.name}><td>{g.name}</td><td>{g.registered}</td><td>{g.checked_in}</td><td>{g.awaiting_check_in}</td><td>{g.needs_registration_review}</td></tr>)}</tbody></table></div></details>)}<div className="arrival-filters"><label>Search name or ID<input type="search" value={query} onChange={e=>{setQuery(e.target.value);setPage(1)}}/></label><label>Status<select value={status} onChange={e=>{setStatus(e.target.value);setPage(1)}}><option value="all">All active records</option><option value="pending">Awaiting check-in</option><option value="review">Registration review</option><option value="cleared">Cleared</option></select></label><label>Class or house<select value={group} onChange={e=>{setGroup(e.target.value);setPage(1)}}><option value="all">All campers</option>{data.classes.map(g=><option key={'c:'+g.name} value={'c:'+g.name}>{g.name}</option>)}{data.houses.map(g=><option key={'h:'+g.name} value={'h:'+g.name}>{g.name}</option>)}</select></label></div><ArrivalTable rows={rows.slice((current-1)*25,current*25)} showGroups/><div className="cm-actions"><button type="button" disabled={current<=1} onClick={()=>setPage(current-1)}>Previous</button><span>{rows.length} matching · Page {current}</span><button type="button" disabled={current*25>=rows.length} onClick={()=>setPage(current+1)}>Next</button></div></>}</section>
}
