import {createTilawa,prepareMicrophone,cacheStorage} from '@tilawa/core/web'
import referenceUrl from '@tilawa/core/assets/ref-v3.json?url'
import wasmUrl from '../../node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.wasm?url'
import wasmModuleUrl from '../../node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.mjs?url'
import {verifiedPassageMap,lockedCanonicalPosition,recognitionTiming} from './quranStreamingAlignment'

export const MODEL_SHA='532f6195f75e4801ce4f99797de891debc5dc6bde27d9cfc4d9a8ab87409533a'
export const MODEL_FILE='https://tilawa.dev/v3/models/tilawa-v3-lite-c16-l256-int8/1/model.onnx'
const MODEL_KEY='tilawa-v3-lite-c16-l256-int8@1/model.onnx'
const MODEL_BYTES=24869045
export const REFERENCE_SHA='9e9cdfa8e6cf394306b0980d9a0db33040aa187fbb1ad2c797271eaf555ed077'
const digest=async bytes=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),b=>b.toString(16).padStart(2,'0')).join('')

// Only invoked after the operator explicitly chooses to prepare the local model.
// The SDK checks the immutable model asset's hash before inference. The reference
// and ONNX runtime are packaged with this app; never download executable script
// from the model publisher. Disable optional reporting, telemetry and verifier.
export async function prepareQuranStreaming({signal,onProgress,modelFile}={}){
  if(!isSecureContext||!crypto.subtle||!navigator.mediaDevices?.getUserMedia||!window.AudioContext||!window.AudioWorkletNode)throw new Error('This browser cannot safely run local microphone tracking.')
  const response=await fetch(referenceUrl,{signal,credentials:'same-origin'})
  if(!response.ok)throw new Error('Reference unavailable.')
  const bytes=await response.arrayBuffer()
  if(await digest(bytes)!==REFERENCE_SHA)throw new Error('Reference integrity check failed.')
  const reference=JSON.parse(new TextDecoder().decode(bytes))
  if(signal?.aborted)throw new Error('Preparation cancelled.')
  // The library validates downloads but only checks the size of cached bytes.
  // Independently verify every model load, including a local operator-selected file.
  let provided=null
  if(modelFile){
    if(modelFile.size!==MODEL_BYTES)throw new Error('Choose the approved model file.')
    provided=new Uint8Array(await modelFile.arrayBuffer())
    if(await digest(provided)!==MODEL_SHA)throw new Error('Model file checksum mismatch.')
  }
  const cache=typeof caches!=='undefined'?cacheStorage('dawana-hifz-stream-v3'):null
  const storage={
    async get(key){
      if(key!==MODEL_KEY)return null
      if(provided)return provided
      let cached=null
      try{cached=await cache?.get(key)}catch{/* Private mode can deny storage. */}
      if(cached&&cached.length===MODEL_BYTES&&await digest(cached)===MODEL_SHA)return cached
      return null
    },
    async put(key,data){
      if(key!==MODEL_KEY||data.length!==MODEL_BYTES||await digest(data)!==MODEL_SHA)throw new Error('Model integrity check failed.')
      try{await cache?.put(key,data)}catch{/* Memory-only operation remains possible. */}
    },
    async delete(key){try{await cache?.delete(key)}catch{}},
    async keys(){return []}
  }
  const tilawa=await createTilawa({models:'v3',tier:'lite',providers:['wasm'],threads:1,reference,
    assetBase:'https://tilawa.dev/v3/',wasmPaths:{wasm:new URL(wasmUrl,location.origin).href,mjs:new URL(wasmModuleUrl,location.origin).href},
    telemetry:false,wordVerifier:false,recordEvidence:false,signal,onProgress,storage})
  if(signal?.aborted||tilawa.model?.sha256!==MODEL_SHA){await tilawa.dispose();throw new Error('Model integrity or cancellation check failed.')}
  let active=null,disposed=false
  async function open({passage,isActive,onPosition,onStop,getPosition}){
    if(disposed||active)throw new Error('Recognition engine is already in use.')
    const map=verifiedPassageMap(passage,reference.ayahs)
    if(!map)throw new Error('This passage cannot be mapped safely to the speech model; use manual tracking.')
    // This synchronous helper obtains the audio context and requests microphone
    // permission within the explicit user gesture, before awaiting anything.
    const prepared=prepareMicrophone()
    let session,mic,closed=false,watchdog,stream
    let unsubscribe=()=>{},unended=()=>{}
    const stop=(message=null)=>{
      if(closed)return
      closed=true
      clearInterval(watchdog)
      unsubscribe();unended()
      for(const track of stream?.getTracks()??[])track.stop()
      prepared.release()
      session?.dispose()
      void mic?.stop().catch(()=>{})
      active=null
      if(message)onStop(message)
    }
    active=stop
    try{
      session=map.declared?tilawa.startMemorization(map.declared):tilawa.startFreeRecitation()
      // Subscribe exclusively to locked observed positions. All checker,
      // mistake and scoring outputs are ignored. Reject stale observations.
      unsubscribe=session.subscribe(event=>{
        if(closed||!isActive()||event.type!=='position')return
        const callbackAt=performance.timeOrigin+performance.now()
        const firstAudioAt=session.startedAt?Date.parse(session.startedAt):NaN
        const timing=recognitionTiming(firstAudioAt,event.timeMs,callbackAt)
        if(!timing){onPosition(null);return}
        const position=lockedCanonicalPosition(map,event,getPosition())
        // Only numeric timing from the engine's audio clock. This is not a
        // human-annotated word onset, physical microphone or display measurement.
        onPosition(position,position===null?null:{kind:'recognition',...timing,position})
      })
      unended=session.onEnded(()=>stop('Recognition ended. Manual tracking remains available.'))
      stream=await prepared.stream
      if(closed||!isActive()){stop();throw new Error('Microphone tracking cancelled.')}
      for(const track of stream.getTracks())track.addEventListener('ended',()=>stop('Microphone disconnected. Use manual tracking.'),{once:true})
      mic=await tilawa.listen(session,{prepared,vad:false,onError:()=>stop('Recognition failed. Use manual tracking.')})
      if(closed||!isActive()){void mic.stop().catch(()=>{});stop();throw new Error('Microphone tracking cancelled.')}
      // If a slow device accumulates audio rather than processing it live,
      // stop recording instead of buffering stale audio or moving the projector.
      watchdog=setInterval(()=>{
        if(closed||!isActive()){stop();return}
        if(session.startedAt&&Date.now()-Date.parse(session.startedAt)-session.now()>4000)stop('Recognition is not keeping up with live audio. Use manual tracking.')
      },1000)
      return {stop:()=>stop()}
    }catch(e){stop();throw e}
  }
  return {open,dispose:()=>{if(disposed)return;disposed=true;active?.();return tilawa.dispose()}}
}
