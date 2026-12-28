import { useEffect, useRef, useState } from 'react'
import { useNavigate, useParams, useSearchParams } from 'react-router-dom'
import CompetitionStage from './CompetitionStage'
import { createStatePoll, competitionPollDelay, publicGame } from './competitionApi'
import { createRefreshLoop, openCompetitionWakeup, competitionRefreshDelay } from './questSync'

function retrieve(key) { try { return localStorage.getItem(key) } catch { return null } }
function store(key,value) { try { localStorage.setItem(key,value); return true } catch { return false } }

export function CompetitionJoin() {
  const [params] = useSearchParams()
  const [pin,setPin] = useState(params.get('pin') || '')
  const [name,setName] = useState('')
  const [busy,setBusy] = useState(false)
  const [error,setError] = useState('')
  const navigate = useNavigate()
  async function submit(e) {
    e.preventDefault(); setBusy(true); setError('')
    try {
      const previous = retrieve('dic-live-pin:'+pin)
      if (previous) {
        navigate('/dic/competition/play/'+previous)
        return
      }
      const result = await publicGame('/join/',null,{pin,name})
      store('dic-competition:'+result.id,result.token)
      store('dic-live-pin:'+pin,result.id)
      navigate('/dic/competition/play/'+result.id+'#'+result.token)
    } catch(e) { setError(e.message) } finally { setBusy(false) }
  }
  return <div className="cc-join"><form onSubmit={submit}>
    <img src="/dawana-official-logo.png" alt="Dawana"/><span className="cc-kicker">DARUL ISLAM CAMP 2026</span><h1>DIC Kahoot</h1><p>Join the audience game.</p>
    <label>Game PIN<input inputMode="numeric" pattern="[0-9]{6}" maxLength={6} required value={pin} onChange={e=>setPin(e.target.value)}/></label>
    <label>Nickname<input maxLength={40} required value={name} onChange={e=>setName(e.target.value)} autoComplete="off"/></label>
    <button className="cc-primary" disabled={busy}>{busy?'Connecting…':'Join game'}</button>
    {error&&<p role="alert">{error}</p>}
  </form></div>
}

