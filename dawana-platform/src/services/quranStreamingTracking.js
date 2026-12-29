import {prepareParticipantMicrophone} from './participantMicrophone.js'
import {verifiedReference,QURAN_MODELS,modelUrl,REFERENCE_SHA} from './recognitionAssets.js'
import referenceUrl from '@tilawa/core/assets/ref-v3.json?url'
import {holdOpening,verifiedPassageMap,evaluateStreamingPosition,captureRecognitionTiming} from './quranStreamingAlignment'
import {createVoiceCapturePump} from './voiceCapturePump.js'
import {recognitionThreads,retrySingleThread} from './voiceRecognitionRuntime.js'
import captureWorkletUrl from './voiceCaptureWorklet.js?url'

export const MODEL_SHA=QURAN_MODELS.lite.sha
export const MODEL_FILE=modelUrl('lite')
export {REFERENCE_SHA}
// Warm worker remains available during question transitions in one tab.
// Audio sessions still close immediately. Idle models are disposed after
// ten minutes; verified bytes remain in Cache Storage.
const warmSlots=new Map()
function lease(key,engine){
  let released=false
  return {open:opts=>released?Promise.reject(new Error('Recognition engine released')):engine.open(opts),dispose(){
    if(released)return;released=true;engine.stop();if(!engine.healthy()){engine.dispose();return}const prior=warmSlots.get(key);if(prior){clearTimeout(prior.timer);prior.engine.dispose()}
    const timer=setTimeout(()=>{if(warmSlots.get(key)?.engine===engine){warmSlots.delete(key);engine.dispose()}},600000)
    warmSlots.set(key,{engine,timer})
  }}
}
// Only invoked after the operator explicitly chooses to prepare the local model.
// The SDK checks the immutable model asset's hash before inference. The reference
// and ONNX runtime are packaged with this app; never download executable script
// from the model publisher. Disable optional reporting, telemetry and verifier.
export async function prepareQuranStreaming({signal,onProgress,modelFile,rehearsal=false,tier='lite',strategy='aligner',singleThread=false}={}){
  if(!isSecureContext||!crypto.subtle||!window.AudioContext||!window.AudioWorkletNode)throw new Error('This browser cannot safely run local microphone tracking.')
  const key=JSON.stringify([rehearsal,tier,strategy])
  const threads=recognitionThreads({rehearsal,singleThread})
  // Keep at most one idle initialized model; tier changes never retain
  // both 25 MB and 68 MB models/WASM sessions on a low-memory laptop.
  for(const [other,value] of warmSlots)if(other!==key){clearTimeout(value.timer);value.engine.dispose();warmSlots.delete(other)}
  const warm=warmSlots.get(key)
  if(warm&&!modelFile&&!signal?.aborted&&warm.engine.healthy()){clearTimeout(warm.timer);warmSlots.delete(key);return lease(key,warm.engine)}
  if(warm){clearTimeout(warm.timer);warmSlots.delete(key);warm.engine.dispose()}
  const bytes=await verifiedReference(referenceUrl,{signal})
  const reference=JSON.parse(new TextDecoder().decode(bytes))
  if(signal?.aborted)throw new Error('Preparation cancelled.')
  // Keep acoustic inference off the host's React/render thread, so decoded
  // evidence and projector acknowledgements do not compete with WASM decoding.
  const worker=new Worker(new URL('./quranInferenceWorker.js',import.meta.url),{type:'module'})
  const pending=new Map()
  let requestId=0,failed=false,listener=null,warmupTimer=null
  function fail(){
    if(failed)return
    failed=true;clearTimeout(warmupTimer);worker.terminate()
    for(const request of pending.values())request.reject(new Error('Recognition worker disconnected.'))
    pending.clear()
    listener?.ended?.()
  }
  worker.onerror=fail
  worker.onmessageerror=fail
  worker.onmessage=({data})=>{
    if(data.type==='progress'){
      // A worker helper may be blocked without a rejection on partially
      // supported threaded runtimes. Time only warmup, not the model
      // download over the participant's connection.
      if(threads===2&&data.value?.stage==='warmup'){
        if(data.value.loaded===0&&!warmupTimer)warmupTimer=setTimeout(fail,20000)
        if(data.value.fraction===1)clearTimeout(warmupTimer)
      }
      onProgress?.(data.value);return
    }
    if(data.type==='result'){
      const request=pending.get(data.id)
      if(!request)return
      pending.delete(data.id)
      data.ok?request.resolve(data.value):request.reject(new Error('Recognition worker request failed.'))
      return
    }
    if(listener?.id!==data.sessionId)return
    if(data.type==='position')listener.position(data.value)
    else if(data.type==='ended')listener.ended()
    else if(data.type==='acoustics')listener.acoustics?.(data.value)
  }
  function request(type,value,transfer=[]){
    if(failed)return Promise.reject(new Error('Recognition worker unavailable.'))
    return new Promise((resolve,reject)=>{
      const id=++requestId;pending.set(id,{resolve,reject})
      try{worker.postMessage({id,type,value},transfer)}catch(error){pending.delete(id);reject(error)}
    })
  }
  signal?.addEventListener('abort',fail,{once:true})
  let runtimeThreads=1
  try{const ready=await request('init',{reference,modelFile,rehearsal,tier,strategy,threads});runtimeThreads=ready?.runtimeThreads===2?2:1;if(signal?.aborted)throw new Error('Preparation cancelled.')}
  catch(error){
    fail()
    // ONNX thread initialization may leave that worker unusable. Retry in
    // a fresh worker; the verified model/reference cache remains reusable.
    if(retrySingleThread(threads,signal))return prepareQuranStreaming({signal,onProgress,modelFile,rehearsal,tier,strategy,singleThread:true})
    throw error
  }
  finally{clearTimeout(warmupTimer);signal?.removeEventListener('abort',fail)}
  const monotonicNow=()=>performance.timeOrigin+performance.now()
  let active=null,disposed=false
  async function open({passage,isActive,onPosition,onStop,getPosition,onPipeline=()=>{},sourceFile=null,rehearsal=false,preparedMicrophone=null,deviceId=''}){
    if(disposed||active)throw new Error('Recognition engine is already in use.')
    const map=verifiedPassageMap(passage,reference.ayahs)
    if(!map||!map.declared)throw new Error('This passage cannot be mapped safely to the speech model; use manual tracking.')
    // Obtain the microphone in the explicit user gesture, before any await.
    // Own the AudioWorklet lifecycle rather than the SDK's per-128-frame
    // implicit queue. Use a single continuous session and bounded batch pump.
    if(sourceFile&&(!Number.isFinite(sourceFile.size)||sourceFile.size>20*1024*1024))throw new Error('Choose a local audio test file under 20 MB.')
    // Rehearsal-only test input uses the exact same AudioWorklet and inference
    // pump, not a transcript or accelerated direct-audio shortcut.
    const prepared=sourceFile?(()=>{const context=new AudioContext();void context.resume().catch(()=>{});return {context,stream:Promise.resolve(null),release(){void context.close().catch(()=>{})}}})():preparedMicrophone??prepareParticipantMicrophone(deviceId)
    let source,tap,mute,pump,closed=false,watchdog,fileEndTimer,stream
    const sessionId=crypto.randomUUID()
    let lastReport=0,previousEvidence=null,lastRehearsalTime=-1,lastRehearsalEpoch=0
    let state={micStatus:'requesting',engineStatus:'starting',source:sourceFile?'file':'mic',
      inputDb:null,runtimeThreads,received:0,processed:0,queued:0,dropped:0,recognitionEvents:0,
      accepted:0,rejected:0,relocations:0,latestCandidate:null,confidence:null,per:null,
      position:getPosition(),reason:null,sampleRate:null,rejectionReasons:{}}
    const report=(updates={},force=false,reset=false)=>{
      // Only numeric, bounded counters and enum/coordinate status. Audio
      // never leaves the process or becomes part of a diagnostic.
      state={...state,...updates}
      const now=Date.now()
      if(force||now-lastReport>=250){lastReport=now;try{onPipeline({kind:'pipeline',...state,...(reset?{reset:true}:{})})}catch{}}
    }
    const stop=(message=null,why='off')=>{
      if(closed)return
      closed=true
      clearInterval(watchdog);clearTimeout(fileEndTimer)
      if(listener?.id===sessionId)listener=null
      if(tap){tap.port.onmessage=null;tap.port.close();try{tap.disconnect()}catch{}}
      try{if(sourceFile)source?.stop();source?.disconnect();mute?.disconnect()}catch{}
      pump?.stop('off')
      if(!prepared.external)for(const track of stream?.getTracks()??[])track.stop()
      prepared.release()
      void request('close',{sessionId}).catch(()=>{})
      active=null
      report({micStatus:message?'error':'stopped',engineStatus:message?'error':'stopped',reason:why,queued:0},true)
      if(message)onStop(message)
    }
    active=stop
    report({},true,true)
    try{
      // A single session receives every chunk, including silence. The SDK
      // emits actual inferred coordinates; never advance by time or checker.
      listener={id:sessionId,acoustics:value=>{if(rehearsal)onPipeline({kind:'acoustics',...value})},ended:()=>stop('Recognition ended. Manual tracking remains available.','inference-error'),position:event=>{
        if(closed||!isActive()||!(event.type==='position'||(strategy==='aligner'||rehearsal)&&['rehearsal-position','rehearsal-observation'].includes(event.type)))return
        const callbackAt=monotonicNow(),captured=pump?.snapshot()
        const timing=captureRecognitionTiming(captured?.capturedMs,captured?.lastReceivedAt,event.timeMs,callbackAt)
        let evaluation
        if(event.type==='rehearsal-position'){
          const ref=event.word,ayah=ref&&map.mapping.get(ref.surah+':'+ref.ayah),pos=ayah&&Number.isSafeInteger(ref.word)&&ref.word>=1&&ref.word<=ayah.count?ayah.start+ref.word-1:null
          if(!timing||pos===null||pos!==event.position||!Number.isSafeInteger(event.epoch)||event.epoch<lastRehearsalEpoch||event.timeMs<=lastRehearsalTime)return
          if(!Number.isFinite(event.confidence)||event.confidence<0||event.confidence>1||!Number.isFinite(event.per)||event.per<0||event.per>1)return
          lastRehearsalEpoch=event.epoch;lastRehearsalTime=event.timeMs
          const current=getPosition(),delta=pos-current
          if((delta<0||delta>16)&&event.epoch<1)return
          evaluation={position:pos,reason:pos===current?'unchanged':'accepted',...((delta<0||delta>16||event.source==='relocated')?{relocalizedFrom:current}:{})}
        }else if(strategy==='aligner'||rehearsal&&strategy!=='baseline'){
          // Diagnostic-only events from the currently active logical tracker
          // are never interpreted as recognised positions or fed to scoring.
          if(event.type!=='rehearsal-observation'||event.timeMs<=lastRehearsalTime)return
          evaluation={position:null,reason:timing?event.reason:'stale-audio'}
        }else evaluation=timing?evaluateStreamingPosition(map,event,getPosition(),{rehearsal,previousEvidence}):{position:null,reason:'stale-audio'}
        if(evaluation.position!==null&&holdOpening(map.words,evaluation.position,previousEvidence,event.timeMs)){
          evaluation={position:null,reason:'opening-needs-context'}
        }
        const obs=event.type==='rehearsal-position'?event:event.observed?.[0],word=obs?.word
        const candidate=word&&[word.surah,word.ayah,word.word].every(Number.isSafeInteger)?[word.surah,word.ayah,word.word].join(':'):null
        const rejected=evaluation.position===null
        if(!rejected&&previousEvidence?.position!==evaluation.position)previousEvidence={position:evaluation.position,timeMs:event.timeMs}
        const counts=rejected?{...state.rejectionReasons,[evaluation.reason]:(state.rejectionReasons[evaluation.reason]||0)+1}:state.rejectionReasons
        report({recognitionEvents:state.recognitionEvents+1,
          accepted:state.accepted+(rejected||evaluation.reason==='unchanged'?0:1),
          rejected:state.rejected+(rejected?1:0),rejectionReasons:counts,
          relocations:rehearsal?lastRehearsalEpoch:0,
          latestCandidate:candidate,confidence:Number.isFinite(obs?.confidence)?obs.confidence:null,
          per:Number.isFinite(obs?.per)?obs.per:null,position:getPosition(),reason:evaluation.reason})
        if(rehearsal)try{onPipeline({kind:'alignment',eventMs:event.timeMs,source:event.source??'sdk',epoch:event.epoch??0,candidate,position:evaluation.position,reason:evaluation.reason,confidence:obs?.confidence,per:obs?.per,recognitionMs:timing?.recognitionMs})}catch{}
        try{void Promise.resolve(onPosition(evaluation.position,evaluation.position===null?null:{kind:'recognition',...timing,position:evaluation.position,...(Number.isSafeInteger(evaluation.relocalizedFrom)?{relocalizedFrom:evaluation.relocalizedFrom}:{})})).catch(()=>{})}catch{}
      }}
      await request('open',{sessionId,declared:map.declared,rehearsal,...((rehearsal||strategy==='aligner')?{map,initialPosition:getPosition()}:{})})
      stream=await prepared.stream
      prepared.enable?.()
      if(closed||!isActive()){stop();throw new Error('Microphone tracking cancelled.')}
      const context=prepared.context
      for(const track of stream?.getAudioTracks()??[]){
        track.addEventListener('ended',()=>stop('Microphone disconnected. Use manual tracking.','microphone-ended'),{once:true})
        track.addEventListener('mute',()=>{if(prepared.external)stop('Participant microphone disconnected. Use manual tracking.','microphone-ended');else report({micStatus:'muted',reason:'microphone-muted'},true)})
        track.addEventListener('unmute',()=>report({micStatus:'live',reason:null},true))
      }
      if(context.state==='suspended')await context.resume()
      await context.audioWorklet.addModule(captureWorkletUrl)
      if(closed||!isActive()){stop();throw new Error('Microphone tracking cancelled.')}
      pump=createVoiceCapturePump({clock:monotonicNow,catchupBatch:strategy==='aligner'||rehearsal&&strategy!=='baseline'&&strategy!=='fifth'?4:1,pushAudio:(samples,rate)=>request('push',{sessionId,samples,rate},[samples.buffer]),
        onState:data=>report({...data,reason:data.reason||state.reason}),
        onFatal:reason=>stop(reason==='audio-overrun'?'This device cannot keep up with live audio. Use manual tracking.':'Recognition failed. Use manual tracking.',reason)})
      if(sourceFile){
        const decoded=await context.decodeAudioData(await sourceFile.arrayBuffer())
        if(closed||!isActive()){stop();throw new Error('Audio test cancelled.')}
        if(decoded.duration>180)throw new Error('Choose a rehearsal file under three minutes.')
        // Two seconds of trailing silence allow the identical live pipeline
        // to finish acoustic alignment before the test source disconnects.
        const padded=context.createBuffer(decoded.numberOfChannels,decoded.length+2*decoded.sampleRate,decoded.sampleRate)
        for(let i=0;i<decoded.numberOfChannels;i++)padded.copyToChannel(decoded.getChannelData(i),i)
        source=context.createBufferSource();source.buffer=padded
      }else source=context.createMediaStreamSource(stream)
      tap=new AudioWorkletNode(context,'dawana-voice-capture',{numberOfInputs:1,numberOfOutputs:1,outputChannelCount:[1]})
      tap.port.onmessage=event=>{if(!closed&&isActive())pump.receive({...event.data,sampleRate:context.sampleRate})}
      tap.onprocessorerror=()=>stop('Microphone audio processor failed. Use manual tracking.','capture-stalled')
      mute=context.createGain();mute.gain.value=0
      source.connect(tap);tap.connect(mute);mute.connect(context.destination)
      report({micStatus:sourceFile?'file-test':stream.getAudioTracks().some(t=>t.muted)?'muted':'live',engineStatus:'listening',sampleRate:context.sampleRate,defaultInput:prepared.usedDefault===true},true)
      if(sourceFile){
        // Keep feeding short post-file silence for final acoustic alignment,
        // then stop this test without guessing any final word.
        source.onended=()=>{if(!closed)fileEndTimer=setTimeout(()=>{if(!closed){stop();onStop('Audio file rehearsal ended. Manual tracking remains available.')}},2000)}
        source.start()
      }
      const connectedAt=monotonicNow()
      watchdog=setInterval(()=>{
        if(closed||!isActive()){stop();return}
        const current=pump.snapshot(),now=monotonicNow()
        const noAudio=now-(current.lastReceivedAt??connectedAt)
        const stalled=current.queued>0&&now-(current.lastProcessedAt??current.startedAt??connectedAt)>5000
        if(noAudio>8000){stop('Microphone stopped delivering audio. Check the device and restart tracking.','capture-stalled');return}
        if(stalled){stop('Recognition cannot keep up with the microphone. Use manual tracking.','inference-error');return}
        if(noAudio>2000){report({engineStatus:'stalled',reason:'capture-stalled'},true)}
        else{report({...current,position:getPosition(),reason:current.reason||state.reason},true)}
      },1000)
      return {stop:()=>stop()}
    }catch(e){stop('Could not open the local microphone. Manual tracking remains available.','inference-error');throw e}
  }
  return lease(key,{open,healthy:()=>!disposed&&!failed,stop:()=>active?.(),dispose:()=>{if(disposed)return;disposed=true;active?.();fail()}})
}

