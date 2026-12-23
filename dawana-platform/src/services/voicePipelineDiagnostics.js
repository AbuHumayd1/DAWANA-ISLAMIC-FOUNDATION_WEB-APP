// Private, memory-only telemetry for the standalone rehearsal host. The
// projector protocol never imports this module. Do not retain raw speech,
// model output, arbitrary error messages, or any personal information.
const MAX_COUNTER=10000000
const MIC_STATUS={
  requesting:'Requesting microphone',live:'Live microphone',muted:'Microphone muted',
  stopped:'Microphone stopped',error:'Microphone error','file-test':'Local audio file test'
}
const ENGINE_STATUS={
  starting:'Starting recognition',processing:'Processing audio',listening:'Listening',
  stalled:'Recognition stalled',stopped:'Recognition stopped',error:'Recognition error'
}
const REASON_LABELS={
  acquiring:'Acquiring a reliable position',ambiguous:'Ambiguous word match',lost:'Position lost',
  hold:'Position held','span-hold':'Waiting for a clearer phrase','low-confidence':'Low confidence',
  'high-per':'Phoneme error rate too high','outside-passage':'Candidate outside passage',
  'position-jump':'Position jump rejected','uncertain-relocation':'Waiting for a unique repeated phrase','stale-audio':'Stale audio rejected',
  unchanged:'Same word; no movement','writer-not-ready':'Tracking writer not ready',
  deferred:'Update deferred','write-rejected':'Tracking update rejected',
  'audio-overrun':'Audio input queue overrun','microphone-ended':'Microphone disconnected',
  'microphone-muted':'Microphone muted','capture-stalled':'Microphone capture stalled',
  'inference-error':'Recognition processing error',accepted:'Position accepted',off:'Automatic following off',
  other:'Other or unclassified reason'
}
const counters=['received','processed','queued','dropped','recognitionEvents','accepted','rejected','relocations']
const monotonic=counters.filter(key=>key!=='queued')
const isCounter=value=>Number.isSafeInteger(value)&&value>=0&&value<=MAX_COUNTER
const probability=value=>typeof value==='number'&&Number.isFinite(value)&&value>=0&&value<=1
const own=(object,key)=>Object.prototype.hasOwnProperty.call(object,key)
function known(value,values){return value===null?null:typeof value==='string'&&own(values,value)?value:'unknown'}
function reason(value){return value===null?null:typeof value==='string'&&own(REASON_LABELS,value)?value:'other'}
function canonical(value){
  if(value===null)return null
  if(typeof value!=='string'||!/^\d{1,3}:\d{1,3}:\d{1,3}$/.test(value))return undefined
  const [surah,ayah,word]=value.split(':').map(Number)
  return surah>=1&&surah<=114&&ayah>=1&&ayah<=286&&word>=0&&word<=400?
    [surah,ayah,word].join(':'):undefined
}
const validTime=(value,now)=>Number.isFinite(value)&&value>=0&&value<=now+5000&&value>=now-24*60*60*1000

export function initialVoicePipeline(){
  return {micStatus:null,engineStatus:null,inputDb:null,source:null,sampleRate:null,runtimeThreads:null,
    received:null,processed:null,queued:null,dropped:null,recognitionEvents:null,
    accepted:null,rejected:null,relocations:null,latestCandidate:null,confidence:null,per:null,
    position:null,reason:null,lastRejectedReason:null,lastUpdateAt:null,
    lastEventAt:null,lastInputAt:null,lastProcessedAt:null,
    actualPosition:null,actualUpdateAt:null,observedRejections:{},rejectionReasons:null}
}

