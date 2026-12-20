import { useEffect, useRef, useState } from 'react'
import { useParams } from 'react-router-dom'
import { judgeRequest } from './competitionApi'
import { MarkForm, RecitationDesk } from './Recitation'
import './competition.css'
import './competitionRedesign.css'

export default function JudgeDesk() {
  const {id} = useParams()
  const path = id+'/'
  const [game,setGame] = useState(null)
  const [loading,setLoading] = useState(true)
  const [busy,setBusy] = useState(false)
  const [connected,setConnected] = useState(false)
  const [error,setError] = useState('')
  const [retry,setRetry] = useState(0)
  const inFlight = useRef(false)

  function accept(next) {
    setGame(previous=>previous && previous.version>next.version ? previous : next)
  }

  useEffect(()=>{
    const controller = new AbortController()
    let timer
    async function poll() {
      try {
        const next = await judgeRequest(path, null, controller.signal)
        if (controller.signal.aborted) return
        accept(next)
        setConnected(true)
        timer = setTimeout(poll, 1200)
      } catch (err) {
        if (controller.signal.aborted) return
        setConnected(false)
        if ([401,403,404].includes(err.status)) setGame(null)
        else timer = setTimeout(poll, 2400)
      } finally {
        if (!controller.signal.aborted) setLoading(false)
      }
    }
    poll()
    return ()=>{controller.abort();clearTimeout(timer)}
  },[path,retry])

  async function run(work) {
    if (inFlight.current) return
    inFlight.current = true
    setBusy(true)
    setError('')
    try { await work() }
    catch (err) { setError(err.message) }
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

  function action(action, details) {
    return run(async ()=>{
      const next = await judgeRequest(path,{action,version:game.version,...details})
      if (next.saved) {
        setGame(previous=>!previous || previous.version>next.version ? previous : {
          ...previous,version:next.version,my_marks:{...previous.my_marks,[details.entry]:details.marks},
        })
      } else accept(next)
    })
  }

  return <main className="cc-centre">
    <header className="cc-centre-title">
      <div><span>DAWANA · DIC ’26</span><h1>Judges’ Desk</h1><p>{game?.name || 'Qur’an Competition'}</p></div>
      <img src="/dawana-official-logo.png" alt="Dawana"/>
    </header>
    {error&&<p role="alert" className="cc-alert">{error}</p>}
    {loading ? <p role="status">Opening the judging desk…</p> : !game ?
      <form className="cc-card" onSubmit={signIn}>
        <h2>Sign in to judge</h2>
        <label className="cc-field">Username or email<input name="username" autoComplete="username" required/></label>
        <label className="cc-field">Password<input name="password" type="password" autoComplete="current-password" required/></label>
        <button className="cc-primary" disabled={busy}>Sign in</button>
      </form> : <>
        {!connected&&<p role="status">Reconnecting. Your marks will stay on this screen.</p>}
        {game.phase==='finished' ? <p>Judging has ended.</p> : game.paused ? <p>Competition paused.</p> :
          !game.current_id ? <p>Waiting for the games master to call a contestant.</p> : <>
            <RecitationDesk game={game} host={false} busy={busy||!connected} action={action}/>
            <MarkForm game={game} action={action} busy={busy||!connected}/>
          </>}
        <button className="cc-button" disabled={busy} onClick={()=>run(async ()=>{
          await judgeRequest('logout/',{})
          setGame(null)
          setRetry(value=>value+1)
        })}>Sign out</button>
      </>}
  </main>
}
