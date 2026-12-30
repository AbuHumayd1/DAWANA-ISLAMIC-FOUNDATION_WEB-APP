import { useEffect, useRef, useState } from 'react'
import { CamperPlaceholder, useCamperRead } from './CamperReadContext'
import { camperScoringPath } from '../../services/activityScoring'

export function CamperScorePanels({ data, onPage, onRefresh }) {
  return <div className="camper-scoring">
    <div className="portal-id-actions"><h2>Camp points</h2><button type="button" onClick={onRefresh}>Refresh points</button></div>
    {!data.ready && <p className="participant-notice" role="status">{data.message}</p>}
    {data.ready && <>
      <section className="participant-summary"><h3>My verified points</h3><p className="camper-point-total">{data.total}</p><p>Individual awards, including reversals. Each award credits the house assigned when it was recorded.</p></section>
      <section className="camper-score-section"><h3>My scoring history</h3>
        <ul className="camper-score-history">{data.history.map(row => <li key={row.id}><div><strong>{row.activity}</strong><p>{row.date}{row.slot ? ` · ${row.slot.replaceAll('_', ' ')}` : ''} · {row.house}</p></div><span>{row.reversed ? <><s>+{row.points}</s> · Reversed (0)</> : `+${row.points}`}</span></li>)}</ul>
        {!data.history.length && <p>No verified individual awards recorded.</p>}
        {data.count > data.page_size && <div className="portal-id-actions"><button type="button" disabled={data.page <= 1} onClick={() => onPage(data.page - 1)}>Previous awards</button><span>Page {data.page} of {Math.ceil(data.count / data.page_size)}</span><button type="button" disabled={data.page * data.page_size >= data.count} onClick={() => onPage(data.page + 1)}>Next awards</button></div>}
      </section>
      <section className="camper-score-section"><h3>My house individual leaderboard{data.house ? ` · ${data.house}` : ''}</h3>
        <p>Current members’ individual contributions credited to this house. Your personal total may include earlier contributions to another house.</p>
        {data.house ? <ol className="camper-score-list" aria-label="My house individual leaderboard">{data.house_leaderboard.map((row, index) => <li key={index} className={row.own ? 'is-own-score' : ''}><span>{row.rank}</span><span>{row.name}{row.own ? ' (You)' : ''}</span><strong>{row.points}</strong></li>)}</ol> : <p>A valid current house assignment is required to view a house individual leaderboard.</p>}
      </section>
    </>}
    <section className="camper-score-section"><h3>Overall house standings</h3>
      {data.standings_ready ? <><ol className="camper-score-list" aria-label="Overall house standings">{data.standings.map(row => <li key={row.house_id}><span>{row.rank}</span><span>{row.name}</span><strong>{row.net}</strong></li>)}</ol>{!data.standings.length && <p>No participant houses configured.</p>}</> : <p>House standings are awaiting database setup.</p>}
    </section>
  </div>
}

export default function CamperScores({ item, children, destination }) {
  const [pagination,setPagination]=useState({destination,page:1})
  if(pagination.destination!==destination)setPagination({destination,page:1})
  const page=pagination.destination===destination?pagination.page:1
  const setPage=next=>setPagination({destination,page:next})
  const path=camperScoringPath(item,page)
  const shouldLoad=!children||['home','arena','houses','points'].includes(destination)
  const resource=useCamperRead(shouldLoad?path:null,{poll:30000})
  const previous=useRef(null),[state,setState]=useState(null)
  useEffect(()=>{
    if(!resource.data)return
    const data=resource.data,old=previous.current
    const ranks=new Map(old?.path === path ? old.rows.map(row=>[row.house_id,row.rank]):[])
    const rows=data.standings_ready&&Array.isArray(data.standings)?data.standings:[]
    const movement=Object.fromEntries(rows.filter(row=>ranks.has(row.house_id)).map(row=>[row.house_id,ranks.get(row.house_id)-row.rank]))
    previous.current=data.standings_ready?{path,rows}:null
    setState({path,source:data,movement})
  },[path,resource.data])
  const data=resource.data?{...resource.data,movement:state?.path===path&&state.source===resource.data?state.movement:{}}:null
  if(children)return children({data,error:resource.error,onPage:setPage,onRefresh:resource.retry})
  if(resource.error)return <section className="camper-score-section"><h2>Camp points</h2><p role="alert">{resource.error}</p><button type="button" className="button" onClick={resource.retry}>Retry points</button></section>
  if(!data)return <section className="camper-score-section"><h2>Camp points</h2><CamperPlaceholder label="Preparing verified points"/></section>
  return <CamperScorePanels data={data} onPage={setPage} onRefresh={resource.retry}/>
}