export function reduceVoicePipeline(previous,event,now=Date.now(),wordCount=400){
  if(event?.kind!=='pipeline'||!Number.isFinite(now))return previous
  const base=event.reset===true?initialVoicePipeline():previous
  const next={...base,lastEventAt:now}
  // Use cumulative supplied counters, never derive a success from incomplete
  // telemetry. Decreasing totals are stale unless the producer explicitly resets.
  for(const key of counters){
    const value=event[key]
    if(isCounter(value)&&(!monotonic.includes(key)||base[key]===null||value>=base[key]))next[key]=value
  }
  if(next.received!==base.received&&next.received>0)next.lastInputAt=now
  if(next.processed!==base.processed&&next.processed>0)next.lastProcessedAt=now
  for(const [key,values] of [['micStatus',MIC_STATUS],['engineStatus',ENGINE_STATUS]]){
    if(own(event,key))next[key]=known(event[key],values)
  }
  if(own(event,'source')&&['mic','file',null].includes(event.source))next.source=event.source
  if(own(event,'inputDb')&&(event.inputDb===null||Number.isFinite(event.inputDb)&&event.inputDb>=-160&&event.inputDb<=0))next.inputDb=event.inputDb
  if(own(event,'sampleRate')&&(event.sampleRate===null||Number.isInteger(event.sampleRate)&&event.sampleRate>=8000&&event.sampleRate<=384000))next.sampleRate=event.sampleRate
  if([1,2].includes(event.runtimeThreads))next.runtimeThreads=event.runtimeThreads
  for(const key of ['confidence','per'])if(own(event,key)&&(event[key]===null||probability(event[key])))next[key]=event[key]
  if(own(event,'latestCandidate')){
    const value=canonical(event.latestCandidate)
    if(value!==undefined)next.latestCandidate=value
  }
  if(own(event,'position')&&(event.position===null||Number.isInteger(event.position)&&event.position>=0&&event.position<Math.min(wordCount,400)))next.position=event.position
  if(own(event,'reason'))next.reason=reason(event.reason)
  if(own(event,'lastUpdateAt')&&(event.lastUpdateAt===null||validTime(event.lastUpdateAt,now)))next.lastUpdateAt=event.lastUpdateAt
  if(next.rejected!==base.rejected&&next.rejected>0){
    const label=next.reason&&next.reason!=='accepted'&&next.reason!=='off'?next.reason:'other'
    next.lastRejectedReason=label
    // This is deliberately a count of *observed reports*, not an invented
    // breakdown of every rejection between throttled producer snapshots.
    next.observedRejections={...base.observedRejections,[label]:Math.min(MAX_COUNTER,(base.observedRejections[label]??0)+1)}
  }
  if(event.rejectionReasons&&typeof event.rejectionReasons==='object'&&!Array.isArray(event.rejectionReasons)){
    const bounded={}
    // Iterate finite known keys, not attacker-supplied long strings or maps.
    for(const key of Object.keys(REASON_LABELS))if(own(event.rejectionReasons,key)&&isCounter(event.rejectionReasons[key]))bounded[key]=event.rejectionReasons[key]
    next.rejectionReasons=bounded
  }
  return next
}

export function noteActualVoicePosition(previous,tracking,now=Date.now(),wordCount=400,priorPosition=previous.actualPosition){
  if(tracking?.mode!=='automatic'||!Number.isInteger(tracking.position)||tracking.position<0||
     tracking.position>=Math.min(wordCount,400)||!Number.isFinite(now)||priorPosition===tracking.position)return previous
  return {...previous,actualPosition:tracking.position,actualUpdateAt:now}
}

export function canonicalHighlight(passage,index){
  const count=passage?.lines?.reduce((sum,line)=>sum+line.length,0)
  if(!Array.isArray(passage?.ayah_starts)||!Number.isInteger(count)||!Number.isInteger(index)||index<0||index>=count)return null
  let found=null
  for(const [offset,ref] of passage.ayah_starts){
    if(offset>index)break
    if(Number.isInteger(offset)&&typeof ref==='string'&&/^\d{1,3}:\d{1,3}$/.test(ref))found={ref,word:index-offset+1,position:index+1,total:count}
  }
  return found
}
export const voiceMicLabel=value=>MIC_STATUS[value]??(value==='unknown'?'Unrecognised microphone status':'Not reported')
export const voiceEngineLabel=value=>ENGINE_STATUS[value]??(value==='unknown'?'Unrecognised engine status':'Not reported')
export const voiceReasonLabel=value=>REASON_LABELS[value]??'Not reported'

