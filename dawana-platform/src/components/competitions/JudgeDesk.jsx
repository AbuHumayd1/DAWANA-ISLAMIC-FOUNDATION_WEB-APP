import { useEffect, useRef, useState } from 'react'
import { useParams } from 'react-router-dom'
import { createStatePoll, competitionPollDelay, clearJudgeInvite, judgeRequest, readJudgeInvite } from './competitionApi'
import { MarkForm, RecitationDesk } from './Recitation'
import './competition.css'
import './competitionRedesign.css'

export default function JudgeDesk() {
  const {id} = useParams()
  const path = id+'/'
  const [invite,setInvite] = useState(()=>readJudgeInvite(id))
  const [inviteRejected,setInviteRejected] = useState(false)
  const [game,setGame] = useState(null)
  const [loading,setLoading] = useState(true)
  const [busy,setBusy] = useState(false)
  const [connected,setConnected] = useState(false)
  const [error,setError] = useState('')
  const [retry,setRetry] = useState(0)
  const [pending,setPending] = useState(null)
  const inFlight = useRef(false)
  const acceptedVersion = useRef(-1)
  const inviteRef = useRef(invite)

  useEffect(()=>{
    function changeLink() {
      if (!new URLSearchParams(window.location.hash.slice(1)).has('token')) return
      const next = readJudgeInvite(id)
      inviteRef.current = next
      acceptedVersion.current = -1
      setInvite(next)
      setInviteRejected(false)
      setGame(null)
      setLoading(true)
      setConnected(false)
      setPending(null)
      setError('')
      setRetry(value=>value+1)
    }
    window.addEventListener('hashchange',changeLink)
    return ()=>window.removeEventListener('hashchange',changeLink)
  },[id])

  function accept(next) {
    if (next.version < acceptedVersion.current) return
    acceptedVersion.current = next.version
    setGame(previous=>previous && previous.version>next.version ? previous : next)
    setPending(previous => previous && (next.current_id!==previous.entry || next.slot!==previous.slot ||
      next.my_question?.actions?.some(mark=>mark.id===previous.action_id)||
      next.my_question?.official_actions?.some(mark=>mark.id===previous.action_id)) ? null : previous)
  }

  useEffect(()=>{
    const controller = new AbortController()
    const fetchState=createStatePoll(suffix=>judgeRequest(suffix,null,controller.signal,invite))
    let timer
    async function poll() {
      timer=null
      try {
        const next = await fetchState(path)
        if (controller.signal.aborted || inviteRef.current!==invite) return
        accept(next)
        setConnected(true)
        timer = setTimeout(poll, competitionPollDelay(next.question_scoring ? 650 : 1200,next))
      } catch (err) {
        if (controller.signal.aborted || inviteRef.current!==invite) return
        setConnected(false)
        if ([401,403,404,410].includes(err.status)) {
          setGame(null)
          setPending(null)
          if (invite) {
            clearJudgeInvite(id)
            setInviteRejected(true)
          }
        }
        else timer = setTimeout(poll, 2400)
      } finally {
        if (!controller.signal.aborted&&inviteRef.current===invite) setLoading(false)
      }
    }
    function visible() {
      if(!document.hidden && timer != null) { clearTimeout(timer); poll() }
    }
    document.addEventListener('visibilitychange',visible)
    poll()
    return ()=>{document.removeEventListener('visibilitychange',visible);controller.abort();clearTimeout(timer)}
  },[id,path,retry,invite])

  async function run(work) {
    if (inFlight.current) return false
    inFlight.current = true
    setBusy(true)
    setError('')
    try { await work(); return true }
    catch (err) { setError(err.message); return false }
    finally { inFlight.current=false;setBusy(false) }
  }

  function signIn(event) {
    event.preventDefault()
    const {username,password} = Object.fromEntries(new FormData(event.currentTarget))
    return run(async ()=>{
      await judgeRequest(path+'login/', {username,password})
      accept(await judgeRequest(path))
      setConnected(true)
      setRetry(value=>value+1)
    })
  }

  async function action(action, details) {
    if(action==='track_position'&&details.mode==='auto_move'){
      // Automatic highlighting must not set the marking desk's busy lock.
      // The server serializes the independent tracking and marking writes.
      try{
        const next=await judgeRequest(path,{action,version:game.version,...details},null,invite)
        if(inviteRef.current!==invite||next.tracking_only!==true)return false
        if(next.version>=acceptedVersion.current){
          acceptedVersion.current=next.version
          setGame(previous=>previous&&previous.id===next.id&&previous.current_id===next.entry&&
            previous.slot===next.slot&&previous.version<=next.version?
            {...previous,version:next.version,tracking:next.tracking}:previous)
        }
        return true
      }catch{return false}
    }
    return run(async ()=>{
      if(['mark_question','official_intervention'].includes(action)) setPending({...details,_type:action})
      let next
      try {
        next = await judgeRequest(path,{action,version:game.version,...details},null,invite)
      } catch (failure) {
        if (inviteRef.current!==invite) throw failure
        if (failure.status && failure.status < 500) setPending(null)
        if (invite && [401,403,404,410].includes(failure.status)) setRetry(value=>value+1)
        throw failure
      }
      if (inviteRef.current!==invite) throw new Error('Judging invitation changed.')
      if(['mark_question','official_intervention'].includes(action)) setPending(null)
      if (next.saved) {
        setGame(previous=>!previous || previous.version>next.version ? previous : {
          ...previous,version:next.version,my_marks:{...previous.my_marks,[details.entry]:details.marks},
        })
      } else accept(next)
    })
  }

  return <main className="cc-centre qr-judge-page">
    <header className="cc-centre-title">
      <div><h1>Judges’ Desk</h1><p>{game?.judge_name ? game.judge_name+' · ' : ''}{game?.name || 'Qur’an Competition'}</p></div>
      <img src="/dawana-official-logo.png" alt="Dawana"/>
    </header>
    {error&&<p role="alert" className="cc-alert">{error}</p>}
    {pending&&<button className="cc-button" disabled={busy||!connected} onClick={()=>{const {_type,...details}=pending;action(_type||'mark_question',details)}}>Retry unconfirmed mark</button>}
    {loading ? <p role="status">Opening the judging desk…</p> : !game && invite ?
      <p role="status">{inviteRejected ? "This judging invitation is no longer valid. Ask the host for a new link." : "Reconnecting to the judging desk…"}</p> : !game ?
      <form className="cc-card" onSubmit={signIn}>
        <h2>Sign in to judge</h2>
        <label className="cc-field">Username or email<input name="username" autoComplete="username" required/></label>
        <label className="cc-field">Password<input name="password" type="password" autoComplete="current-password" required/></label>
        <button className="cc-primary" disabled={busy}>Sign in</button>
      </form> : <>
        {!connected&&<p role="status">Reconnecting. Your marks will stay on this screen.</p>}
        {game.phase==='finished' ? <p>Judging has ended.</p> : game.paused ? <p>Competition paused.</p> :
          !game.current_id ? <p>Waiting for the games master to start a recitation.</p> : <>
            <RecitationDesk game={game} host={false} busy={busy||!connected||!!pending} action={action} connected={connected}/>
            <MarkForm game={game} action={action} busy={busy||!connected}/>
          </>}
        <button className="cc-button" disabled={busy} onClick={()=>run(async ()=>{
          if (invite) {
            clearJudgeInvite(id)
            inviteRef.current = null
            acceptedVersion.current = -1
            setInvite(null)
          } else await judgeRequest('logout/',{})
          setGame(null)
          setRetry(value=>value+1)
        })}>{invite ? "Leave judging desk" : "Sign out"}</button>
      </>}
  </main>
}
