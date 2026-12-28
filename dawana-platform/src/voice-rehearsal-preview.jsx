import React,{useCallback,useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react'
import {createRoot} from 'react-dom/client'
import verifiedHafs from '../../backend/dic_competitions/hafs/verses.json'
import {VoiceRehearsal} from './components/competitions/VoiceRehearsal'
import {Passage} from './components/competitions/Recitation'
import {VoicePipelinePanel} from './components/competitions/VoicePipelinePanel'
import {createVoiceDiagnosticTrace} from './services/voiceDiagnosticTrace.js'
import {createWordMetrics} from './services/voiceWordMetrics'
import {initialVoicePipeline,reduceVoicePipeline,noteActualVoicePosition} from './services/voicePipelineDiagnostics'
import {PROTOCOL,MAX_AYAHS,MAX_WORDS,MAX_SAMPLES,indexVerifiedVerses,selectVerifiedPassage,
  rehearsalChannelName,previewProjectorToken,absolutePerformanceTime,snapshotPacket,parseSnapshot,
  ackPacket,createProjectorMetrics,p95} from './services/voiceRehearsalProjection'
import './components/competitions/competition.css'
import './components/competitions/competitionRedesign.css'
import './components/competitions/competitionArena.css'
import './components/competitions/recitation.css'

const source=indexVerifiedVerses(verifiedHafs)
const first={surah:1,start:1,end:7}
const signal=type=>({protocol:PROTOCOL,type})
const fmt=value=>Number.isFinite(value)?value.toFixed(0)+' ms':'—'
const selectionKey=value=>value.surah+':'+value.start+'-'+value.end
const titleFor=surah=>surah===1?'Al-Fātiḥah':surah===112?'Al-Ikhlāṣ':'Surah '+surah

export function ProjectorDisplay({snapshot,connected,onFullscreen,fullscreen=false}){
  const game=snapshot&&{id:'local-projector-preview',current_id:'local-rehearsal',slot:0,
    question_number:1,question_total:1,current:{name:titleFor(snapshot.selection.surah)},
    passage:snapshot.passage,tracking:snapshot.tracking}
  return <main className="qr-voice-projector" aria-label="Local microphone rehearsal projector">
    <header><h1>DIC’26 · Qur’an rehearsal</h1><p>{connected&&game?
      <>{game.passage.start} – {game.passage.end} · {game.tracking.paused?'Paused':game.tracking.mode==='automatic'?'Automatic following':'Manual following'}</>
      :'Waiting for the local rehearsal host…'}</p></header>
    {connected&&game?<Passage game={game} publicView/>:<section className="qr-projector-wait" role="status">Open microphone rehearsal on the same laptop.</section>}
    <footer><small>Private rehearsal display · No official competition connection</small>
      <button className="cc-button" type="button" aria-pressed={fullscreen} onClick={onFullscreen}>{fullscreen?'Exit fullscreen':'Fullscreen'}</button></footer>
  </main>
}

function Projector({token}){
  const [snapshot,setSnapshot]=useState(null)
  const [connected,setConnected]=useState(false)
  const [fullscreen,setFullscreen]=useState(false)
  const channelRef=useRef(null),lastSequence=useRef(0),lastSeen=useRef(0)
  const receivedAt=useRef(null)
  useEffect(()=>{
    const name=rehearsalChannelName(token)
    if(!name||!globalThis.BroadcastChannel)return
    const channel=new BroadcastChannel(name)
    channelRef.current=channel
    let hasSnapshot=false
    channel.onmessage=event=>{
      const data=event.data
      if(data?.protocol!==PROTOCOL)return
      if(data.type==='close'||data.type==='standby'){
        hasSnapshot=false;setSnapshot(null);setConnected(data.type==='standby');lastSeen.current=Date.now();return
      }
      if(data.type==='ping'){lastSeen.current=Date.now();return}
      const received=absolutePerformanceTime()
      const parsed=parseSnapshot(data,source,lastSequence.current)
      if(!parsed)return
      lastSeen.current=Date.now();lastSequence.current=parsed.sequence
      receivedAt.current={sequence:parsed.sequence,time:received}
      hasSnapshot=true;setConnected(true);setSnapshot(parsed)
    }
    const hello=()=>channel.postMessage(signal('hello'))
    const visible=()=>{if(!document.hidden)hello()}
    document.addEventListener('visibilitychange',visible)
    hello()
    const timer=setInterval(()=>{
      if(Date.now()-lastSeen.current>10000){hasSnapshot=false;setConnected(false);setSnapshot(null)}
      if(!hasSnapshot&&!document.hidden)hello()
    },2000)
    return()=>{clearInterval(timer);document.removeEventListener('visibilitychange',visible);channelRef.current=null;channel.close()}
  },[token])
  // The acknowledgement is emitted after React commits the new word, then
  // two animation frames: a real browser paint opportunity, not a timer guess.
  useLayoutEffect(()=>{
    if(!snapshot||document.hidden)return
    const observed=receivedAt.current
    if(observed?.sequence!==snapshot.sequence||!Number.isFinite(observed.time))return
    let second=0
    const firstFrame=requestAnimationFrame(()=>{
      second=requestAnimationFrame(()=>{
        if(document.hidden||!channelRef.current)return
        const ack=ackPacket(snapshot.sequence,observed.time,absolutePerformanceTime())
        if(ack)channelRef.current.postMessage(ack)
      })
    })
    return()=>{cancelAnimationFrame(firstFrame);if(second)cancelAnimationFrame(second)}
  },[snapshot])
  useEffect(()=>{
    const sync=()=>setFullscreen(Boolean(document.fullscreenElement))
    document.addEventListener('fullscreenchange',sync)
    return()=>document.removeEventListener('fullscreenchange',sync)
  },[])
  async function toggleFullscreen(){
    try{
      if(document.fullscreenElement)await document.exitFullscreen()
      else await document.documentElement.requestFullscreen()
    }catch{ /* F11 remains available on the Windows display. */ }
  }
  return <ProjectorDisplay snapshot={snapshot} connected={connected} fullscreen={fullscreen} onFullscreen={toggleFullscreen}/>
}

function Preview(){
  const [draft,setDraft]=useState(first)
  const [selection,setSelection]=useState(first)
  const [generation,setGeneration]=useState(0)
  const [expectedWord,setExpectedWord]=useState('')
  const [observation,setObservation]=useState({correct:0,total:0,last:null})
  const [rangeError,setRangeError]=useState('')
  const [open,setOpen]=useState(true)
  const [projectorStatus,setProjectorStatus]=useState('Not opened')
  const [metrics,setMetrics]=useState(()=>createProjectorMetrics().summary())
  const [recognition,setRecognition]=useState({count:0,p95:null})
  const [heap,setHeap]=useState(null)
  const [wordStats,setWordStats]=useState(null)
  const wordMetrics=useRef(createWordMetrics())
  const trace=useRef(createVoiceDiagnosticTrace()),[recordTrace,setRecordTrace]=useState(false),[traceReady,setTraceReady]=useState(false)
  const passage=useMemo(()=>selectVerifiedPassage(source,selection),[selection])
  const bridge=useRef(null),metricsRef=useRef(null),diagnostics=useRef([]),latestDiagnostic=useRef(null)
  const latestSnapshot=useRef(null)
  const pipelineRef=useRef(initialVoicePipeline())
  const wordCountRef=useRef(0)
  if(!metricsRef.current)metricsRef.current=createProjectorMetrics()
  wordCountRef.current=passage?.lines.reduce((sum,row)=>sum+row.length,0)??0

  function refreshMetrics(){setMetrics(metricsRef.current.summary(absolutePerformanceTime()))}
  function emitSnapshot(force=false){
    const b=bridge.current,latest=latestSnapshot.current
    if(!b?.ready)return
    if(!latest){b.lastKey=null;b.channel.postMessage(signal('standby'));return}
    const key=JSON.stringify([latest.selection,latest.tracking.position,latest.tracking.paused,latest.tracking.mode])
    if(!force&&b.lastKey===key)return
    const previousKey=b.lastKey
    b.lastKey=key
    const packet=snapshotPacket({...latest,sequence:++b.sequence,sentAt:absolutePerformanceTime()})
    if(!packet)return
    const diagnostic=latestDiagnostic.current
    // Associate evidence with the ACTUAL accepted movement only. Do not
    // attach a stale diagnostic to a manual move, passage change or refresh.
    const matching=!force&&key!==previousKey&&diagnostic?.position===packet.position&&
      packet.mode==='automatic'&&Number.isFinite(diagnostic.callbackAt)&&
      packet.sentAt>=diagnostic.callbackAt&&packet.sentAt-diagnostic.callbackAt<3000?diagnostic:null
    if(!force)latestDiagnostic.current=null
    metricsRef.current.sent(packet,matching)
    b.channel.postMessage(packet)
    trace.current.add({kind:'projector-send',sequence:packet.sequence,position:packet.position})
  }

  const onTrackingChange=useCallback(tracking=>{
    if(!passage)return
    const previousPosition=latestSnapshot.current?.tracking.position
    const wordCount=passage.lines.reduce((total,row)=>total+row.length,0)
    if(Number.isInteger(previousPosition)&&previousPosition!==tracking.position){
      pipelineRef.current=noteActualVoicePosition(pipelineRef.current,tracking,Date.now(),wordCount,previousPosition)
    }
    latestSnapshot.current={selection,tracking,wordCount}
    if(tracking.mode==='automatic'&&previousPosition!==tracking.position){
      const position=tracking.position, at=absolutePerformanceTime(), tracker=wordMetrics.current
      // Capture actual committed host frames, not every acoustic candidate.
      requestAnimationFrame(()=>{if(latestSnapshot.current?.tracking.position===position){tracker.paint(position,at,absolutePerformanceTime());trace.current.add({kind:'host-paint',position})}})
    }
    emitSnapshot()
  },[selection,passage])
  const onTrackingDiagnostic=useCallback(event=>{
    trace.current.add(event)
    if(event?.kind==='candidate'){wordMetrics.current.candidate(event);return}
    if(event?.kind==='pipeline'){
      if(event.reset===true)wordMetrics.current=createWordMetrics()
      pipelineRef.current=reduceVoicePipeline(pipelineRef.current,event,Date.now(),wordCountRef.current)
      return
    }
    if(event?.kind!=='recognition'||!Number.isInteger(event.position)||
       !Number.isFinite(event.recognitionMs)||event.recognitionMs<0||event.recognitionMs>30000)return
    diagnostics.current.push(event.recognitionMs)
    if(diagnostics.current.length>MAX_SAMPLES)diagnostics.current.shift()
    if(Number.isFinite(event.audioEventAt)&&Number.isFinite(event.callbackAt)){
      latestDiagnostic.current={position:event.position,audioEventAt:event.audioEventAt,callbackAt:event.callbackAt}
    }
  },[])
  function clearMetrics(){
    metricsRef.current.clear();wordMetrics.current=createWordMetrics();setWordStats(null);diagnostics.current=[];latestDiagnostic.current=null
    setRecognition({count:0,p95:null});setObservation({correct:0,total:0,last:null});refreshMetrics()
  }
  function applyRange(next=draft){
    if(!selectVerifiedPassage(source,next)){
      setRangeError('Choose a valid range in one surah, no more than '+MAX_AYAHS+' āyāt or '+MAX_WORDS+' words.')
      return
    }
    setRangeError('');latestDiagnostic.current=null;pipelineRef.current=initialVoicePipeline()
    if(recordTrace){trace.current.start(next);setTraceReady(true)}
    latestSnapshot.current=null
    if(bridge.current?.ready){bridge.current.lastKey=null;bridge.current.channel.postMessage(signal('standby'))}
    setSelection({...next});setDraft({...next});setGeneration(value=>value+1);setExpectedWord('');setOpen(true)
  }
  function stopRehearsal(){
    latestDiagnostic.current=null;latestSnapshot.current=null;pipelineRef.current=initialVoicePipeline();setOpen(false)
    if(bridge.current?.ready){bridge.current.lastKey=null;bridge.current.channel.postMessage(signal('standby'))}
  }
  function recordObserver(){
    const current=latestSnapshot.current,expected=Number(expectedWord)
    if(!current||expectedWord===''||!Number.isInteger(expected)||expected<0||expected>=current.wordCount)return
    const actual=current.tracking.position
    trace.current.add({kind:'observer',expected,actual})
    setObservation(value=>({correct:value.correct+(actual===expected?1:0),total:value.total+1,last:{expected,actual}}))
    // Never move the highlight, publish the observer's selection, or create a score.
  }

  function openProjector(){
    if(!globalThis.BroadcastChannel||!globalThis.crypto?.randomUUID){
      setProjectorStatus('Local projector requires a current browser with BroadcastChannel. Manual rehearsal still works.');return
    }
    if(bridge.current?.popup&&!bridge.current.popup.closed){bridge.current.popup.focus();return}
    if(bridge.current){bridge.current.channel.close();bridge.current=null}
    const token=crypto.randomUUID(),channel=new BroadcastChannel(rehearsalChannelName(token))
    const b={channel,sequence:0,ready:false,lastKey:null,popup:null}
    bridge.current=b
    channel.onmessage=event=>{
      if(bridge.current!==b||event.data?.protocol!==PROTOCOL)return
      if(event.data.type==='hello'){
        b.ready=true;setProjectorStatus('Connected · same laptop');emitSnapshot(true)
      }else if(event.data.type==='ack'){
        if(metricsRef.current.ack(event.data,absolutePerformanceTime()))trace.current.add({kind:'projector-ack',sequence:event.data.sequence,...metricsRef.current.summary().latest})
      }
    }
    const url=new URL(window.location.href)
    url.search='';url.hash='projector='+token
    const popup=window.open(url.href,'_blank','popup')
    if(!popup){channel.close();bridge.current=null;setProjectorStatus('Popup blocked. Allow this preview to open a projector window, then try again.');return}
    b.popup=popup
    try{popup.opener=null}catch{/* BroadcastChannel does not use opener. */}
    setProjectorStatus('Opening projector… move its window to the extended screen.')
  }
  useEffect(()=>{
    function housekeeping(){
      const b=bridge.current
      if(b?.popup?.closed){b.channel.close();bridge.current=null;setProjectorStatus('Projector closed')}
      else if(b)b.channel.postMessage(signal('ping'))
      refreshMetrics()
      setWordStats(wordMetrics.current.summary())
      setRecognition({count:diagnostics.current.length,p95:p95(diagnostics.current)})
      const raw=globalThis.performance?.memory?.usedJSHeapSize
      setHeap(Number.isFinite(raw)&&raw>=0?raw/(1024*1024):null)
    }
    housekeeping()
    const timer=setInterval(housekeeping,2000)
    return()=>{clearInterval(timer);const b=bridge.current;if(b){b.channel.postMessage(signal('close'));b.channel.close();bridge.current=null}}
  },[])
  const ayahCount=source.get(draft.surah)?.length??0
  return <main className="cc-centre qr-voice-preview">
    <header className="qr-preview-header"><h1>DIC’26 · Voice rehearsal</h1><p>Local-only. Nothing connects to DAWANA registration, official judging or competition records.</p></header>
    <section className="cc-card qr-desk" aria-label="Private rehearsal controls">
      <h2>Choose a rehearsal passage</h2>
      <form className="cc-fields" onSubmit={event=>{event.preventDefault();applyRange()}}>
        <label className="cc-field">Surah<select value={draft.surah} onChange={event=>setDraft({surah:Number(event.target.value),start:1,end:Math.min(7,source.get(Number(event.target.value))?.length??1)})}>
          {[...source.keys()].map(surah=><option key={surah} value={surah}>{surah} · {titleFor(surah)}</option>)}
        </select></label>
        <label className="cc-field">First āyah<input type="number" min="1" max={ayahCount} step="1" value={draft.start} required onChange={event=>setDraft(value=>({...value,start:Number(event.target.value)}))}/></label>
        <label className="cc-field">Last āyah<input type="number" min={draft.start||1} max={Math.min(ayahCount,draft.start+MAX_AYAHS-1)} step="1" value={draft.end} required onChange={event=>setDraft(value=>({...value,end:Number(event.target.value)}))}/></label>
        <button type="submit" className="cc-primary">Open passage</button>
      </form>
      <div className="cc-actions"><button type="button" className="cc-button" onClick={()=>applyRange(first)}>Al-Fātiḥah</button>
        <button type="button" className="cc-button" onClick={()=>applyRange({surah:112,start:1,end:4})}>Al-Ikhlāṣ</button></div>
      {rangeError&&<p role="alert">{rangeError}</p>}
      <p>Range stays within one surah; up to {MAX_AYAHS} āyāt and {MAX_WORDS} verified words. Selecting another passage stops the microphone.</p>
      <div className="qr-rehearsal-heading"><div><h2>Independent rehearsal projector</h2><p role="status">{projectorStatus}</p></div>
        <button type="button" className="cc-primary" onClick={openProjector}>Open local projector</button></div>
      <details><summary>Projector setup</summary><p>On Windows, use Win + P → Extend. Move the separate projector window to the extended screen, then choose Fullscreen. Both windows use this browser profile.</p></details>
    </section>
    {open&&passage?<div className="qr-preview-live-grid">
      <VoiceRehearsal key={selectionKey(selection)+':'+generation} initialPassage={passage} onClose={stopRehearsal}
        onTrackingChange={onTrackingChange} onTrackingDiagnostic={onTrackingDiagnostic}/>
      <VoicePipelinePanel key={'diagnostics:'+selectionKey(selection)+':'+generation} pipelineRef={pipelineRef} passage={passage}/>
    </div>:<button className="cc-primary" type="button" onClick={()=>setOpen(true)}>Open rehearsal again</button>}
    <details className="cc-card qr-desk qr-preview-metrics">
      <summary>Private diagnostics · {metrics.count} painted updates</summary>
      <p>Measured on this laptop only. Paint means the next rendered-frame opportunity, not physical screen or microphone onset.</p>
      <div className="qr-preview-metric-grid">
        <div><small>Transport p95</small><strong>{fmt(metrics.p95.transport)}</strong></div>
        <div><small>Receive → paint p95</small><strong>{fmt(metrics.p95.paint)}</strong></div>
        <div><small>Send → paint p95</small><strong>{fmt(metrics.p95.delivery)}</strong></div>
        <div><small>ACK round trip p95</small><strong>{fmt(metrics.p95.roundTrip)}</strong></div>
        <div><small>Recognition callback p95</small><strong>{fmt(recognition.p95)}</strong></div>
        <div><small>Audio evidence → paint p95</small><strong>{fmt(metrics.p95.audioToPaint)}</strong></div>
      </div>
      {wordStats&&<><div className="qr-preview-metric-grid">
        <div><small>Evidence → host frame p95</small><strong>{fmt(wordStats.hostP95)}</strong></div>
        <div><small>Host update interval p95</small><strong>{fmt(wordStats.gapP95)}</strong></div>
        <div><small>Recognised positions / painted</small><strong>{wordStats.recognised} / {wordStats.painted}</strong></div>
        <div><small>Forward word gaps</small><strong>{wordStats.skipped}</strong></div>
        <div><small>Update gaps over 1 second</small><strong>{wordStats.stalls}</strong></div>
        <div><small>Longest update gap</small><strong>{fmt(wordStats.longestGap)}</strong></div>
      </div><p>Update gaps can include intentional pauses or long vowels. Recognition timestamps are acoustic evidence timestamps, not human-marked word onset. Use observer checks for accuracy.</p></>}
      <p>{metrics.count} retained paint samples · {metrics.pending} pending · {metrics.missed} expired/invalid · {recognition.count} recognition samples · {metrics.audioCount} matched audio-to-paint samples.</p>
      <p>Browser JS heap: {heap==null?'Unavailable in this browser':heap.toFixed(1)+' MB'} (not total RAM or CPU). Check Chrome Task Manager (Shift + Esc) or Windows Task Manager for actual process CPU and memory.</p>
      {open&&passage&&<section className="qr-observer-check"><h3>Optional observer word check</h3>
        <p>An observer can choose the word the reciter is actually saying, then compare it with the current highlight. This does not move the passage or produce a competition score.</p>
        <label className="cc-field">Observed canonical word<select value={expectedWord} onChange={event=>setExpectedWord(event.target.value)}>
          <option value="">Choose observed word</option>{passage.lines.flat().map((word,index)=><option key={index} value={index}>{index+1} · {word}</option>)}
        </select></label>
        <button className="cc-button" type="button" disabled={expectedWord===''} onClick={recordObserver}>Record comparison</button>
        <p role="status">{observation.correct}/{observation.total} observer checks matched{observation.last?' · Last expected '+(observation.last.expected+1)+', highlighted '+(observation.last.actual+1):''}. These are sampled human observations, not automatic physical accuracy.</p>
      </section>}
      <section className="qr-observer-check">
        <h3>Optional diagnostic export</h3>
        <p>Record numeric capture, recognition, position and projector events locally. No microphone recording, transcript, account or device identifier is included. Share the file only if you choose.</p>
        <button className="cc-button" type="button" onClick={()=>{if(recordTrace){trace.current.stop();setRecordTrace(false)}else{trace.current.start(selection);setRecordTrace(true);setTraceReady(true)}}}>{recordTrace?'Stop recording diagnostics':'Record diagnostics'}</button>
        {recordTrace&&<div className="cc-actions">{['repeat','rewind','pause','resume','restart','noise'].map(marker=><button className="cc-button" type="button" key={marker} onClick={()=>trace.current.add({kind:'marker',marker})}>Mark {marker}</button>)}</div>}
        <button className="cc-button" type="button" disabled={!traceReady} onClick={()=>{
          const blob=new Blob([JSON.stringify(trace.current.snapshot(),null,2)],{type:'application/json'}),url=URL.createObjectURL(blob)
          const a=document.createElement('a');a.href=url;a.download='dic-voice-diagnostics.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),30000)
        }}>Download diagnostics</button>
        <button className="cc-button" type="button" disabled={!traceReady} onClick={()=>{trace.current.clear();setRecordTrace(false);setTraceReady(false)}}>Clear diagnostics</button>
      </section>
      <button type="button" className="cc-button" onClick={clearMetrics}>Reset latency measurements</button>
    </details>
  </main>
}

if(typeof document!=='undefined'&&document.getElementById('root')){
  const token=previewProjectorToken(window.location.hash)
  createRoot(document.getElementById('root')).render(token!==null?<Projector token={token}/>:<Preview/>)
}
