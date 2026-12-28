// Replay the same actual acoustic evidence through two source revisions.
// Usage: node scripts/voice-aligner-cost.mjs model.onnx yasin-16k.wav baseline.mjs
// Model: pinned Lite onnx from tilawa.dev, verified SHA below.
// Audio: tilawa's published packages/tilawa-flutter/example/assets/yasin-16k.wav.
// The baseline source is an untouched copy of passageAligner.js at 904311c.
// The fixture/derived waveform is not committed or uploaded. Only timings and
// exact position-event equality are measured, not physical microphone latency.
import fs from 'node:fs'
import assert from 'node:assert/strict'
import {resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {createTilawa,decodeWav} from '@tilawa/core/web'
import {localisationWords} from '../src/services/passageWideLocalisation.js'
import {createPassageAligner as after} from '../src/services/passageAligner.js'
import {QURAN_MODELS,digest} from '../src/services/recognitionAssets.js'
const [modelPath,audioPath,baselinePath]=process.argv.slice(2)
if(!baselinePath)throw new Error('Supply model, original fixture and baseline ESM source')
const {createPassageAligner:before}=await import(pathToFileURL(resolve(baselinePath)))
const reference=JSON.parse(fs.readFileSync(new URL('../node_modules/@tilawa/core/assets/ref-v3.json',import.meta.url)))
const model=new Uint8Array(fs.readFileSync(modelPath)),audio=new Uint8Array(fs.readFileSync(audioPath))
assert.equal(await digest(model),QURAN_MODELS.lite.sha)
assert.equal(await digest(audio),'bf1be2d1d9e444214cc192cecadd2c5ec64daa8d12e134edd36db5f46ccb3dd7')
const decoded=decodeWav(audio)
assert.equal(decoded.sampleRate,16000)
const speech=decoded.samples,rewindAt=4440*16
const samples=new Float32Array(speech.length*2-rewindAt+16000)
samples.set(speech);samples.set(speech.subarray(rewindAt),speech.length)
const declaration={surah:36,fromAyah:1,toAyah:5}
const wasm=new URL('../node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded',import.meta.url).href
const tilawa=await createTilawa({models:'v3',tier:'lite',providers:['wasm'],threads:1,reference,telemetry:false,
  wordVerifier:false,recordEvidence:true,wasmPaths:{wasm:wasm+'.wasm',mjs:wasm+'.mjs'},
  storage:{async get(){return model},async put(){},async delete(){},async keys(){return []}}})
const session=tilawa.startMemorization(declaration),evidence=[]
try{
  for(let i=0;i<samples.length;i+=1280){
    await session.pushAudio(samples.slice(i,i+1280),16000)
    const e=session.evidence().splice(0)
    if(e.length)evidence.push(e)
  }
}finally{session.dispose();await tilawa.dispose()}
console.log('Acoustic input seconds',samples.length/16000,'evidence batches',evidence.length)
const percentile=(values,p)=>{const s=[...values].sort((a,b)=>a-b);return +s[Math.ceil(p*s.length)-1].toFixed(3)}
// 40 ayahs is a stress case for 341 words, not the preview's supported
// 20-ayah picker. The same evidence tests the scaling of the aligner itself.
for(const end of [5,20,40]){
  const declared={...declaration,toAyah:end}
  const count=reference.ayahs.filter(a=>a.s===36&&a.a<=end).reduce((n,a)=>n+a.w.length,0)
  const words=localisationWords(reference,declared,count)
  assert.ok(words)
  const replay=fn=>{
    const events=[],times=[],a=fn({words,inventory:reference.inventory,initialPosition:0,emit:e=>events.push(e)})
    for(const batch of evidence){const t=performance.now();a.process(batch);times.push(performance.now()-t)}
    a.close();return {times,events}
  }
  const b=replay(before),a=replay(after)
  assert.deepEqual(a.events,b.events)
  assert.equal(a.events.filter(e=>e.source==='relocated').length,1)
  const timings={before:[],after:[]}
  for(let i=0;i<4;i++){
    for(const [name,fn] of i%2?[['before',before],['after',after]]:[['after',after],['before',before]]){
      const result=replay(fn);assert.deepEqual(result.events,a.events);timings[name].push(...result.times)
    }
  }
  const stats=times=>({p50:percentile(times,.5),p95:percentile(times,.95),total:+times.reduce((a,b)=>a+b,0).toFixed(1)})
  console.log(JSON.stringify({words:count,events:a.events.length,before:stats(timings.before),after:stats(timings.after)}))
}
