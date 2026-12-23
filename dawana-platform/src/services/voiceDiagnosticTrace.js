// Rehearsal-only, explicit opt-in, bounded in RAM. Exports numeric pipeline
// and verified canonical coordinates; no PCM, phonemes, transcripts, IDs,
// device names, URLs, session tokens, scores or browser identifiers.
const LIMIT=12000
const kinds=new Set(['pipeline','alignment','acoustics','candidate','recognition','host-paint','projector-send','projector-ack','observer','marker'])
const numbers=['eventMs','position','epoch','confidence','per','recognitionMs','inputDb','received','processed','queued','dropped','sampleRate','runtimeThreads','accepted','rejected','relocations','inferenceMs','alignmentMs','phones','boundaries','phoneConfidence','sequence','delivery','transport','paint','audioToPaint','expected','actual','capturedMs']
const strings={
  source:['mic','file','sdk','sequential','relocated','localised'],
  engineStatus:['starting','processing','listening','stalled','stopped','error'],
  micStatus:['requesting','live','muted','stopped','error','file-test'],
  reason:['accepted','unchanged','stale-audio','uncertain-relocation','lost','hold','acquiring','ambiguous','span-hold','low-confidence','high-per','outside-passage','position-jump','writer-not-ready','deferred','write-rejected','audio-overrun','microphone-ended','microphone-muted','capture-stalled','inference-error','off','other'],
  marker:['repeat','rewind','pause','resume','restart','noise']
}
export function createVoiceDiagnosticTrace(clock=()=>performance.now()){
  let started=null,enabled=false,entries=[],discarded=0,range=null
  return {
    start(selection){started=clock();enabled=true;entries=[];discarded=0;range={surah:selection.surah,start:selection.start,end:selection.end}},
    stop(){enabled=false},
    add(event){
      if(!enabled||!kinds.has(event?.kind))return
      const entry={kind:event.kind,t:Math.round(Math.max(0,clock()-started))}
      for(const k of numbers)if(Number.isFinite(event[k])&&Math.abs(event[k])<=1e8)entry[k]=Math.round(event[k]*1000)/1000
      for(const [k,values] of Object.entries(strings))if(values.includes(event[k]))entry[k]=event[k]
      if(typeof event.candidate==='string'&&/^\d{1,3}:\d{1,3}:\d{1,3}$/.test(event.candidate))entry.candidate=event.candidate
      if(typeof event.defaultInput==='boolean')entry.defaultInput=event.defaultInput
      if(entries.length>=LIMIT){entries.shift();discarded++}
      entries.push(entry)
    },
    snapshot(){return {schema:1,range,recording:enabled,discarded,events:entries.map(e=>({...e}))}},
    clear(){enabled=false;entries=[];range=null;discarded=0}
  }
}
