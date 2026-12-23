import {createTilawa,cacheStorage} from '@tilawa/core/web'
import {localisationWords} from './passageWideLocalisation.js'
import {createHybridPassageTracking} from './hybridPassageTracking.js'
import {QURAN_MODELS,modelAsset,digest} from './recognitionAssets.js'
import {recognitionThreads} from './voiceRecognitionRuntime.js'
import {createRehearsalPassageTracking} from './rehearsalPassageTracking.js'
import {createPassageAligner} from './passageAligner.js'
import wasmUrl from '../../node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.wasm?url'
import wasmModuleUrl from '../../node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.mjs?url'

export const MODEL_SHA=QURAN_MODELS.lite.sha
let strategy='aligner'
let tilawa=null,session=null,sessionId=null,unsubscribe=null,rehearsalTracker=null,referenceAsset=null,rehearsalPrepared=false
async function prepare(reference,modelFile,rehearsal,tier,requestedStrategy,requestedThreads){
  const asset=modelAsset(tier), MODEL_SHA=asset.sha,MODEL_BYTES=asset.bytes,MODEL_KEY=asset.id+'@1/model.onnx'
  strategy=rehearsal&&['baseline','fifth','graph','hybrid','aligner'].includes(requestedStrategy)?requestedStrategy:rehearsal?'aligner':'hybrid'
  rehearsalPrepared=rehearsal===true;referenceAsset=rehearsalPrepared?reference:null
  const threads=recognitionThreads({rehearsal:rehearsalPrepared,singleThread:requestedThreads!==2})
  // The library validates downloads but only checks the size of cached bytes.
  // Independently verify every model load, including a local operator-selected file.
  let provided=null
  if(modelFile){
    if(modelFile.size!==MODEL_BYTES)throw new Error('Choose the approved model file.')
    provided=new Uint8Array(await modelFile.arrayBuffer())
    if(await digest(provided)!==MODEL_SHA)throw new Error('Model file checksum mismatch.')
  }
  const cache=typeof caches!=='undefined'?cacheStorage('dawana-hifz-stream-v3'):null
  if(provided)try{await cache?.put(MODEL_KEY,provided)}catch{/* Browser may deny persistent storage. */}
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
  tilawa=await createTilawa({models:'v3',tier:asset.id===QURAN_MODELS.full.id?'full':'lite',providers:['wasm'],threads,reference,
    assetBase:'https://tilawa.dev/v3/',wasmPaths:{wasm:new URL(wasmUrl,self.location.origin).href,mjs:new URL(wasmModuleUrl,self.location.origin).href},
    telemetry:false,wordVerifier:false,recordEvidence:rehearsalPrepared&&strategy!=='baseline',onProgress:p=>self.postMessage({type:'progress',value:p}),storage})
  if(tilawa.model?.sha256!==MODEL_SHA){await tilawa.dispose();throw new Error('Model integrity or cancellation check failed.')}
  return {runtimeThreads:threads}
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
  if(rehearsalPrepared&&value.rehearsal===true&&strategy!=='baseline'){
    const map=value.map,words=localisationWords(referenceAsset,declared,map?.words?.length)
    if(!words||!Number.isSafeInteger(value.initialPosition)||value.initialPosition<0||value.initialPosition>=words.length)throw new Error('Passage localisation unavailable')
    const create=strategy==='aligner'?createPassageAligner:strategy==='fifth'?createRehearsalPassageTracking:createHybridPassageTracking
    rehearsalTracker=create({map,words,inventory:referenceAsset.inventory,ctc:strategy!=='graph',initialPosition:value.initialPosition,emit:send,
      observe:(event,reason)=>send({...event,type:'rehearsal-observation',reason}),
      createForwardTracker(first){
        const fresh=tilawa.startMemorization(first?{...declared,fromAyah:Math.max(declared.fromAyah,first.ayah)}:declared,{refinements:{declaredStart:false,declaredLeadIn:false,declaredMove:false}})
        return {push(cell){const events=fresh.pushEvidence(cell);fresh.evidence().splice(0);return events},dispose(){fresh.dispose()}}
      }})
  }else unsubscribe=current.subscribe(event=>{if(event.type==='position')send(event)})
  current.onEnded(()=>{if(session===current)self.postMessage({type:'ended',sessionId:key})})
}
// Serialize lifecycle commands as well as audio pushes. Closing a session
// while an inference is running cannot overlap a new participant's session.
let operations=Promise.resolve()
self.onmessage=({data})=>{operations=operations.then(()=>handle(data),()=>handle(data))}
async function handle(data){
  const {id,type,value={}}=data
  try{
    let response
    if(type==='init')response=await prepare(value.reference,value.modelFile,value.rehearsal,value.tier,value.strategy,value.threads)
    else if(type==='open'){
      if(!tilawa||session||Boolean(value.rehearsal)!==rehearsalPrepared)throw new Error('Engine not available')
      sessionId=value.sessionId
      try{openSession(value)}catch(error){close();throw error}
    }else if(type==='push'){
      if(!session||sessionId!==value.sessionId)throw new Error('Session not available')
      const current=session,tracker=rehearsalTracker
      const started=performance.now(),events=await current.pushAudio(value.samples,value.rate),inferred=performance.now()
      if(session===current&&tracker){
        // The pinned SDK returns its in-memory evidence array. Drain it
        // after EVERY push: neither audio nor unbounded phoneme history is
        // retained. Only bounded recent phone cells reach the localiser.
        const evidence=current.evidence().splice(0).map(({phonemes,frameMs,inventory,decodedTo,posteriors})=>({phonemes,frameMs,inventory,decodedTo,...(strategy!=='fifth'?{posteriors}:{})}))
        tracker.process(evidence,events)
        const phones=evidence.flatMap(e=>e.phonemes),confidence=phones.length?phones.reduce((a,p)=>a+p.conf,0)/phones.length:null
        self.postMessage({type:'acoustics',sessionId,value:{inferenceMs:inferred-started,alignmentMs:performance.now()-inferred,phones:phones.length,boundaries:phones.filter(p=>p.p==='|').length,phoneConfidence:confidence}})
      }
    }else if(type==='close'){
      if(sessionId===value.sessionId)close()
    }else throw new Error('Unknown request')
    self.postMessage({type:'result',id,ok:true,value:response})
  }catch{self.postMessage({type:'result',id,ok:false})}
}
