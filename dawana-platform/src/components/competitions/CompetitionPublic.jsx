import { useEffect, useRef, useState } from 'react'
import { useNavigate, useParams, useSearchParams } from 'react-router-dom'
import CompetitionStage from './CompetitionStage'
import { publicGame } from './competitionApi'

function retrieve(key) { try { return localStorage.getItem(key) } catch { return null } }
function store(key,value) { try { localStorage.setItem(key,value) } catch { /* private mode */ } }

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

export function CompetitionPlay() {
  const { id }=useParams()
  const [token]=useState(()=>window.location.hash.slice(1)||retrieve('dic-competition:'+id))
  const [game,setGame]=useState(null)
  const [connected,setConnected]=useState(false)
  const [error,setError]=useState('')
  const [busy,setBusy]=useState(false)
  const pendingKey='dic-pending:'+id
  const pending=useRef(null)
  useEffect(()=>{try{pending.current=JSON.parse(retrieve(pendingKey)||'null')}catch{pending.current=null}},[pendingKey])
  const inFlight=useRef(false)
  useEffect(()=>{
    if(token){store('dic-competition:'+id,token); if(window.location.hash)history.replaceState(null,'',window.location.pathname)}
  },[id,token])
  useEffect(()=>{
    if(!token){setError('Open your contestant, projector or audience join link.');return}
    let stopped=false, timer
    const controller=new AbortController()
    async function poll(){
      try {
        const next=await publicGame('/play/'+id+'/',token,null,controller.signal)
        if(!stopped){
          setGame(g=>!g||next.version>=g.version?{...next,receivedAt:Date.now()}:g);setConnected(true)
          const p=pending.current
          if(p&&((p.action==='select'&&next.selected===p.tile)||(p.action==='answer'&&next.submitted&&next.selected_answer===p.option&&(next.kind==='live'?next.index===p.index:next.match===p.match&&next.selected===p.tile)))){pending.current=null;store(pendingKey,'null')}
          if(pending.current)setError('A selection was saved on this device but not confirmed by the server. Retry only while this turn is open.')
          else setError('')
        }
      }catch(e){if(!stopped){setConnected(false);setError(e.message)}}
      if(!stopped)timer=setTimeout(poll,1500)
    }
    poll()
    return ()=>{stopped=true;controller.abort();clearTimeout(timer)}
  },[id,token,pendingKey])
  async function action(body){
    if(inFlight.current)return
    inFlight.current=true
    setBusy(true);setError('')
    pending.current=body
    store(pendingKey,JSON.stringify(body))
    try {
      const next=await publicGame('/play/'+id+'/',token,body)
      setGame(g=>!g||next.version>=g.version?{...next,receivedAt:Date.now()}:g)
      pending.current=null
      store(pendingKey,'null')
    }catch(e){setError(e.message+' — check the saved state before retrying.')}
    finally{inFlight.current=false;setBusy(false)}
  }
  const role=game?.seat!==undefined?'seat':game?.me?'player':'display'
  return <div className="cc-public">
    {error&&<div role="alert" className="cc-alert">{error}{connected&&pending.current&&<button onClick={()=>action(pending.current)} disabled={busy}>Retry saved selection</button>}</div>}
    <CompetitionStage game={game} role={role} connected={connected} submitting={busy} onAction={action}/>
  </div>
}
