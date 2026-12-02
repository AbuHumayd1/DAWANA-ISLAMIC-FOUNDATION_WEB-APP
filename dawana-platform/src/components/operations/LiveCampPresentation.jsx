import { useEffect, useState } from 'react'
import { getOperationsData } from '../../services/operationsApi'
import { backendUrl } from '../../services/productionContract'
import CampCountdown from '../dic/CampCountdown'
import './LiveCampPresentation.css'

const choices = [['standings','House Cup'],['clock','Camp clock'],['programme','Programme'],['announcements','Announcements'],['media','Camp media']]
const safePath = value => typeof value === 'string' && /^\/api\/v1\/dic\/[a-zA-Z0-9_/-]+\/$/.test(value)

export default function LiveCampPresentation({ edition, standings }) {
  // Remount on edition change; selection is intentionally session-local.
  return <Presentation key={edition.id} edition={edition} standings={standings}/>
}
function Presentation({edition,standings}) {
  const [feed,setFeed]=useState(null),[media,setMedia]=useState([]),[failure,setFailure]=useState(''),[slide,setSlide]=useState('standings'),[running,setRunning]=useState(false),[seconds,setSeconds]=useState(20),[approved,setApproved]=useState([]),[index,setIndex]=useState(0),[review,setReview]=useState(false)
  useEffect(()=>{
    const controller=new AbortController()
    let pending=false
    async function load(){
      if(pending || document.hidden)return
      pending=true
      try {
        const data=await getOperationsData('/live-display/?edition='+encodeURIComponent(edition.id),{signal:controller.signal})
        if(controller.signal.aborted)return
        if(String(data.edition?.id)!==String(edition.id))throw Error('Edition changed')
        setFeed(data);setFailure('')
        const api=(import.meta.env.VITE_API_BASE_URL||'/api/v1').replace(/\/$/,'')
        const responses=await Promise.all(['dic_landing','dic_memories'].map(destination=>fetch(api+'/dic/studio/public-placements/?destination='+destination,{credentials:'omit',cache:'no-store',signal:controller.signal})))
        if(!responses.every(response=>response.ok))throw Error('Published media unavailable')
        const collections=await Promise.all(responses.map(response=>response.json()))
        const items=collections.flatMap(collection=>Array.isArray(collection.items)?collection.items:[])
        const unique=new Map()
        for(const item of items){
          if(String(item.edition)!==String(data.edition.year))continue
          const photo=item.source_kind==='photos'&&safePath(item.url)
          const video=['videos','promotions'].includes(item.source_kind)&&safePath(item.playback_url)
          if(photo||video)unique.set(photo?item.url:item.playback_url,item)
        }
        if(!controller.signal.aborted)setMedia([...unique.values()].slice(0,24))
      }catch(error){if(!controller.signal.aborted){setFeed(null);setMedia([]);setFailure('Live presentation content unavailable. House standings remain available.')}}
      finally{pending=false}
    }
    load()
    const timer=window.setInterval(load,30000)
    document.addEventListener('visibilitychange',load)
    return()=>{controller.abort();window.clearInterval(timer);document.removeEventListener('visibilitychange',load)}
  },[edition.id])
  const announcements=(feed?.announcements||[]).filter(row=>approved.some(value=>value.id===row.id&&value.title===row.title&&value.body===row.body))
  const available=choices.filter(([key])=>key==='standings'||key==='clock'||(key==='programme'&&feed?.programme)||(key==='announcements'&&announcements.length)||(key==='media'&&media.length))
  const signature=available.map(([key])=>key).join(',')
  const active=available.some(([key])=>key===slide)?slide:'standings'
  useEffect(()=>{
    if(!running||review)return
    const keys=signature.split(',')
    const timer=window.setInterval(()=>{
      if(!document.hidden){setSlide(value=>keys[(keys.indexOf(value)+1)%keys.length]);setIndex(value=>value+1)}
    },seconds*1000)
    return()=>window.clearInterval(timer)
  },[running,seconds,signature,review])
  const shown=media[index%Math.max(1,media.length)]
  function choose(key){setSlide(key);setIndex(0)}
  return <div className="live-camp-presentation">
    <div className="live-display-toolbar" aria-label="Presentation controls">
      {available.map(([key,label])=><button type="button" key={key} aria-pressed={active===key} onClick={()=>choose(key)}>{label}</button>)}
      <button type="button" aria-pressed={running} onClick={()=>setRunning(value=>!value)}>{running?'Pause rotation':'Start rotation'}</button>
      <label>Slide duration <select value={seconds} onChange={event=>setSeconds(Number(event.target.value))}>{[10,20,30,60].map(value=><option key={value} value={value}>{value} seconds</option>)}</select></label>
      {active==='media'&&media.length>1&&<button type="button" onClick={()=>setIndex(value=>value+1)}>Next media</button>}
    </div>
    {feed?.announcements?.length>0&&<button type="button" className="ops-button ops-button-secondary" onClick={()=>{setRunning(false);setReview(value=>!value)}}>{review?"Close private review":"Review notices (disconnect projector first)"}</button>}{review&&<section className="live-display-review" aria-label="Private announcement selection"><p role="alert">Disconnect or blank the projector before reviewing notices.</p><p>Only select general notices suitable for everyone in the room. Selection expires when this presentation closes; edited notices require approval again.</p>{(feed?.announcements||[]).map(row=><label key={row.id}><input type="checkbox" checked={announcements.some(value=>value.id===row.id)} onChange={event=>setApproved(previous=>event.target.checked?[...previous.filter(value=>value.id!==row.id),row]:previous.filter(value=>value.id!==row.id))}/>{row.title}<span>{row.body}</span></label>)}</section>}
    {failure&&<p role="status">{failure}</p>}
    <div hidden={review} className="live-display-slide" aria-label={choices.find(([key])=>key===active)?.[1]}>
      {active==='standings'&&standings}
      {active==='clock'&&(feed?.edition?<CampCountdown edition={feed.edition}/>:<p>Loading camp calendar…</p>)}
      {active==='programme'&&<div className="live-display-programme">{[['current','Happening now'],['upcoming','Up next']].map(([key,title])=><section key={key}><h2>{title}</h2>{feed.programme[key].length?feed.programme[key].map(row=><article key={row.id}><strong>{row.title}</strong><p>{row.time_label}{row.location?' · '+row.location:''}</p>{row.certainty!=='confirmed'&&<small>Schedule subject to change</small>}</article>):<p>No general activity scheduled.</p>}</section>)}</div>}
      {active==='announcements'&&announcements.length>0&&<section className="live-display-notice"><h2>{announcements[index%announcements.length].title}</h2><p>{announcements[index%announcements.length].body}</p><button type="button" onClick={()=>setIndex(value=>value+1)}>Next notice</button></section>}
      {active==='media'&&shown&&<section className="live-display-media">{shown.source_kind==='photos'?<img key={shown.url} src={backendUrl(shown.url)} alt={shown.title||'Published camp photograph'}/>:<video key={shown.playback_url} src={backendUrl(shown.playback_url)} autoPlay muted loop playsInline controls/>}<h2>{shown.title}</h2></section>}
    </div>
  </div>
}
