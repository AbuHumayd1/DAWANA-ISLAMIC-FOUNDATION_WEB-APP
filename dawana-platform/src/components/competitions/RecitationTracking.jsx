import {useEffect,useRef,useState} from 'react'
import {alignRecitedWords,installArabicPack,localSpeechAvailability,openLocalArabicRecognition} from '../../services/localRecitationTracking'

import {listMicrophones,preferredMicrophone,rememberMicrophone,prepareParticipantMicrophone,prepareExternalRecitationStream} from '../../services/participantMicrophone.js'
import {modelUrl} from '../../services/recognitionAssets.js'
import {streamingMovementInterval} from '../../services/quranStreamingAlignment'
import {createMovementDispatcher} from '../../services/continuousTrackingDispatch'
import {useParticipantMic} from './participantMic'

const AUTO_INTERVAL=400

const passageIdentity=g=>JSON.stringify([g.id,g.current_id,g.slot,g.round_id,g.passage?.start,g.passage?.end])
const trackingDetails=(g,mode,extra={})=>({entry:g.current_id,slot:g.slot,
  tracking_revision:g.tracking.revision,mode,...extra})

export function AutomaticTracking({game,action,busy,connected=true,manualStop,onTrackingDiagnostic,getLocalTracking}){
  const [availability,setAvailability]=useState(null)
  const [status,setStatus]=useState('')
  const [checking,setChecking]=useState(false)
  const [active,setActive]=useState(false)
  const [modelStatus,setModelStatus]=useState('idle')
  const [modelMessage,setModelMessage]=useState('')
  const [deviceId,setDeviceId]=useState(()=>preferredMicrophone())
  const [devices,setDevices]=useState([])
  const [level,setLevel]=useState(null)
  const [fallbackInput,setFallbackInput]=useState(false)
  const [testing,setTesting]=useState(false)
  const [cleanup,setCleanup]=useState(()=>{try{return localStorage.getItem('dic-mic-cleanup-v1')==='yes'}catch{return false}})
  const [tier,setTier]=useState(()=>{try{return localStorage.getItem('dic-quran-tier-v1')==='full'?'full':'lite'}catch{return 'lite'}})
  const localRehearsal=game.rehearsal===true&&Boolean(getLocalTracking)
  const strategy=localRehearsal?new URLSearchParams(globalThis.location?.search??'').get('strategy')||'aligner':'aligner'
  const [source,setSource]=useState('host')
  const [remoteArmed,setRemoteArmed]=useState(false)
  const remoteSourceSelected=!localRehearsal&&source==='participant'&&remoteArmed
  const remote=useParticipantMic({eventId:game.id,entry:game.round_id||game.current_id||game.current?.id,slot:game.slot,
    enabled:remoteSourceSelected&&connected&&!game.closed&&game.phase==='reciting'&&!game.paused&&!game.tracking?.paused})
  const remoteSelected=!localRehearsal&&source==='participant'
  const micTest=useRef(null)

  const model=useRef(null)
  const modelLoad=useRef(null)
  const control=useRef(null)
  const latest=useRef(null)
  const live=useRef(true)
  const identity=passageIdentity(game)
  latest.current={game,action,busy,connected,identity,getLocalTracking,remoteSelected,remoteStream:remote.stream,remoteStop:remote.stop}

  function release(running){
    const now=latest.current
    if(running?.confirmed&&now?.connected&&!now.busy&&now.identity===running.identity&&!now.game.closed&&!now.game.paused){
      const tracking=now.game.rehearsal&&now.getLocalTracking?now.getLocalTracking():now.game.tracking
      // The explicit start grant may arrive before React paints. A stop is
      // still tied to this writer's session, exact question and revision.
      // Official host action serializes behind the single pending move.
      if(tracking?.epoch===running.epoch||tracking?.revision<running.epoch){
        void now.action('track_position',trackingDetails({...now.game,tracking:{...tracking,revision:Math.max(tracking.revision,running.epoch)}},'stop_auto',{session:running.session}))
      }
    }
  }
  function stop(reason='',revoke=false){
    const running=control.current
    control.current=null
    running?.dispatcher?.stop()
    running?.recognizer?.stop()
    running?.prepared?.release()
    if(latest.current.remoteSelected){latest.current.remoteStop?.();if(live.current)setRemoteArmed(false)}
    if(running&&!model.current)modelLoad.current?.abort()
    if(revoke)release(running)
    if(live.current){setActive(false);setStatus(reason)}
  }
  manualStop.current=()=>stop('Microphone stopped. Manual controls are available.')

  // Never automatically resume microphone access after refresh, tab hiding,
  // a lost connection, a change of passage or a writer takeover.
  useEffect(()=>{
    live.current=true
    void listMicrophones().then(setDevices)
    const visibility=()=>{if(document.hidden){stopMicTest();stop('Microphone stopped in the background.',true)}}
    const offline=()=>stop('Connection lost. Restart automatic tracking explicitly.')
    window.addEventListener('offline',offline)
    window.addEventListener('pagehide',offline)
    document.addEventListener('visibilitychange',visibility)
    return ()=>{
      live.current=false
      stopMicTest()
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
       (running.remoteStream&&remote.stream!==running.remoteStream)||
       (running.confirmed&&game.tracking?.revision>=running.epoch&&game.tracking?.epoch!==running.epoch)){
      stop('Automatic tracking stopped. Select manual tracking or start again.',Boolean(running.remoteStream&&remote.stream!==running.remoteStream))
    }
  },[connected,identity,game.closed,game.paused,game.tracking?.revision,game.tracking?.epoch,game.tracking?.paused,remote.stream])

  async function prepareModel(modelFile=null){
    if(model.current)return model.current
    if(modelLoad.current)throw new Error('Model preparation already running')
    const abort=new AbortController();modelLoad.current=abort
    setModelStatus('loading');setModelMessage('Loading the local Qur’an engine…')
    try{
      const {prepareQuranStreaming}=await import('../../services/quranStreamingTracking')
      if(abort.signal.aborted)return
      const engine=await prepareQuranStreaming({signal:abort.signal,modelFile,rehearsal:localRehearsal,tier,strategy,onProgress:p=>{
        if(live.current&&!abort.signal.aborted)setModelMessage(p.stage==='model'?`Downloading local model · ${Math.round(p.fraction*100)}%`:'Preparing local recognition…')
      }})
      if(!live.current||abort.signal.aborted){void engine.dispose();return}
      model.current=engine;setModelStatus('ready');setModelMessage('Local model ready.');return engine
    }catch(error){if(live.current&&!abort.signal.aborted){setModelStatus('failed');setModelMessage('Local model unavailable. Retry or use manual tracking.')}throw error}
    finally{if(modelLoad.current===abort){modelLoad.current=null;if(live.current&&abort.signal.aborted)setModelStatus('idle')}}
  }
  function cancelPrepare(){modelLoad.current?.abort();setModelStatus('cancelling');setModelMessage('Cancelling model preparation…')}
  function stopMicTest(){
    const test=micTest.current;micTest.current=null
    if(test){clearInterval(test.timer);test.prepared.release()}
    if(live.current){setTesting(false);setLevel(null)}
  }
  async function testMic(){
    if(testing){stopMicTest();return}
    if(active)return
    let test
    try{
      const prepared=prepareParticipantMicrophone(deviceId,{cleanup})
      test={prepared,timer:null};micTest.current=test;setTesting(true)
      const stream=await prepared.stream
      if(micTest.current!==test){prepared.release();return}
      prepared.enable()
      if(prepared.usedDefault)setStatus('Preferred microphone unavailable; testing the default input.')
      setDevices(await listMicrophones())
      const node=prepared.context.createMediaStreamSource(stream),analyser=prepared.context.createAnalyser()
      analyser.fftSize=1024;node.connect(analyser)
      const mute=prepared.context.createGain();mute.gain.value=0;analyser.connect(mute);mute.connect(prepared.context.destination)
      const values=new Float32Array(analyser.fftSize)
      test.timer=setInterval(()=>{analyser.getFloatTimeDomainData(values);let sum=0;for(const v of values)sum+=v*v;setLevel(Math.max(-120,10*Math.log10(sum/values.length+1e-12)))},100)
      for(const track of stream.getAudioTracks())track.addEventListener('ended',()=>{if(micTest.current===test)stopMicTest()},{once:true})
    }catch{if(micTest.current===test)stopMicTest();setStatus('Microphone test unavailable. Check permissions and input connection.')}
  }
  function chooseTier(value){
    if(active||modelLoad.current)return
    model.current?.dispose();model.current=null;setModelStatus('idle');setModelMessage('')
    setTier(value);try{localStorage.setItem('dic-quran-tier-v1',value)}catch{}
  }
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
    if(!current.connected||current.busy||current.game.tracking.paused||control.current||(sourceFile&&!localRehearsal))return
    if(provider==='native'&&!localRehearsal)return
    if(current.remoteSelected&&!current.remoteStream){setStatus('Wait for the participant’s microphone to connect.');return}
    if((provider==='native'&&availability!=='available')||document.hidden||!navigator.onLine)return
    // Safeguard: one explicit activation per browser and passage; no remembered
    // permission or background auto-start, even with a granted microphone.
    const session=crypto.randomUUID()
    const running={session,identity:current.identity,epoch:current.game.tracking.revision+1,
      confirmed:false,inFlight:false,recognizer:null,dispatcher:null,remoteStream:current.remoteSelected?current.remoteStream:null}
    control.current=running
    stopMicTest()
    setFallbackInput(false);setActive(true);setStatus('Preparing voice tracking…')
    // Request microphone access in this gesture, concurrently with loading
    // cached model assets. No audio is processed until the engine is ready.
    if(provider==='quran'&&!sourceFile){
      try{running.prepared=running.remoteStream?prepareExternalRecitationStream(running.remoteStream):prepareParticipantMicrophone(deviceId,{cleanup});void navigator.storage?.persist?.().catch(()=>{})}
      catch{stop('Microphone unavailable. Use manual tracking.');return}
    }
    try{
      const isActive=()=>control.current===running&&live.current&&!document.hidden
      const onStop=message=>{if(control.current===running)stop(message,true)}
      const publishDiagnostic=event=>{
        if(live.current&&event?.kind==='pipeline'&&Number.isFinite(event.inputDb))setLevel(event.inputDb)
        if(live.current&&localRehearsal){try{onTrackingDiagnostic?.(event)}catch{}}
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
        interval:provider==='quran'?streamingMovementInterval(localRehearsal,current.game.earned):AUTO_INTERVAL,
        allowRelocalization:provider==='quran',
        send:async(position,state,diagnostic)=>{
          const now=latest.current
          running.inFlight=true
          try{return await now.action('track_position',{entry:now.game.current_id,slot:now.game.slot,
            tracking_revision:state.revision,mode:diagnostic?.relocalizedFrom===state.position?'auto_relocalize':'auto_move',position,session,
            ...(diagnostic?.relocalizedFrom===state.position?{relocalized_from:state.position}:{})})}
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
      if(provider==='quran'){
        await prepareModel()
        if(!isActive()||!model.current){running.prepared?.release();return}
      }
      running.recognizer=provider==='quran'?await model.current.open({passage:current.game.passage,isActive,onStop,onPosition,onPipeline:publishDiagnostic,sourceFile,preparedMicrophone:running.prepared,deviceId,rehearsal:localRehearsal,getPosition:()=>{const now=latest.current;return (now.game.rehearsal&&now.getLocalTracking?now.getLocalTracking():now.game.tracking).position}}):
        await openLocalArabicRecognition({isActive,onStop,onWords:words=>{
          const now=latest.current
          if(!isActive()||!now.game.passage||!now.game.tracking)return
          return onPosition(words&&alignRecitedWords(now.game.passage.lines,words,now.game.tracking.position))
        }})
      if(control.current!==running){running.recognizer.stop();return}
      if(running.prepared?.usedDefault)setFallbackInput(true)
      running.prepared=null;void listMicrophones().then(setDevices)
      // Request the microphone while the explicit button activation is fresh,
      // then acquire the authenticated writer. No result is sent before the grant.
      const now=latest.current
      if(now.identity!==running.identity||!now.connected||now.game.tracking.revision!==current.game.tracking.revision||(running.remoteStream&&now.remoteStream!==running.remoteStream)){
        stop('The passage changed. Start again or use manual tracking.');return
      }
      const ok=await now.action('track_position',trackingDetails(now.game,'start_auto',{session}))
      running.confirmed=ok===true
      if(control.current!==running){release(running);return}
      if(ok!==true){stop('Could not start automatic tracking. Manual tracking is available.');return}
      setStatus('Listening · participant may recite now')
    }catch{
      if(control.current===running)stop('Local microphone unavailable. Use manual tracking; no remote speech service will be used.',true)
    }
  }
  const remoteAutomatic=game.tracking?.mode==='automatic'&&!active
  function chooseSource(value){
    if(active||testing)return
    setSource(value)
    if(value==='participant'){setRemoteArmed(true);stopMicTest()}
    else{remote.stop?.();setRemoteArmed(false)}
  }
  return <section className="qr-auto-tracking" aria-label="Voice tracking">
    {!localRehearsal&&<div className="qr-voice-settings-grid">
      <label className="cc-field">Microphone source<select value={source} disabled={active||testing||remoteAutomatic} onChange={e=>chooseSource(e.target.value)}>
        <option value="host">Host / external microphone</option>
        <option value="participant">Participant’s own device</option>
      </select></label>
      {remoteSelected&&<div role="status" className="qr-voice-status">
        <strong>{remote.stream?'Participant microphone connected':'Participant microphone not connected'}</strong>
        <span>{remote.error||remote.status||'Ask the participant to enable their microphone.'}</span>
        {!active&&!remote.stream&&<button type="button" className="cc-button" onClick={()=>{if(remoteArmed)remote.retry?.();else setRemoteArmed(true)}}>Reconnect participant microphone</button>}
      </div>}
    </div>}
    <div className="qr-voice-control-row">
      <div className="qr-voice-status"><strong>{active&&modelStatus==='loading'?'Preparing voice tracking':active?'Voice tracking active':remoteAutomatic?'Voice tracking on another device':'Voice tracking off'}</strong>
        <span role="status">{status||modelMessage||'Manual following available'}</span>
        {active&&fallbackInput&&<small>Using system default microphone (preferred input unavailable)</small>}
        {(active||testing)&&<meter min="0" max="1" value={Number.isFinite(level)?Math.max(0,Math.min(1,(level+70)/70)):0} aria-label="Participant microphone level"/>}
      </div>
      {!active&&!remoteAutomatic&&<button className="cc-primary" type="button" disabled={busy||!connected||game.tracking.paused||modelStatus==='loading'||(remoteSelected&&!remote.stream)} onClick={()=>start('quran')}>Start voice tracking</button>}
      {(active||remoteAutomatic)&&<button type="button" className="cc-button" onClick={manual}>{active?'Pause voice tracking':'Take over manually'}</button>}
    </div>
    {modelStatus==='loading'&&<div role="status" className="qr-voice-preparing">{modelMessage}<button type="button" className="cc-button" onClick={()=>{cancelPrepare();stop('Preparation cancelled.')}}>Cancel</button></div>}
    <details className="qr-voice-settings"><summary>Microphone &amp; advanced settings</summary>
      <div className="qr-voice-settings-grid">
        <label className="cc-field">Host / external microphone<select value={deviceId} disabled={active||testing||remoteSelected} onChange={e=>{setDeviceId(e.target.value);rememberMicrophone(e.target.value)}}>
          <option value="">System default</option>{deviceId&&!devices.some(d=>d.id===deviceId)&&<option value={deviceId}>Previously selected input</option>}
          {devices.filter(d=>d.id).map(d=><option key={d.id} value={d.id}>{d.label}</option>)}</select></label>
        <button type="button" className="cc-button" disabled={active||remoteSelected} onClick={testMic}>{testing?'Stop microphone test':'Test participant microphone'}</button>
        <label className="cc-field">Recognition model<select value={tier} disabled={active||modelStatus==='loading'} onChange={e=>chooseTier(e.target.value)}><option value="lite">Standard · 25 MB</option><option value="full">Enhanced · 68 MB</option></select></label>
      </div>
      <label className="cc-check"><input type="checkbox" checked={cleanup} disabled={active||testing||remoteSelected} onChange={e=>{setCleanup(e.target.checked);try{localStorage.setItem('dic-mic-cleanup-v1',e.target.checked?'yes':'no')}catch{}}}/> Browser room-noise and echo reduction (optional)</label>
      <p>Use the participant’s close microphone or mixer feed, not the room speakers. Pause while judges intervene. Recognition runs locally on the host and never changes scores. With a participant-device microphone, audio travels directly to this host and is not stored. Model assets are verified and reused on this browser where storage permits.</p>
      {localRehearsal&&<p>The whole passage is searched; identical phrases may need more spoken context. Switch to manual immediately if the position is uncertain.</p>}
      {['idle','failed'].includes(modelStatus)&&<details><summary>Local model file (optional)</summary><p>Only needed when downloads are unavailable.</p><a href={modelUrl(tier)} target="_blank" rel="noreferrer">Download verified Tilawa model</a><label className="cc-field">Local model file<input type="file" accept=".onnx" disabled={active||!connected} onChange={e=>{const file=e.target.files?.[0];e.target.value='';if(file)void prepareModel(file).catch(()=>{})}}/></label></details>}
      {localRehearsal&&!active&&<details><summary>Test with a private recitation file</summary><p>Runs through the capture worklet and inference queue, not the physical microphone.</p><label className="cc-field">Choose recitation audio<input type="file" accept="audio/*,.wav,.mp3,.ogg" disabled={busy||!connected||game.tracking.paused} onChange={e=>{const file=e.target.files?.[0];e.target.value='';if(file)void start('quran',file)}}/></label></details>}
      {localRehearsal&&<details><summary>Alternative device speech recognition</summary>
        {!availability&&<button type="button" className="cc-button" disabled={checking||!connected} onClick={check}>Check local Arabic support</button>}
        {availability==='unsupported'&&<p role="status">Verified on-device Arabic recognition unavailable.</p>}
        {availability==='unavailable'&&<p role="status">Local Arabic language pack unavailable.</p>}
        {availability==='downloadable'&&<button type="button" className="cc-button" disabled={checking} onClick={install}>Install local Arabic pack</button>}
        {availability==='downloading'&&<button type="button" className="cc-button" disabled={checking} onClick={check}>Check pack again</button>}
        {availability==='available'&&!active&&<button className="cc-button" type="button" disabled={busy||!connected||game.tracking.paused} onClick={()=>start('native')}>Start experimental device recognition</button>}
      </details>}
    </details>
  </section>
}

// Preflight works before any contestant or passage is opened. It never
// initializes speech recognition, writes a tracking position or marks a score.
export function ParticipantMicPreflight(){
  const [devices,setDevices]=useState([]),[selected,setSelected]=useState(()=>preferredMicrophone()),[active,setActive]=useState(false),[level,setLevel]=useState(-120),[message,setMessage]=useState('')
  const run=useRef(null)
  function stop(){
    const r=run.current;run.current=null
    if(r){clearInterval(r.timer);r.prepared.release()}
    setActive(false);setLevel(-120)
  }
  useEffect(()=>{void listMicrophones().then(setDevices);const hidden=()=>{if(document.hidden)stop()};window.addEventListener('pagehide',stop);document.addEventListener('visibilitychange',hidden);return()=>{window.removeEventListener('pagehide',stop);document.removeEventListener('visibilitychange',hidden);const r=run.current;if(r){clearInterval(r.timer);r.prepared.release();run.current=null}}},[])
  async function test(){
    if(active){stop();return}
    let r
    try{
      const prepared=prepareParticipantMicrophone(selected,{cleanup:false});r={prepared,timer:null};run.current=r;setActive(true);setMessage('Waiting for microphone…')
      const stream=await prepared.stream
      if(run.current!==r){prepared.release();return}
      prepared.enable();setDevices(await listMicrophones());setMessage(prepared.usedDefault?'Preferred input unavailable; testing default.':'Participant microphone live · speak into the competition microphone.')
      const ctx=prepared.context,source=ctx.createMediaStreamSource(stream),meter=ctx.createAnalyser(),mute=ctx.createGain()
      meter.fftSize=1024;mute.gain.value=0;source.connect(meter);meter.connect(mute);mute.connect(ctx.destination)
      const buffer=new Float32Array(meter.fftSize)
      r.timer=setInterval(()=>{meter.getFloatTimeDomainData(buffer);let sum=0;for(const value of buffer)sum+=value*value;setLevel(Math.max(-120,10*Math.log10(sum/buffer.length+1e-12)))},100)
      for(const track of stream.getAudioTracks())track.addEventListener('ended',()=>{if(run.current===r)stop()},{once:true})
    }catch{if(run.current===r)stop();setMessage('Microphone test unavailable. Check Windows/browser microphone permission.')}
  }
  return <details className="qr-voice-settings" onToggle={e=>{if(!e.currentTarget.open&&run.current)stop()}}>
    <summary>Test participant microphone before competition</summary>
    <div className="qr-voice-settings-grid"><label className="cc-field">Participant microphone<select value={selected} disabled={active} onChange={e=>{setSelected(e.target.value);rememberMicrophone(e.target.value)}}>
      <option value="">System default</option>{selected&&!devices.some(d=>d.id===selected)&&<option value={selected}>Previously selected input</option>}
      {devices.filter(d=>d.id).map(d=><option key={d.id} value={d.id}>{d.label}</option>)}</select></label>
      <button type="button" className="cc-button" onClick={test}>{active?'Stop microphone test':'Test participant microphone'}</button></div>
    {active&&<meter min="0" max="1" value={Math.max(0,Math.min(1,(level+70)/70))} aria-label="Participant microphone level"/>}
    {message&&<p role="status">{message}</p>}
  </details>
}
