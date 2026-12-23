import { useEffect, useRef, useState } from 'react'
import { useParams } from 'react-router-dom'
import { createStatePoll, competitionPollDelay, publicGame } from './competitionApi'
import './competition.css'
import './recitation.css'

export function ParticipantBoard({ game, connected, busy, select }) {
  const { current, count = 0, used = [], selected_slot: selected, slot, phase } = game || {}
  const active = phase === 'reciting' && !game?.closed && slot >= 0 && used.includes(slot)
  return <main className="qr-participant">
    <img src="/dawana-official-logo.png" alt="Dawana"/>
    <p className="cc-kicker">QUR’AN MEMORISATION</p>
    <h1>{current?.name || 'Waiting for the next contestant'}</h1>
    {current && <p>{current.category}</p>}
    {current && <><p role="status">{selected != null ? 'Question '+(selected+1)+' selected. Wait for the host.' :
      active ? 'Question '+(slot+1)+' is open.' : game.can_select === false ? 'Waiting for the judges.' : 'Choose an available question.'}</p>
      <div className="qr-question-grid" aria-label="Question numbers">
        {Array.from({length:count}, (_, index) => {
          const status = selected === index ? 'selected' : used.includes(index) ? (active && index === slot ? 'open' : 'completed') : 'available'
          return <button type="button" className="cc-button" data-status={status} key={index} aria-label={'Question '+(index+1)+', '+status}
            disabled={!connected || busy || game.can_select === false || game.paused || selected != null || status !== 'available'} onClick={() => select(index)}>{index+1}</button>
        })}
      </div></>}
    {game && !connected && <p role="status">Reconnecting. Selections are paused.</p>}
  </main>
}

export default function HifzParticipant() {
  const {id} = useParams()
  const key = 'dic-hifz-participant:'+id
  const [token] = useState(() => {
    try { return window.location.hash.slice(1) || sessionStorage.getItem(key) } catch { return window.location.hash.slice(1) }
  })
  const [game,setGame] = useState(null)
  const [busy,setBusy] = useState(false)
  const [connected,setConnected] = useState(false)
  const [error,setError] = useState('')
  const [connectionError,setConnectionError] = useState('')
  const requesting = useRef(false)
  const url = '/play/'+id+'/'
  function accept(next) {
    if (next.kind !== 'quran' || next.role !== 'participant') throw new Error('Open a participant link from the games master.')
    setGame(previous => !previous || next.version >= previous.version ? next : previous)
  }
  useEffect(() => {
    if (!token) return
    try { sessionStorage.setItem(key,token) } catch { /* Storage can be disabled. */ }
    if (window.location.hash) window.history.replaceState(null,'',window.location.pathname)
  },[key,token])
  useEffect(() => {
    if (!token) return
    const controller = new AbortController()
    const fetchState=createStatePoll(path=>publicGame(path,token,null,controller.signal))
    let timer
    async function poll() {
      timer=null
      let delay = 650
      try {
        const next = await fetchState(url)
        if (controller.signal.aborted) return
        delay=competitionPollDelay(delay,next)
        accept(next)
        setConnected(true)
        setConnectionError('')
      } catch (failure) {
        if (controller.signal.aborted) return
        setConnected(false)
        if ([401,403,404].includes(failure.status)) setGame(null)
        setConnectionError(failure.message)
        delay = 1600
      }
      if (!controller.signal.aborted) timer = setTimeout(poll,delay)
    }
    function visible() {
      if(!document.hidden && timer != null) { clearTimeout(timer); poll() }
    }
    document.addEventListener('visibilitychange',visible)
    poll()
    return () => { document.removeEventListener('visibilitychange',visible); controller.abort(); clearTimeout(timer) }
  },[token,url])
  async function select(slot) {
    if (!game || !connected || requesting.current) return
    requesting.current = true
    setBusy(true); setError('')
    try { accept(await publicGame(url,token,{action:'select',slot,version:game.version})) }
    catch (failure) { setError(failure.message) }
    finally { requesting.current=false; setBusy(false) }
  }
  return <div className="cc-public">
    {(!token || error || connectionError) && <p role="alert" className="cc-alert">{error || connectionError || 'Open a participant link from the games master.'}</p>}
    <ParticipantBoard game={game} connected={connected} busy={busy} select={select}/>
  </div>
}