export function CompetitionPlay({ projector = false }) {
  const { id }=useParams()
  const tokenKey = (projector ? 'dic-projector:' : 'dic-competition:') + id
  const [token]=useState(()=>window.location.hash.slice(1)||retrieve(tokenKey))
  const [game,setGame]=useState(null)
  const [connected,setConnected]=useState(false)
  const [error,setError]=useState('')
  const [busy,setBusy]=useState(false)
  const pendingKey='dic-pending:'+id
  const pending=useRef(null)
  useEffect(()=>{try{pending.current=projector ? null : JSON.parse(retrieve(pendingKey)||'null')}catch{pending.current=null}},[pendingKey,projector])
  const inFlight=useRef(false)
  const closed=useRef(false)
  const questSignal=useRef(null)
  const latestVersion=useRef(-1)
  useEffect(()=>{
    if(token && store(tokenKey,token) && window.location.hash)history.replaceState(history.state,'',window.location.pathname+window.location.search)
  },[tokenKey,token])
  useEffect(()=>{
    closed.current=false
    if(!token){setError('Open your contestant, projector or audience join link.');return}
    let stopped=false, dedicated=false
    latestVersion.current=-1
    const controller=new AbortController()
    const fetchState=createStatePoll((path,headers)=>publicGame(path,token,null,controller.signal,headers),{stableUrl:projector})
    async function poll(){
      let interval = 1200
      const started = performance.now()
      try {
        const next=await fetchState('/play/'+id+'/')
        if (next.role === 'participant') throw new Error('Open this link in the dedicated participant window.')
        if (projector && next.role !== 'display') throw new Error('Use a projector link from the games master.')
        // Mass audience players keep existing load and do not subscribe to wake hints.
        dedicated = next.role !== 'player'
        if (next.kind==='quran') interval = 650
        if (next.role === 'player' && next.phase === 'question' && next.format === 'sprint' && next.deadline) {
          interval = Math.max(125, Math.min(1000, (next.deadline - next.server_time) * 1000 + 35))
        }
        interval=competitionPollDelay(competitionRefreshDelay(next,next.role,interval,performance.now()-started),next)
        if(!stopped){
          if(next.version<latestVersion.current)return interval
          latestVersion.current=Math.max(latestVersion.current,next.version)
          setGame(g=>{
            if(g && next.version<g.version)return g
            // Hifz has no audience countdown; a private-only mark or heartbeat
            // must not rerender every canonical word on the projector.
            if(g && next.kind==='quran' && projector && next.sync_revision &&
              g.sync_revision===next.sync_revision)return g
            return {...next,receivedAt:Date.now()}
          });setConnected(true)
          const p=pending.current
          const sameTurn = p && (next.kind==='live' ? next.index===p.index : next.match===p.match && next.selected===p.tile && (next.answer_generation ?? 0)===(p.answer_generation ?? 0))
          const saved = sameTurn && next.submitted && next.selected_answer===p.option
          const obsolete = p && (p.action==='select' ? next.phase!=='board' : !sameTurn || !['question','steal','answer','steal_answer'].includes(next.phase))
          if (saved || obsolete) {
            pending.current=null
            store(pendingKey,'null')
          }
          if (!inFlight.current) setError(pending.current ? 'Connection recovered. Retry your answer while time remains.' : '')
        }
      } catch(e) {
        if(stopped)return null
        setConnected(false)
        setError(e.message)
        if(e.status===404 || e.status===401 || e.status===403){
          closed.current=true
          setGame(null)
          pending.current=null
          if (!projector) store(pendingKey,'null')
          return null
        }
      }
      return stopped ? null : interval
    }
    const loop=createRefreshLoop(poll)
    const signal=openCompetitionWakeup(id, version=>{if(dedicated && version>latestVersion.current)loop.wake()})
    questSignal.current=signal
    function visible() { if(!document.hidden)loop.wake() }
    document.addEventListener('visibilitychange',visible)
    loop.start()
    return ()=>{document.removeEventListener('visibilitychange',visible);stopped=true;controller.abort();loop.stop();signal.close();if(questSignal.current===signal)questSignal.current=null}
  },[id,token,pendingKey,projector])
  async function action(body){
    if(inFlight.current || closed.current || projector)return
    inFlight.current=true
    const signal=questSignal.current
    setBusy(true);setError('')
    pending.current=body
    store(pendingKey,JSON.stringify(body))
    try {
      const next=await publicGame('/play/'+id+'/',token,body)
      if(closed.current||questSignal.current!==signal)return
      latestVersion.current=Math.max(latestVersion.current,next.version)
      if(next.role !== 'player' && questSignal.current===signal)signal?.publish(next.version)
      setGame(g=>!g||next.version>=g.version?{...next,receivedAt:Date.now()}:g)
      pending.current=null
      store(pendingKey,'null')
    }catch(e){if(!closed.current&&questSignal.current===signal)setError(e.message+' — check the saved state before retrying.')}
    finally{inFlight.current=false;setBusy(false)}
  }
  const readyInFlight=useRef(false)
  async function projectorReady(clockId) {
    if (!projector || closed.current || readyInFlight.current) return
    readyInFlight.current=true
    try {
      const next=await publicGame('/play/'+id+'/',token,{action:'projector_ready',clock_id:clockId})
      if(closed.current)return
      latestVersion.current=Math.max(latestVersion.current,next.version)
      questSignal.current?.publish(next.version)
      setGame(g=>!g||next.version>=g.version?{...next,receivedAt:Date.now()}:g)
    } catch { /* Keep the full timer waiting; a new authenticated poll can retry. */ }
    finally { readyInFlight.current=false }
  }
  const role=game?.seat!==undefined?'seat':game?.me?'player':'display'
  return <div className="cc-public">
    {error&&<div role="alert" className="cc-alert">{error}{connected&&pending.current&&<button onClick={()=>action(pending.current)} disabled={busy}>Retry saved selection</button>}</div>}
    {(game || !error) && <CompetitionStage game={game} role={role} connected={connected} submitting={busy} onAction={action} onProjectionReady={projector?projectorReady:undefined}/>}
  </div>
}
