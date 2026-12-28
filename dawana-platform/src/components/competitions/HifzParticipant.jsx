import { useEffect, useRef, useState } from 'react'
import { useParams } from 'react-router-dom'
import { createStatePoll, competitionPollDelay, publicGame } from './competitionApi'
import { createRefreshLoop, openCompetitionWakeup, competitionRefreshDelay } from './questSync'
import ParticipantMic from './ParticipantMic'
import './competition.css'
import './recitation.css'

import {RecitationClock} from './EarnedDesk'

export function ParticipantBoard({ game, connected, busy, select, microphone }) {
  const { current, count = 0, used = [], selected_slot: selected, slot, phase } = game || {}
  const active = phase === 'reciting' && !game?.early_finished && !game?.closed && slot >= 0 && used.includes(slot)
  return <main className="qr-participant">
    <img src="/dawana-official-logo.png" alt="Dawana"/>
    <p className="cc-kicker">{game?.rehearsal?'QUR’AN PRACTICE · NOT OFFICIAL':'QUR’AN MEMORISATION'}</p>
    <h1>{current?.name || 'Waiting for the next contestant'}</h1>
    {current && <><p>{current.category}</p><RecitationClock game={game}/></>}
    {current && <><p role="status">{game.early_finished||game.closed&&used.length===count ? 'Recitation complete. Thank you.' : selected != null ? 'Question '+(selected+1)+' selected. Wait for the host.' :
      active ? 'Question '+(slot+1)+' is open.' : game.can_select === false ? 'Waiting for the judges.' : 'Choose an available question.'}</p>
      <div className="qr-question-grid" aria-label="Question numbers">
        {Array.from({length:count}, (_, index) => {
          const status = selected === index ? 'selected' : used.includes(index) ? (active && index === slot ? 'open' : 'completed') : game.early_finished ? 'skipped' : 'available'
          return <button type="button" className="cc-button" data-status={status} key={index} aria-label={'Question '+(index+1)+', '+status}
            disabled={!connected || busy || game.early_finished || game.can_select === false || game.paused || selected != null || status !== 'available'} onClick={() => select(index)}>{index+1}</button>
        })}
      </div></>}
    {active && connected && !game.paused ? microphone : null}
    {game && !connected && <p role="status">Reconnecting. Selections are paused.</p>}
  </main>
}

export default function HifzParticipant() {
  const {id} = useParams()
  const key = 'dic-hifz-participant:'+id
  const [token,setToken] = useState(() => {
    try { return window.location.hash.slice(1) || sessionStorage.getItem(key) } catch { return window.location.hash.slice(1) }
  })
  const [game,setGame] = useState(null)
  const [busy,setBusy] = useState(false)
  const [connected,setConnected] = useState(false)
  const [error,setError] = useState('')
  const [connectionError,setConnectionError] = useState('')
  const requesting = useRef(null)
  const tokenRef = useRef(token)
  const acceptedVersion = useRef(-1)
  const signalRef = useRef(null)
  const closed = useRef(false)
  const url = '/play/'+id+'/'
  function accept(next,sourceToken) {
    if (sourceToken!==tokenRef.current) return
    if (next.kind !== 'quran' || next.role !== 'participant') throw new Error('Open a participant link from the games master.')
    acceptedVersion.current=Math.max(acceptedVersion.current,next.version)
    setGame(previous => !previous || next.version >= previous.version ? {...next,receivedAt:Date.now()} : previous)
  }
  useEffect(() => {
    function changeLink() {
      const next=window.location.hash.slice(1)
      if (!next || next===tokenRef.current) return
      // A renewed contestant link may change only the URL fragment.
      // Immediately invalidate the old poll/answer generations before rendering.
      tokenRef.current=next
      requesting.current=null
      acceptedVersion.current=-1
      closed.current=false
      setGame(null);setConnected(false);setBusy(false);setError('');setConnectionError('')
      setToken(next)
    }
    window.addEventListener('hashchange',changeLink)
    return ()=>window.removeEventListener('hashchange',changeLink)
  },[])
  useEffect(() => {
    if (!token) return
    try {
      sessionStorage.setItem(key,token)
      if (window.location.hash.slice(1)===token) window.history.replaceState(null,'',window.location.pathname)
    } catch { /* Preserve the fragment if storage is unavailable. */ }
  },[key,token])
  useEffect(() => {
    if (!token) return
    closed.current=false
    const controller = new AbortController()
    const fetchState=createStatePoll(path=>publicGame(path,token,null,controller.signal))
    async function poll() {
      const started = performance.now()
      let delay = 650
      try {
        const next = await fetchState(url)
        if (controller.signal.aborted || tokenRef.current!==token) return null
        delay=competitionPollDelay(competitionRefreshDelay(next,"participant",delay,performance.now()-started),next)
        accept(next,token)
        setConnected(true)
        setConnectionError('')
      } catch (failure) {
        if (controller.signal.aborted || tokenRef.current!==token) return null
        setConnected(false)
        if ([401,403,404,410].includes(failure.status)) {
          closed.current=true
          setGame(null)
          setConnectionError(failure.message)
          return null
        }
        setConnectionError(failure.message)
        delay = 1600
      }
      return controller.signal.aborted ? null : delay
    }
    const loop=createRefreshLoop(poll)
    const signal=openCompetitionWakeup(id,version=>{if(version>acceptedVersion.current)loop.wake()})
    signalRef.current=signal
    function visible() { if(!document.hidden)loop.wake() }
    document.addEventListener('visibilitychange',visible)
    loop.start()
    return () => {
      document.removeEventListener('visibilitychange',visible); controller.abort(); loop.stop(); signal.close()
      if(signalRef.current===signal)signalRef.current=null
    }
  },[token,url])
  async function select(slot) {
    if (!game || !connected || requesting.current || closed.current) return
    const sourceToken=token
    requesting.current=sourceToken
    setBusy(true); setError('')
    const signal=signalRef.current
    try {
      const next=await publicGame(url,sourceToken,{action:'select',slot,turn:game.turn,version:game.version})
      if(closed.current||signalRef.current!==signal)return
      accept(next,sourceToken)
      if(tokenRef.current===sourceToken)signal?.publish(next.version)
    }
    catch (failure) { if (tokenRef.current===sourceToken&&signalRef.current===signal) setError(failure.message) }
    finally { if (requesting.current===sourceToken) {requesting.current=null;setBusy(false)} }
  }
  return <div className="cc-public">
    {(!token || error || connectionError) && <p role="alert" className="cc-alert">{error || connectionError || 'Open a participant link from the games master.'}</p>}
    <ParticipantBoard game={game} connected={connected} busy={busy} select={select} microphone={<ParticipantMic key={token+':'+game?.turn+':'+game?.slot+':'+game?.mic_epoch} eventId={id} token={token} enabled={Boolean(token && connected && !game?.closed && !game?.paused && game?.phase==='reciting')}/>}/>
  </div>
}
