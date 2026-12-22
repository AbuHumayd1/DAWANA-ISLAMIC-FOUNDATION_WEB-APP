import {useEffect,useRef,useState} from 'react'
import {alignRecitedWords,installArabicPack,localSpeechAvailability,openLocalArabicRecognition} from '../../services/localRecitationTracking'

import {streamingMovementInterval} from '../../services/quranStreamingAlignment'
import {createMovementDispatcher} from '../../services/continuousTrackingDispatch'

const AUTO_INTERVAL=900

const passageIdentity=g=>JSON.stringify([g.id,g.current_id,g.slot,g.passage?.start,g.passage?.end])
const trackingDetails=(g,mode,extra={})=>({entry:g.current_id,slot:g.slot,
  tracking_revision:g.tracking.revision,mode,...extra})

export function AutomaticTracking({game,action,busy,connected=true,manualStop,onTrackingDiagnostic,getLocalTracking}){
  const [availability,setAvailability]=useState(null)
  const [status,setStatus]=useState('')
  const [checking,setChecking]=useState(false)
  const [active,setActive]=useState(false)
  const [modelStatus,setModelStatus]=useState('idle')
  const [modelMessage,setModelMessage]=useState('')
  const model=useRef(null)
  const modelLoad=useRef(null)
  const control=useRef(null)
  const latest=useRef(null)
  const live=useRef(true)
  const identity=passageIdentity(game)
  latest.current={game,action,busy,connected,identity,getLocalTracking}

  function release(running){
    const now=latest.current
    if(running?.confirmed&&now?.connected&&!now.busy&&!running.inFlight&&
       now.identity===running.identity&&!now.game.closed&&!now.game.paused&&
       (now.game.rehearsal&&now.getLocalTracking?now.getLocalTracking():now.game.tracking)?.epoch===running.epoch){
      const tracking=now.game.rehearsal&&now.getLocalTracking?now.getLocalTracking():now.game.tracking
      void now.action('track_position',trackingDetails({...now.game,tracking},'stop_auto',{session:running.session}))
    }
  }
  function stop(reason='',revoke=false){
    const running=control.current
    control.current=null
    running?.dispatcher?.stop()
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
      modelLoad.current?.abort()
      void model.current?.dispose()
      model.current=null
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

  async function prepareModel(modelFile=null){
    if(modelLoad.current||model.current)return
    const abort=new AbortController();modelLoad.current=abort
    setModelStatus('loading');setModelMessage('Loading the local Qur’an engine…')
    try{
      const {prepareQuranStreaming}=await import('../../services/quranStreamingTracking')
      if(abort.signal.aborted)return
      const engine=await prepareQuranStreaming({signal:abort.signal,modelFile,onProgress:p=>{
        if(live.current&&!abort.signal.aborted)setModelMessage(p.stage==='model'?`Downloading local model · ${Math.round(p.fraction*100)}%`:'Preparing local recognition…')
      }})
      if(!live.current||abort.signal.aborted){void engine.dispose();return}
      model.current=engine;setModelStatus('ready');setModelMessage('Qur’an model ready. Microphone is off.')
    }catch{if(live.current&&!abort.signal.aborted){setModelStatus('failed');setModelMessage('The local model could not be prepared. Use manual or supported device recognition.')}}
    finally{if(modelLoad.current===abort){modelLoad.current=null;if(live.current&&abort.signal.aborted)setModelStatus('idle')}}
  }
  function cancelPrepare(){modelLoad.current?.abort();setModelStatus('cancelling');setModelMessage('Cancelling model preparation…')}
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
    const tracking=now?.game?.rehearsal&&now.getLocalTracking?now.getLocalTracking():now?.game?.tracking
    if(now?.connected&&!now.busy&&tracking?.mode==='automatic'){
      await now.action('track_position',trackingDetails({...now.game,tracking},'manual'))
    }
  }
  async function start(provider='native',sourceFile=null){
    const current=latest.current
    if(!current.connected||current.busy||current.game.tracking.paused||control.current||(sourceFile&&!current.game.rehearsal))return
    if((provider==='native'?availability!=='available':!model.current)||document.hidden||!navigator.onLine)return
    // Safeguard: one explicit activation per browser and passage; no remembered
    // permission or background auto-start, even with a granted microphone.
    const session=crypto.randomUUID()
    const running={session,identity:current.identity,epoch:current.game.tracking.revision+1,
      confirmed:false,inFlight:false,recognizer:null,dispatcher:null}
    control.current=running
    setActive(true);setStatus('Waiting for local microphone permission…')
    try{
      const isActive=()=>control.current===running&&live.current&&!document.hidden
      const onStop=message=>{if(control.current===running)stop(message,true)}
      const publishDiagnostic=event=>{
        if(live.current&&latest.current.game.rehearsal){try{onTrackingDiagnostic?.(event)}catch{}}
      }
      const getState=()=>{
        const now=latest.current
        // The private local controller's synchronous ref is authoritative.
        // React may paint later while continuous audio inference is active.
        // Official sessions still use the server-returned tracking revision.
        const state=now.game.rehearsal&&now.getLocalTracking?now.getLocalTracking():now.game.tracking
        return isActive()&&running.confirmed&&now.connected&&now.identity===running.identity&&
          state?.epoch===running.epoch&&!state?.paused&&!now.game.closed&&!now.busy?state:null
      }
      running.dispatcher=createMovementDispatcher({isActive,getState,clock:()=>performance.now(),
        interval:provider==='quran'?streamingMovementInterval(current.game.rehearsal):AUTO_INTERVAL,
        allowRelocalization:provider==='quran'&&current.game.rehearsal===true,
        send:async(position,state,diagnostic)=>{
          const now=latest.current
          running.inFlight=true
          try{return await now.action('track_position',{entry:now.game.current_id,slot:now.game.slot,
            tracking_revision:state.revision,mode:now.game.rehearsal&&diagnostic?.relocalizedFrom===state.position?'auto_relocalize':'auto_move',position,session,
            ...(now.game.rehearsal&&diagnostic?.relocalizedFrom===state.position?{relocalized_from:state.position}:{})})}
          finally{running.inFlight=false}
        },
        onEvent:(kind,item)=>{
          if(kind==='sending'&&item.diagnostic)publishDiagnostic(item.diagnostic)
          if(kind==='accepted')publishDiagnostic({kind:'pipeline',reason:'accepted',position:item.position,lastUpdateAt:Date.now()})
          else if(kind!=='sending')publishDiagnostic({kind:'pipeline',reason:kind})
          if(kind==='write-rejected'&&control.current===running)stop('Position update was not confirmed. Check the passage and use manual tracking.',true)
        }
      })
      const onPosition=(position,diagnostic)=>{
        if(!isActive())return
        if(position==null){setStatus('Listening · holding position until a clear match');return}
        setStatus('Listening · matched passage')
        // A result can arrive before the writer grant or between accepted write
        // and React's updated revision. Retain the newest candidate, then use
        // only a fresh, authorized view rather than dropping or reusing a revision.
        if(diagnostic)publishDiagnostic({...diagnostic,kind:'candidate'})
        running.dispatcher.offer(position,diagnostic)
      }
      running.recognizer=provider==='quran'?await model.current.open({passage:current.game.passage,isActive,onStop,onPosition,onPipeline:publishDiagnostic,sourceFile,rehearsal:current.game.rehearsal===true,getPosition:()=>{const now=latest.current;return (now.game.rehearsal&&now.getLocalTracking?now.getLocalTracking():now.game.tracking).position}}):
        await openLocalArabicRecognition({isActive,onStop,onWords:words=>{
          const now=latest.current
          if(!isActive()||!now.game.passage||!now.game.tracking)return
          return onPosition(words&&alignRecitedWords(now.game.passage.lines,words,now.game.tracking.position))
        }})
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
    {game.rehearsal&&<p>Keep reciting, including repeating earlier verses. After the final word, a brief natural pause lets the recogniser listen with fresh context. It will only move when the repeated words are clearly recognised. Use a nearby microphone and avoid clipping the input level.</p>}
    <p>Qur’an streaming model: one-time local preparation (about 25 MB model plus runtime/reference). No contestant audio is sent to the provider. Prepare before the competition. Recognition by Tilawa (MIT).</p>
    {['idle','failed'].includes(modelStatus)&&<button type="button" className="cc-button" disabled={active||!connected} onClick={()=>prepareModel()}>Prepare local Qur’an model</button>}
    {['idle','failed'].includes(modelStatus)&&<details><summary>Use a previously downloaded model</summary><p>Download the official model before camp, then choose the file here. The file remains on this device and is checksum verified.</p><a href="https://tilawa.dev/v3/models/tilawa-v3-lite-c16-l256-int8/1/model.onnx" target="_blank" rel="noreferrer">Download Tilawa Lite model (MIT)</a><label className="cc-field">Choose local model file<input type="file" accept=".onnx" disabled={active||!connected} onChange={e=>{const file=e.target.files?.[0];e.target.value='';if(file)void prepareModel(file)}}/></label></details>}
    {modelStatus==='loading'&&<button type="button" className="cc-button" onClick={cancelPrepare}>Cancel preparation</button>}
    {modelMessage&&<p role="status">{modelMessage}</p>}
    {modelStatus==='ready'&&!active&&<button className="cc-primary" type="button" disabled={busy||!connected||game.tracking.paused} onClick={()=>start('quran')}>Start Qur’an microphone tracking</button>}
    {game.rehearsal&&modelStatus==='ready'&&!active&&<details><summary>Test the continuous audio pipeline with a local recitation file</summary><p>Private local-only check of the same audio worklet and inference queue. This tests continuous audio processing but not your microphone hardware.</p><label className="cc-field">Choose recitation audio<input type="file" accept="audio/*,.wav,.mp3,.ogg" disabled={busy||!connected||game.tracking.paused} onChange={e=>{const file=e.target.files?.[0];e.target.value='';if(file)void start('quran',file)}}/></label></details>}
    {!availability&&<button type="button" className="cc-button" disabled={checking||!connected} onClick={check}>Check local Arabic support</button>}
    {availability==='unsupported'&&<p role="status">This browser does not support verified on-device speech recognition. Use manual tracking.</p>}
    {availability==='unavailable'&&<p role="status">The local Arabic language pack is unavailable. Use manual tracking.</p>}
    {availability==='downloadable'&&<><p role="status">An Arabic language pack must be installed locally.</p>
      <button type="button" className="cc-button" disabled={checking} onClick={install}>Install local Arabic pack</button></>}
    {availability==='downloading'&&<button type="button" className="cc-button" disabled={checking} onClick={check}>Check pack again</button>}
    {availability==='available'&&!active&&<button className="cc-primary" type="button" disabled={busy||!connected||game.tracking.paused} onClick={()=>start('native')}>Start experimental microphone tracking</button>}
    {(active||remoteAutomatic)&&<button type="button" className="cc-button" onClick={manual}>{active?'Stop microphone · use manual':'Take over manually'}</button>}
    {status&&<p role="status">{status}</p>}
  </details>
}

