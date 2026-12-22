import {createTilawa,cacheStorage} from '@tilawa/core/web'
import {createRepeatRecovery} from './recitationRepeatRecovery.js'
import wasmUrl from '../../node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.wasm?url'
import wasmModuleUrl from '../../node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.mjs?url'

export const MODEL_SHA='532f6195f75e4801ce4f99797de891debc5dc6bde27d9cfc4d9a8ab87409533a'
export const MODEL_FILE='https://tilawa.dev/v3/models/tilawa-v3-lite-c16-l256-int8/1/model.onnx'
const MODEL_KEY='tilawa-v3-lite-c16-l256-int8@1/model.onnx'
const MODEL_BYTES=24869045
export const REFERENCE_SHA='9e9cdfa8e6cf394306b0980d9a0db33040aa187fbb1ad2c797271eaf555ed077'
const digest=async bytes=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),b=>b.toString(16).padStart(2,'0')).join('')


let tilawa=null,session=null,sessionId=null,unsubscribe=null,recovery=null,declared=null
async function prepare(reference,modelFile){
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
    telemetry:false,wordVerifier:false,recordEvidence:false,onProgress:p=>self.postMessage({type:'progress',value:p}),storage})
  if(tilawa.model?.sha256!==MODEL_SHA){await tilawa.dispose();throw new Error('Model integrity or cancellation check failed.')}

}
function disposeSession(){
  unsubscribe?.();unsubscribe=null
  const previous=session;session=null
  previous?.dispose()
}
function close(){disposeSession();sessionId=null;recovery=null;declared=null}
function openSession(){
  const current=session=declared?tilawa.startMemorization(declared):tilawa.startFreeRecitation()
  const key=sessionId
  unsubscribe=current.subscribe(event=>{
    if(session!==current||event.type!=='position')return
    recovery?.observe(event)
    self.postMessage({type:'position',sessionId:key,value:recovery?recovery.translate(event):event})
  })
  current.onEnded(()=>{if(session===current)self.postMessage({type:'ended',sessionId:key})})
}
self.onmessage=async({data})=>{
  const {id,type,value={}}=data
  try{
    if(type==='init')await prepare(value.reference,value.modelFile)
    else if(type==='open'){
      if(!tilawa||session)throw new Error('Engine not available')
      sessionId=value.sessionId
      declared=value.declared
      recovery=value.repeatEnd?createRepeatRecovery(value.repeatEnd,declared):null
      openSession()
    }else if(type==='push'){
      if(!session||sessionId!==value.sessionId)throw new Error('Session not available')
      if(recovery?.before(value.samples,value.rate)){disposeSession();openSession()}
      await session.pushAudio(value.samples,value.rate)
    }else if(type==='close'){
      if(sessionId===value.sessionId)close()
    }else throw new Error('Unknown request')
    self.postMessage({type:'result',id,ok:true})
  }catch{self.postMessage({type:'result',id,ok:false})}
}

