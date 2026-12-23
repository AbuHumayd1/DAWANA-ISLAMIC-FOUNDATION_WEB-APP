import {createTilawa,cacheStorage} from '@tilawa/core/web'
import {localisationWords} from './passageWideLocalisation.js'
import {createRehearsalPassageTracking} from './rehearsalPassageTracking.js'
import wasmUrl from '../../node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.wasm?url'
import wasmModuleUrl from '../../node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.mjs?url'

export const MODEL_SHA='532f6195f75e4801ce4f99797de891debc5dc6bde27d9cfc4d9a8ab87409533a'
export const MODEL_FILE='https://tilawa.dev/v3/models/tilawa-v3-lite-c16-l256-int8/1/model.onnx'
const MODEL_KEY='tilawa-v3-lite-c16-l256-int8@1/model.onnx'
const MODEL_BYTES=24869045
export const REFERENCE_SHA='9e9cdfa8e6cf394306b0980d9a0db33040aa187fbb1ad2c797271eaf555ed077'
const digest=async bytes=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),b=>b.toString(16).padStart(2,'0')).join('')


let tilawa=null,session=null,sessionId=null,unsubscribe=null,rehearsalTracker=null,referenceAsset=null,rehearsalPrepared=false
async function prepare(reference,modelFile,rehearsal){
  rehearsalPrepared=rehearsal===true;referenceAsset=rehearsalPrepared?reference:null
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
  tilawa=await createTilawa({models:'v3',tier:'lite',providers:['wasm'],threads:1,reference,
    assetBase:'https://tilawa.dev/v3/',wasmPaths:{wasm:new URL(wasmUrl,self.location.origin).href,mjs:new URL(wasmModuleUrl,self.location.origin).href},
    telemetry:false,wordVerifier:false,recordEvidence:rehearsalPrepared,onProgress:p=>self.postMessage({type:'progress',value:p}),storage})
  if(tilawa.model?.sha256!==MODEL_SHA){await tilawa.dispose();throw new Error('Model integrity or cancellation check failed.')}

}
function disposeSession(){
  unsubscribe?.();unsubscribe=null
  const previous=session;session=null
  previous?.dispose()
}
function close(){
  rehearsalTracker?.close();rehearsalTracker=null
  disposeSession();sessionId=null
}
function openSession(value){
  const declared=value.declared,current=session=declared?tilawa.startMemorization(declared):tilawa.startFreeRecitation()
  const key=sessionId
  const send=event=>{if(session===current)self.postMessage({type:'position',sessionId:key,value:event})}
  if(rehearsalPrepared&&value.rehearsal===true){
    const map=value.map,words=localisationWords(referenceAsset,declared,map?.words?.length)
    if(!words||!Number.isSafeInteger(value.initialPosition)||value.initialPosition<0||value.initialPosition>=words.length)throw new Error('Passage localisation unavailable')
    rehearsalTracker=createRehearsalPassageTracking({map,words,initialPosition:value.initialPosition,emit:send,
      observe:(event,reason)=>send({...event,type:'rehearsal-observation',reason}),
      createForwardTracker(){
        const fresh=tilawa.startMemorization(declared,{refinements:{declaredStart:false,declaredLeadIn:false,declaredMove:false}})
        return {push(cell){const events=fresh.pushEvidence(cell);fresh.evidence().splice(0);return events},dispose(){fresh.dispose()}}
      }})
  }else unsubscribe=current.subscribe(event=>{if(event.type==='position')send(event)})
  current.onEnded(()=>{if(session===current)self.postMessage({type:'ended',sessionId:key})})
}
self.onmessage=async({data})=>{
  const {id,type,value={}}=data
  try{
    if(type==='init')await prepare(value.reference,value.modelFile,value.rehearsal)
    else if(type==='open'){
      if(!tilawa||session||Boolean(value.rehearsal)!==rehearsalPrepared)throw new Error('Engine not available')
      sessionId=value.sessionId
      try{openSession(value)}catch(error){close();throw error}
    }else if(type==='push'){
      if(!session||sessionId!==value.sessionId)throw new Error('Session not available')
      const current=session,tracker=rehearsalTracker
      const events=await current.pushAudio(value.samples,value.rate)
      if(session===current&&tracker){
        // The pinned SDK returns its in-memory evidence array. Drain it
        // after EVERY push: neither audio nor unbounded phoneme history is
        // retained. Only bounded recent phone cells reach the localiser.
        const evidence=current.evidence().splice(0).map(({phonemes,frameMs,inventory,decodedTo})=>({phonemes,frameMs,inventory,decodedTo}))
        tracker.process(evidence,events)
      }
    }else if(type==='close'){
      if(sessionId===value.sessionId)close()
    }else throw new Error('Unknown request')
    self.postMessage({type:'result',id,ok:true})
  }catch{self.postMessage({type:'result',id,ok:false})}
}
