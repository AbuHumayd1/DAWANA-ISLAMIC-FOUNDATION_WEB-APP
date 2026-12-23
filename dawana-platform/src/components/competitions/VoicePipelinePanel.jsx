import {useEffect,useState} from 'react'
import {canonicalHighlight,voiceMicLabel,voiceEngineLabel,voiceReasonLabel} from '../../services/voicePipelineDiagnostics'

const numeric=value=>Number.isFinite(value)?String(value):'—'
const percentage=value=>Number.isFinite(value)?(value*100).toFixed(1)+'%':'—'
function elapsed(value,now){
  if(!Number.isFinite(value))return 'Not yet'
  const seconds=Math.max(0,(now-value)/1000)
  return (seconds<60?seconds.toFixed(1)+' s':(seconds/60).toFixed(1)+' min')+' ago'
}
function timestamp(value,now){
  return Number.isFinite(value)?new Date(value).toLocaleTimeString()+' · '+elapsed(value,now):'Not yet'
}

export function VoicePipelinePanel({pipelineRef,passage}){
  const [sample,setSample]=useState(()=>({value:pipelineRef.current,now:Date.now()}))
  // Only this compact panel refreshes at 4Hz. Audio input/matching callbacks
  // mutate the ref, not the whole rehearsal/recitation/projector React tree.
  useEffect(()=>{
    const update=()=>setSample({value:pipelineRef.current,now:Date.now()})
    update()
    const timer=setInterval(update,250)
    return()=>clearInterval(timer)
  },[pipelineRef,passage])
  const {value:s,now}=sample
  const actual=canonicalHighlight(passage,s.actualPosition)
  const candidatePosition=canonicalHighlight(passage,s.position)
  const active=['requesting','live','muted','file-test'].includes(s.micStatus)||['starting','processing','listening','stalled'].includes(s.engineStatus)
  const stale=active&&s.lastEventAt!==null&&now-s.lastEventAt>3000
  const level=Number.isFinite(s.inputDb)?Math.max(0,Math.min(1,(s.inputDb+80)/80)):0
  const breakdown=s.rejectionReasons??s.observedRejections
  const reasons=Object.entries(breakdown).filter(([,n])=>n>0).sort((a,b)=>b[1]-a[1])
  return <details className="cc-card qr-desk qr-pipeline-panel">
    <summary>Live microphone &amp; recognition diagnostics</summary>
    <p>Private to this host tab. Use these indicators while reciting to find which step stops. They are not competition scores.</p>
    {stale&&<p className="qr-pipeline-warning" role="status">No new pipeline report for {elapsed(s.lastEventAt,now).replace(' ago','')}. The displayed values may be stale. Check microphone and recognition status.</p>}
    <div className="qr-pipeline-status">
      <div><small>Microphone</small><strong>{voiceMicLabel(s.micStatus)}</strong></div>
      <div><small>Inference</small><strong>{voiceEngineLabel(s.engineStatus)}</strong></div>
      <div><small>Audio source</small><strong>{s.source==='mic'?'Microphone':s.source==='file'?'Private audio file':'Not reported'}</strong></div>
      <div><small>Input sample rate</small><strong>{Number.isFinite(s.sampleRate)?numeric(s.sampleRate)+' Hz':'—'}</strong></div>
      <div><small>Local inference threads</small><strong>{numeric(s.runtimeThreads)}</strong></div>
    </div>
    <section className="qr-pipeline-input" aria-label="Microphone input level">
      <div><strong>Input level</strong><span>{Number.isFinite(s.inputDb)?s.inputDb.toFixed(1)+' dBFS':'No level reported'}</span></div>
      <meter min="0" max="1" value={level} aria-label="Input audio level" />
      <small>Last received audio: {elapsed(s.lastInputAt,now)} · Last processed audio: {elapsed(s.lastProcessedAt,now)}</small>
    </section>
    <div className="qr-preview-metric-grid">
      <div><small>Received chunks</small><strong>{numeric(s.received)}</strong></div>
      <div><small>Processed chunks</small><strong>{numeric(s.processed)}</strong></div>
      <div><small>Queued chunks</small><strong>{numeric(s.queued)}</strong></div>
      <div><small>Dropped chunks</small><strong>{numeric(s.dropped)}</strong></div>
      <div><small>Recognition events</small><strong>{numeric(s.recognitionEvents)}</strong></div>
      <div><small>Accepted by engine</small><strong>{numeric(s.accepted)}</strong></div>
      <div><small>Rejected / held by engine</small><strong>{numeric(s.rejected)}</strong></div>
      <div><small>Passage re-localisations</small><strong>{numeric(s.relocations)}</strong></div>
      <div><small>Candidate confidence</small><strong>{percentage(s.confidence)}</strong></div>
      <div><small>Phoneme error rate (PER)</small><strong>{percentage(s.per)}</strong></div>
    </div>
    <div className="qr-pipeline-status">
      <div><small>Latest recognised canonical coordinate</small><strong>{s.latestCandidate??'—'}</strong>
        <small>{candidatePosition?'Current candidate: āyah '+candidatePosition.ref+' · word '+candidatePosition.word+' of āyah':'Candidate within passage not reported'} (no transcript)</small></div>
      <div><small>Actual accepted local highlight</small><strong>{actual?'Āyah '+actual.ref+' · word '+actual.word:'Not yet moved automatically'}</strong>
        <small>{actual?'Word '+actual.position+' / '+actual.total+' in selected passage':'Waiting for a verified automatic movement'}</small></div>
      <div><small>Latest engine reason</small><strong>{voiceReasonLabel(s.reason)}</strong></div>
      <div><small>Latest observed rejection</small><strong>{voiceReasonLabel(s.lastRejectedReason)}</strong></div>
      <div><small>Engine-confirmed update</small><strong>{timestamp(s.lastUpdateAt,now)}</strong></div>
      <div><small>Actual local automatic update</small><strong>{timestamp(s.actualUpdateAt,now)}</strong></div>
    </div>
    {reasons.length>0&&<div><h3>Rejection reasons</h3><small>{s.rejectionReasons?'Engine-reported cumulative counts':'Observed rejection reports only (sampled; not a total breakdown)'}</small>
      <ul className="qr-pipeline-reasons">{reasons.map(([code,count])=><li key={code}><span>{voiceReasonLabel(code)}</span><strong>{count}</strong></li>)}</ul></div>}
    <small>Latest pipeline report: {elapsed(s.lastEventAt,now)}. Recognition coordinates and numeric indicators stay in this tab; the projector receives only the accepted verified passage position.</small>
  </details>
}
