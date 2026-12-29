import { useEffect, useRef, useState } from 'react'
import { useParams } from 'react-router-dom'
import { createStatePoll, competitionPollDelay, clearJudgeInvite, judgeRequest, readJudgeInvite, publicGame } from './competitionApi'
import { createRefreshLoop, openCompetitionWakeup, competitionRefreshDelay } from './questSync'
import { MarkForm, RecitationDesk } from './Recitation'
import './competition.css'
import './competitionRedesign.css'

export default function JudgeDesk() {
  const {id} = useParams()
  const path = id+'/'
  const [shared,setShared] = useState(()=>new URLSearchParams(window.location.hash.slice(1)).get('join'))
  const [invite,setInvite] = useState(()=>shared ? null : readJudgeInvite(id))
  const [inviteRejected,setInviteRejected] = useState(false)
  const [game,setGame] = useState(null)
  const [loading,setLoading] = useState(true)
  const [busy,setBusy] = useState(false)
  const [connected,setConnected] = useState(false)
  const [error,setError] = useState('')
  const [retry,setRetry] = useState(0)
  const [pending,setPending] = useState(null)
  const [receipt,setReceipt] = useState(null)
  const inFlight = useRef(false)
  const acceptedVersion = useRef(-1)
  const inviteRef = useRef(invite)
  const accessEpoch = useRef(0)

  useEffect(()=>{
    function changeLink() {
      const params = new URLSearchParams(window.location.hash.slice(1))
      if (params.has('join')) {
        inviteRef.current=null
        setShared(params.get('join'))
        setInvite(null)
        setGame(null)
        setPending(null)
        setReceipt(null)
        setError('')
        setConnected(false)
        return
      }
      if (!params.has('token')) return
      setShared(null)
      const next = readJudgeInvite(id)
      inviteRef.current = next
      acceptedVersion.current = -1
      setInvite(next)
      setInviteRejected(false)
      setGame(null)
      setLoading(true)
      setConnected(false)
      setPending(null)
      setReceipt(null)
      setError('')
      setRetry(value=>value+1)
    }
    window.addEventListener('hashchange',changeLink)
    return ()=>window.removeEventListener('hashchange',changeLink)
  },[id])

  function accept(next) {
    if (next.version < acceptedVersion.current) return
    acceptedVersion.current = next.version
    setGame(previous=>previous && previous.version>next.version ? previous : {...next,receivedAt:Date.now()})
    setPending(previous => previous && (next.current_id!==previous.entry || next.slot!==previous.slot ||
      next.my_question?.actions?.some(mark=>mark.id===previous.action_id)||
      next.my_question?.official_actions?.some(mark=>mark.id===previous.action_id)) ? null : previous)
  }

  useEffect(()=>{
    if(shared) {setLoading(false);return}
    const epoch=++accessEpoch.current
    const controller = new AbortController()
    const fetchState=createStatePoll(suffix=>judgeRequest(suffix,null,controller.signal,invite))
    async function poll() {
      const started = performance.now()
      try {
        const next = await fetchState(path)
        if (controller.signal.aborted || inviteRef.current!==invite) return null
        accept(next)
        setConnected(true)
        return competitionPollDelay(competitionRefreshDelay(next,"judge",next.question_scoring ? 650 : 1200,performance.now()-started),next)
      } catch (err) {
        if (controller.signal.aborted || inviteRef.current!==invite) return null
        setConnected(false)
        if ([401,403,404,410].includes(err.status)) {
          ++accessEpoch.current
          setGame(null)
          setPending(null)
          setReceipt(null)
          if (invite) {
            clearJudgeInvite(id)
            setInviteRejected(true)
          }
          return null
        }
        return 2400
      } finally {
        if (!controller.signal.aborted&&inviteRef.current===invite) setLoading(false)
      }
    }
    const loop=createRefreshLoop(poll)
    const signal=openCompetitionWakeup(id, version=>{if(version>acceptedVersion.current)loop.wake()})
    function visible() { if(!document.hidden)loop.wake() }
    document.addEventListener('visibilitychange',visible)
    loop.start()
    return ()=>{document.removeEventListener('visibilitychange',visible);controller.abort();loop.stop();signal.close();if(accessEpoch.current===epoch)++accessEpoch.current}
  },[id,path,retry,invite,shared])

  async function run(work) {
    if (inFlight.current) return
    inFlight.current = true
    setBusy(true)
    setError('')
    try { await work() }
    catch (err) { setError(err.message) }
    finally { inFlight.current=false;setBusy(false) }
  }

  function joinShared(event) {
    event.preventDefault()
    const code = new FormData(event.currentTarget).get('code').trim().toUpperCase()
    return run(async()=>{
      const joined = await publicGame('/judges/'+path+'join/',shared,{code})
      // The one-time code isn't retained; only the assigned event capability.
      let fragment=''
      try {sessionStorage.setItem('dic-judge-invite:'+id,joined.token)} catch {
        // Match existing invitation fallback: retain the secret in the fragment,
        // which is not sent as part of HTTP requests, if storage is unavailable.
        fragment='#token='+encodeURIComponent(joined.token)
      }
      inviteRef.current=joined.token
      acceptedVersion.current=-1
      window.history.replaceState(window.history.state,'',window.location.pathname+window.location.search+fragment)
      setInvite(joined.token)
      setShared(null)
      setLoading(true)
      setRetry(value=>value+1)
    })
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

  function action(action, details) {
    const epoch=accessEpoch.current
    return run(async ()=>{
      const marking=['mark_question','official_intervention'].includes(action)
      setReceipt(null)
      if(marking) setPending({...details,_type:action})
      let next
      try {
        next = await judgeRequest(path,{action,version:game.version,...details},null,invite)
      } catch (failure) {
        if (inviteRef.current!==invite || epoch!==accessEpoch.current) return
        if (failure.status && failure.status < 500) setPending(null)
        if (invite && [401,403,404,410].includes(failure.status)) setRetry(value=>value+1)
        throw failure
      }
      if (inviteRef.current!==invite || epoch!==accessEpoch.current) return
      if(marking) {
        setPending(null)
        const actions=action==='official_intervention'?next.my_question?.official_actions:next.my_question?.actions
        const confirmed=actions?.some(mark=>mark.id===details.action_id)
        setReceipt({entry:details.entry,slot:details.slot,
          text:confirmed?'Deduction saved.':'That occurrence is already recorded. Check the saved marks.'})
      }
      if (next.saved) {
        setGame(previous=>!previous || previous.version>next.version ? previous : {
          ...previous,version:next.version,my_marks:{...previous.my_marks,[details.entry]:details.marks},
        })
      } else accept(next)
    })
  }

  const markFeedback=pending?(busy?'Saving deduction…':'Deduction not yet confirmed. Retry above.'):
    receipt&&game&&receipt.entry===game.current_id&&receipt.slot===game.slot?receipt.text:null
  return <main className="cc-centre qr-judge-page">
    <header className="cc-centre-title">
      <div><h1>Judges’ Desk</h1><p>{game?.judge_name ? game.judge_name+' · ' : ''}{game?.name || 'Qur’an Competition'}</p></div>
      <img src="/dawana-official-logo.png" alt="Dawana"/>
    </header>
    {error&&<p role="alert" className="cc-alert">{error}</p>}
    {pending&&<button className="cc-button" disabled={busy||!connected} onClick={()=>{const {_type,...details}=pending;action(_type||'mark_question',details)}}>Retry unconfirmed mark</button>}
    {shared ? <form className="cc-card" onSubmit={joinShared}>
      <h2>Join judging session</h2><p>Enter your private judge code from the host.</p>
      <label className="cc-field">Judge code<input name="code" autoComplete="off" autoCapitalize="characters" maxLength={12} minLength={12} required/></label>
      <button type="submit" className="cc-primary" disabled={busy}>Join judging session</button>
    </form> : loading ? <p role="status">Opening the judging desk…</p> : !game && invite ?
      <p role="status">{inviteRejected ? "This judging invitation is no longer valid. Ask the host for a new link." : "Reconnecting to the judging desk…"}</p> : !game ?
      <form className="cc-card" onSubmit={signIn}>
        <h2>Sign in to judge</h2>
        <label className="cc-field">Username or email<input name="username" autoComplete="username" required/></label>
        <label className="cc-field">Password<input name="password" type="password" autoComplete="current-password" required/></label>
        <button className="cc-primary" disabled={busy}>Sign in</button>
      </form> : <>
        {!connected&&<p role="status">Reconnecting. Your marks will stay on this screen.</p>}
        {game.phase==='finished' ? <p>Judging has ended.</p> : game.paused ? <p>Competition paused.</p> :
          !game.current_id&&!game.work?.length ? <p>Waiting for the games master to start a recitation.</p> : <>
            <RecitationDesk game={game} host={false} busy={busy||!connected||!!pending} action={action} connected={connected} markFeedback={markFeedback}/>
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
