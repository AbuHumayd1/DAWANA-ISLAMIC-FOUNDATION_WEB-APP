import { useEffect, useState } from 'react'
import { getOperationsData } from '../services/operationsApi'
import { backendUrl } from '../services/productionContract'

export default function TimetableOperations() {
  const [edition, setEdition] = useState(''), [state, setState] = useState({ path: '', data: null, error: '' })
  const path = '/timetables/' + (edition ? '?edition=' + encodeURIComponent(edition) : '')
  useEffect(() => {
    const controller = new AbortController()
    getOperationsData(path, { signal: controller.signal }).then(data => {
      if (!controller.signal.aborted) setState({ path, data, error: '' })
    }).catch(error => { if (!controller.signal.aborted) setState({ path, data: null, error: error.message }) })
    return () => controller.abort()
  }, [path])
  const data = state.path === path ? state.data : null, error = state.path === path ? state.error : ''
  const [kind, setKind] = useState('all')
  const days = (data?.days || []).filter(row => kind === 'all' || (kind === 'food' ? row.timetable_type === 'food' : row.timetable_type !== 'food'))
  const grouped = [...new Set(days.map(row=>row.date))].sort()
  return <section className="executive-timetable">
    <div className="ops-page-heading"><div><span className="ops-eyebrow">Programme management</span><h1>Timetables</h1><p>Daily activities and meals, organised by camp day.</p></div>{data && <a className="ops-button ops-button-primary" href={backendUrl(data.admin_url) + (edition ? '?edition__id__exact=' + encodeURIComponent(edition) : '')}>Manage timetables</a>}</div>
    {error && <p role="alert" className="ops-error">{error}</p>}{!data && !error && <p role="status">Loading timetable status…</p>}
    {data && <><div className="ops-panel timetable-toolbar"><label className="ops-filter">Camp edition<select value={edition} onChange={event => setEdition(event.target.value)}><option value="">Choose edition</option>{data.editions.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}</select></label>
      <div className="timetable-tabs" aria-label="Timetable type">{[['all','All schedules'],['activity','Activities'],['food','Meals']].map(([value,label])=><button className="ops-button ops-button-secondary" key={value} type="button" aria-pressed={kind===value} onClick={()=>setKind(value)}>{label}</button>)}</div></div>
      <div className="timetable-access"><span>{data.can_edit ? 'Draft editing permitted' : 'Draft editing not permitted'}</span><span>{data.can_publish ? 'Publication permitted' : 'Publication not permitted'}</span></div>
      {data.setup_pending ? <section className="ops-panel">Timetable schema setup is pending approval.</section> : !edition ? <section className="ops-panel">Choose a camp edition to view its schedule.</section> : !days.length ? <section className="ops-panel">No timetable entries match this selection.</section> : <div className="timetable-days">{grouped.map(date=><article className="ops-panel timetable-day" key={date}><div className="timetable-date"><strong>{new Intl.DateTimeFormat('en-GB',{day:'2-digit',timeZone:'UTC'}).format(new Date(date+'T00:00:00Z'))}</strong><span>{new Intl.DateTimeFormat('en-GB',{weekday:'long',month:'short',timeZone:'UTC'}).format(new Date(date+'T00:00:00Z'))}</span></div><div className="timetable-day-rows">{days.filter(row=>row.date===date).map(row=><div className="timetable-entry" key={[row.date,row.timetable_type,row.status].join(':')}><div><strong>{row.timetable_type==='food'?'Food Timetable':'Daily Activities'}</strong><small>{row.entries} entries</small></div><span className={'ops-pill '+(row.status==='published'?'ops-pill-success':'ops-pill-neutral')}>{row.status}</span></div>)}</div></article>)}</div>}
      <details className="ops-help"><summary>Editing and publication</summary><p>Edit drafts, preview days, and deliberately publish through Administration using the existing authorized workflow.</p></details>
    </>}
  </section>
}
