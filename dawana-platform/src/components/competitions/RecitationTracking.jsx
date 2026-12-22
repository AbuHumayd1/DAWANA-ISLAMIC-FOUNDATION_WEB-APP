import {useEffect,useRef,useState} from 'react'
import {alignRecitedWords,installArabicPack,localSpeechAvailability,openLocalArabicRecognition} from '../../services/localRecitationTracking'

const AUTO_INTERVAL=900
const passageIdentity=g=>JSON.stringify([g.id,g.current_id,g.slot,g.passage?.start,g.passage?.end])
const trackingDetails=(g,mode,extra={})=>({entry:g.current_id,slot:g.slot,
  tracking_revision:g.tracking.revision,mode,...extra})

export function AutomaticTracking({game,action,busy,connected=true,manualStop}){
  const [availability,setAvailability]=useState(null)
  const [status,setStatus]=useState('')
  const [checking,setChecking]=useState(false)
  const [active,setActive]=useState(false)
  const control=useRef(null)
  const latest=useRef(null)
  const live=useRef(true)
  const identity=passageIdentity(game)
  latest.current={game,action,busy,connected,identity}

  function release(running){
    const now=latest.current
    if(running?.confirmed&&now?.connected&&!now.busy&&!running.inFlight&&
       now.identity===running.identity&&!now.game.closed&&!now.game.paused&&
       now.game.tracking?.epoch===running.epoch){
      void now.action('track_position',trackingDetails(now.game,'stop_auto',{session:running.session}))
    }
  }
  function stop(reason='',revoke=false){
    const running=control.current
    control.current=null
    running?.recognizer?.stop()
    if(revoke)release(running)
    if(live.current){setActive(false);setStatus(reason)}
  }
  manualStop.current=()=>stop('Microphone stopped. Manual controls are available.')

  // Never automatically resume microphone access after refresh, tab hiding,
  // a lost connection, a change of passage or a writer takeover.
  useEffect(()=>{
    live.current=true
    const visibility=()=>{if(document.hidden)stop('Microphone stopped in the background.',true)}
    const offline=()=>stop('Connection lost. Restart automatic tracking explicitly.')
    window.addEventListener('offline',offline)
    window.addEventListener('pagehide',offline)
    document.addEventListener('visibilitychange',visibility)
    return ()=>{
      live.current=false
      stop()
      window.removeEventListener('offline',offline)
      window.removeEventListener('pagehide',offline)
      document.removeEventListener('visibilitychange',visibility)
    }
  },[])
  useEffect(()=>{
    const running=control.current
    if(!running)return
    if(!connected||running.identity!==identity||game.closed||game.paused||game.tracking?.paused||
       (running.confirmed&&game.tracking?.revision>=running.epoch&&game.tracking?.epoch!==running.epoch)){
      stop('Automatic tracking stopped. Select manual tracking or start again.')
    }
  },[connected,identity,game.closed,game.paused,game.tracking?.revision,game.tracking?.epoch,game.tracking?.paused])

  async function check(){
    setChecking(true)
    const available=await localSpeechAvailability()
    if(live.current){setAvailability(available);setChecking(false)}
  }
  async function install(){
    setChecking(true)
    const installed=await installArabicPack()
    const result=installed?await localSpeechAvailability():'unavailable'
    if(live.current){setAvailability(result);setChecking(false)}
  }
  async function manual(){
    stop('Microphone stopped. Manual controls are available.')
    const now=latest.current
    if(now?.connected&&!now.busy&&now.game.tracking?.mode==='automatic'){
      await now.action('track_position',trackingDetails(now.game,'manual'))
    }
  }
  async function start(){
    const current=latest.current
    if(!current.connected||current.busy||current.game.tracking.paused||control.current)return
    if(availability!=='available'||document.hidden||!navigator.onLine)return
    // Safeguard: one explicit activation per browser and passage; no remembered
    // permission or background auto-start, even with a granted microphone.
    const session=crypto.randomUUID()
    const running={session,identity:current.identity,epoch:current.game.tracking.revision+1,
      confirmed:false,inFlight:false,lastSend:0,recognizer:null}
    control.current=running
    setActive(true);setStatus('Waiting for local microphone permission…')
    try{
      running.recognizer=await openLocalArabicRecognition({
        isActive:()=>control.current===running&&live.current&&!document.hidden,
        onStop:message=>{if(control.current===running)stop(message,true)},
        onWords:async words=>{
          const now=latest.current, state=now.game.tracking
          if(control.current!==running||!running.confirmed||!now.connected||now.identity!==running.identity||
             state?.epoch!==running.epoch||state?.paused||now.game.closed||document.hidden)return
          const position=words&&alignRecitedWords(now.game.passage.lines,words,state.position)
          if(position==null){setStatus('Listening · holding position until a clear match');return}
          setStatus('Listening · matched passage')
          if(position===state.position||running.inFlight||now.busy||Date.now()-running.lastSend<AUTO_INTERVAL)return
          running.inFlight=true;running.lastSend=Date.now()
          // Position only. No spoken text, confidence values or audio leave the browser.
          const confirmed=await now.action('track_position',trackingDetails(now.game,'auto_move',{position,session}))
          running.inFlight=false
          if(confirmed!==true&&control.current===running)stop('Position update was not confirmed. Check the passage and use manual tracking.',true)
        }
      })
      if(control.current!==running){running.recognizer.stop();return}
      // Request the microphone while the explicit button activation is fresh,
      // then acquire the authenticated writer. No result is sent before the grant.
      const now=latest.current
      if(now.identity!==running.identity||!now.connected||now.game.tracking.revision!==current.game.tracking.revision){
        stop('The passage changed. Start again or use manual tracking.');return
      }
      const ok=await now.action('track_position',trackingDetails(now.game,'start_auto',{session}))
      running.confirmed=ok===true
      if(control.current!==running){release(running);return}
      if(ok!==true){stop('Could not start automatic tracking. Manual tracking is available.');return}
      setStatus('Automatic tracking armed · waiting for microphone and clear match')
    }catch{
      if(control.current===running)stop('Local microphone unavailable. Use manual tracking; no remote speech service will be used.',true)
    }
  }
  const remoteAutomatic=game.tracking?.mode==='automatic'&&!active
  return <details className="qr-auto-tracking" open={active||remoteAutomatic?true:undefined}>
    <summary>Experimental voice tracking · {active?'Microphone requested':remoteAutomatic?'Automatic position armed; not listening here':'Off'}</summary>
    <p>Optional on-device Arabic speech recognition. It only follows the open passage; it cannot assess recitation or change marks. Obtain consent and use an approved microphone before enabling.</p>
    <p>If no confirmed position update occurs for two minutes, the microphone stops and manual tracking remains available. Audio is not uploaded by this feature. If the browser cannot guarantee local Arabic recognition, manual tracking remains available. Rehearse before using with campers.</p>
    {!availability&&<button type="button" className="cc-button" disabled={checking||!connected} onClick={check}>Check local Arabic support</button>}
    {availability==='unsupported'&&<p role="status">This browser does not support verified on-device speech recognition. Use manual tracking.</p>}
    {availability==='unavailable'&&<p role="status">The local Arabic language pack is unavailable. Use manual tracking.</p>}
    {availability==='downloadable'&&<><p role="status">An Arabic language pack must be installed locally.</p>
      <button type="button" className="cc-button" disabled={checking} onClick={install}>Install local Arabic pack</button></>}
    {availability==='downloading'&&<button type="button" className="cc-button" disabled={checking} onClick={check}>Check pack again</button>}
    {availability==='available'&&!active&&<button className="cc-primary" type="button" disabled={busy||!connected||game.tracking.paused} onClick={start}>Start experimental microphone tracking</button>}
    {(active||remoteAutomatic)&&<button type="button" className="cc-button" onClick={manual}>{active?'Stop microphone · use manual':'Take over manually'}</button>}
    {status&&<p role="status">{status}</p>}
  </details>
}
