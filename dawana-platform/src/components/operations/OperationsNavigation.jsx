import { useEffect, useRef, useState } from 'react'
import { NavLink, useLocation } from 'react-router-dom'
import { visibleOperationsNavigation } from '../../services/operationsNavigation'

const groups = [
  ['Overview','grid',['','registration-overview']],
  ['Registrations','users',['check-in','registrations','participants','camper-account-recovery']],
  ['Camp Management','home',['headcount','houses','classes','exams','timetables','announcements','competitions','gratitude']],
  ['Identity','card',['participant-ids']],
  ['Scoring','activity',['individual-scoring','scoring','scoring-history']],
  ['Welfare','users',['feedback','welfare']],
  ['Finance','card',['payments','finance']],
  ['Reports','file',['reports','reporting-hub']],
  ['Administration','activity',['activity']],
]
export default function OperationsNavigation({ user, onSelect, renderIcon, newComplaints = 0 }) {
  const location = useLocation()
  const allowed = new Map(visibleOperationsNavigation(user).map(item => [item.to,item]))
  const sections = groups.map(([label,icon,paths]) => ({label,icon,items:paths.map(path => allowed.get('/dic/operations'+(path?'/'+path:''))).filter(Boolean)})).filter(group=>group.items.length)
  const matches = item => location.pathname === item.to || (item.to !== '/dic/operations' && location.pathname.startsWith(item.to+'/'))
  const current = sections.find(group=>group.items.some(matches))?.label || ''
  const [open,setOpen] = useState(current), [query,setQuery] = useState('')
  const search = useRef(null)
  useEffect(()=>{setOpen(current);setQuery('')},[location.pathname,current])
  useEffect(()=>{
    const focus = event => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase()==='k' && search.current?.getClientRects().length) {
        event.preventDefault(); search.current.focus()
      }
    }
    window.addEventListener('keydown',focus)
    return ()=>window.removeEventListener('keydown',focus)
  },[])
  const link = item => <NavLink key={item.to} end={item.to==='/dic/operations'} to={item.to} onClick={onSelect}
    className={({isActive})=>'ops-nav-link '+(isActive?'is-active':'')}>{renderIcon?.(item.icon)}<span>{item.label}</span>{item.to.endsWith('/welfare') && newComplaints > 0 && <span className="dic-unread-count" aria-label={`${newComplaints} new complaints`}>{newComplaints > 99 ? '99+' : newComplaints}</span>}{item.planned && <small className="campsite-planned">Planned</small>}</NavLink>
  return <nav aria-label="Operations navigation" className="ops-executive-nav">
    <label className="ops-nav-search">{renderIcon?.('search')}<input ref={search} type="search" placeholder="Find a page" aria-label="Find an Operations page" value={query} onChange={event=>setQuery(event.target.value)}/><kbd>Ctrl K</kbd></label>
    {query.trim() ? <div className="ops-nav-group-links">{sections.flatMap(group=>group.items).filter(item=>item.label.toLowerCase().includes(query.trim().toLowerCase())).map(link)}{!sections.some(group=>group.items.some(item=>item.label.toLowerCase().includes(query.trim().toLowerCase()))) && <p>No matching pages</p>}</div> :
      sections.map((group,index)=><section className="ops-nav-group" aria-labelledby={'ops-executive-label-'+index} key={group.label}>
        <h2 className="ops-executive-group-heading">
        <button id={'ops-executive-label-'+index} type="button" className={'ops-nav-section '+(current===group.label?'is-current':'')} aria-expanded={open===group.label} aria-controls={'ops-executive-group-'+index} onClick={()=>setOpen(value=>value===group.label?'':group.label)}>
          {renderIcon?.(group.icon)}<span>{group.label}</span>{group.label === 'Welfare' && newComplaints > 0 && open !== group.label && <span className="dic-unread-count" aria-label={`${newComplaints} new complaints`}>{newComplaints > 99 ? '99+' : newComplaints}</span>}<svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor"><path d={open===group.label?'m4 6 4 4 4-4':'m6 4 4 4-4 4'}/></svg>
        </button></h2>
        <div id={'ops-executive-group-'+index} hidden={open!==group.label} className="ops-nav-group-links">{group.items.map(link)}</div>
      </section>)}
  </nav>
}


