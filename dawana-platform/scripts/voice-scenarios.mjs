// Recorded-audio scenario benchmark for the private rehearsal trackers.
// Splices one authorised recitation into repeats and backward moves, runs the
// pinned model in Node/WASM and scores highlighted words against word timings.
// Not a physical microphone, projector or multi-reciter acceptance test.
//
// Inputs are not redistributed. From github.com/yazinsai/tilawa:
//   model    releases/download/models-v3/tilawa-v3-lite-c16-l256-int8-1.onnx
//   audio    packages/tilawa-flutter/example/assets/yasin-16k.wav
//   unrelated packages/tilawa-core/test/fixtures/tlog-clean-00010-630.wav
// node scripts/voice-scenarios.mjs model.onnx yasin-16k.wav other-16k.wav
import fs from 'node:fs'
import {createTilawa,decodeWav} from '@tilawa/core/web'
import {localisationWords} from '../src/services/passageWideLocalisation.js'
import {createHybridPassageTracking} from '../src/services/hybridPassageTracking.js'
import {createPassageAligner} from '../src/services/passageAligner.js'
import {verifiedPassageMap} from '../src/services/quranStreamingAlignment.js'
import {indexVerifiedVerses,selectVerifiedPassage} from '../src/services/voiceRehearsalProjection.js'
import {QURAN_MODELS,digest} from '../src/services/recognitionAssets.js'

const [modelPath,speechPath,otherPath]=process.argv.slice(2)
if(!otherPath)throw new Error('Usage: node scripts/voice-scenarios.mjs model.onnx yasin-16k.wav other-16k.wav')
const json=p=>JSON.parse(fs.readFileSync(new URL(p,import.meta.url)))
const reference=json('../node_modules/@tilawa/core/assets/ref-v3.json')
const verses=indexVerifiedVerses(json('../../backend/dic_competitions/hafs/verses.json'))
const bytes=new Uint8Array(fs.readFileSync(modelPath))
if(await digest(bytes)!==QURAN_MODELS.lite.sha)throw new Error('Model checksum mismatch')
const wasm=new URL('../node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded',import.meta.url).href
const tilawa=await createTilawa({models:'v3',tier:'lite',providers:['wasm'],threads:1,reference,telemetry:false,wordVerifier:false,recordEvidence:true,
  wasmPaths:{wasm:wasm+'.wasm',mjs:wasm+'.mjs'},storage:{async get(){return bytes},async put(){},async delete(){},async keys(){return []}}})
const load=path=>{
  const wav=decodeWav(new Uint8Array(fs.readFileSync(path)))
  if(wav.sampleRate!==16000)throw new Error(path+' must be 16 kHz')
  return wav.samples
}
const speech=load(speechPath),other=load(otherPath)

// Word spans (ms) for Ya-Sin 36:1-5 in the fixture above, from a full-model
// forced alignment (2 phone edits in 79). Model-derived, not human annotation.
const W=[[320,3840],[4760,5960],[6200,8560],[9720,11000],[11280,11720],[11880,14760],[15720,15960],[16280,16960],[18200,20960],[22000,23760],[24080,24800],[25200,27640]]
const r=(a,b)=>Array.from({length:b-a+1},(_,i)=>a+i)
const SCENARIOS={forward:[r(0,11)],wordRepeat:[r(0,3),[3],[3],r(4,11)],longWordRepeat:[r(0,8),[8],r(9,11)],phraseRepeat:[r(0,7),r(6,7),r(8,11)],
  backOneAyah:[r(0,8),r(6,11)],backTwoAyat:[r(0,9),r(3,11)],midAyah:[r(0,8),r(4,11)],afterEnd:[r(0,11),r(3,11)],afterEndStart:[r(0,11),r(0,11)],
  pingPong:[r(0,5),r(1,5),r(1,8),r(6,11),r(3,8)],silence:[r(0,5),'silence',r(6,11)],unrelated:[r(0,5),'other',r(6,11)]}
const CONDITIONS={'no pause':{},'600 ms pause':{pause:600},'quiet -24 dB':{gain:.063},'noise 10 dB':{snr:10},'noise 3 dB':{snr:3},'noise 0 dB':{snr:0}}

function build(plan,{pause=0,gain=1,snr=null}){
  const parts=[new Float32Array(8000)],tokens=[];let n=8000,seed=1
  const add=x=>{parts.push(x);n+=x.length}
  plan.forEach((segment,run)=>{
    if(segment==='silence')return add(new Float32Array(96000))
    if(segment==='other')return add(other)
    const i=segment[0],j=segment.at(-1)
    const from=i?Math.max(W[i-1][1],W[i][0]-160):0,to=j<W.length-1?Math.min(W[j+1][0],W[j][1]+160):speech.length/16
    for(const word of segment)tokens.push({word,run,start:n/16+W[word][0]-from,end:n/16+W[word][1]-from})
    add(speech.slice(from*16,to*16))
    if(pause&&run<plan.length-1)add(new Float32Array(pause*16))
  })
  add(new Float32Array(32000))
  const audio=new Float32Array(n);let at=0;for(const p of parts){audio.set(p,at);at+=p.length}
  const sigma=snr===null?0:Math.sqrt(audio.reduce((a,v)=>a+v*v,0)/n/10**(snr/10))
  const random=()=>(seed=(seed*16807)%2147483647)/2147483647
  for(let i=0;i<n;i++)audio[i]=Math.max(-1,Math.min(1,(audio[i]+sigma*Math.sqrt(-2*Math.log(random()))*Math.cos(2*Math.PI*random()))*gain))
  return {audio,tokens}
}

// Run the model once, then replay identical evidence through each tracker.
async function record(audio,declared){
  const session=tilawa.startMemorization(declared),out=[]
  for(let i=0;i<audio.length;i+=1280){
    const events=await session.pushAudio(audio.slice(i,i+1280),16000)
    out.push({at:(i+1280)/16,events,cells:session.evidence().splice(0)})
  }
  session.dispose()
  return out
}
function replay(strategy,recording,{surah,fromAyah,toAyah}){
  const passage=selectVerifiedPassage(verses,{surah,start:fromAyah,end:toAyah}),map=verifiedPassageMap(passage,reference.ayahs)
  const words=localisationWords(reference,map.declared,map.words.length),moves=[]
  let at=0
  const common={map,words,inventory:reference.inventory,initialPosition:0,emit:e=>moves.push({at,position:e.position})}
  const tracker=strategy==='aligner'?createPassageAligner(common):createHybridPassageTracking({...common,createForwardTracker(first){
    const fresh=tilawa.startMemorization(first?{...map.declared,fromAyah:Math.max(fromAyah,first.ayah)}:map.declared,{refinements:{declaredStart:false,declaredLeadIn:false,declaredMove:false}})
    return {push(cell){const events=fresh.pushEvidence(cell);fresh.evidence().splice(0);return events},dispose(){fresh.dispose()}}
  }})
  for(const step of recording){at=step.at;tracker.process(step.cells,step.events)}
  tracker.close()
  return moves
}
function score(tokens,moves){
  const shown=t=>{let p=0;for(const m of moves){if(m.at>t)break;p=m.position}return p}
  const results=tokens.map((token,i)=>{
    const until=Math.min(token.end+1500,tokens[i+1]?.end??Infinity)
    for(let t=token.start;t<=until;t+=40)if(shown(t)===token.word)return {...token,latency:t-token.start}
    return {...token,latency:null}
  })
  const jumps=results.flatMap((token,i)=>{
    if(!i||token.word>results[i-1].word)return []
    const hit=results.slice(i).find(x=>x.run===token.run&&x.latency!==null)
    return [hit?hit.start+hit.latency-token.start:null]
  })
  const wrong=moves.filter(m=>!tokens.some(t=>t.word===m.position&&t.start<=m.at&&t.end>=m.at-3000)).length
  return {results,jumps,wrong}
}
const percentile=(values,p)=>{const s=[...values].sort((a,b)=>a-b);return s.length?Math.round(s[Math.ceil(p*s.length)-1]):null}

const declared={surah:36,fromAyah:1,toAyah:5}
for(const [label,condition] of Object.entries(CONDITIONS)){
  const total={hybrid:{words:[],jumps:[],wrong:0},aligner:{words:[],jumps:[],wrong:0}}
  for(const plan of Object.values(SCENARIOS)){
    const {audio,tokens}=build(plan,condition),recording=await record(audio,declared)
    for(const [name,t] of Object.entries(total)){
      const s=score(tokens,replay(name,recording,declared))
      t.words.push(...s.results);t.jumps.push(...s.jumps);t.wrong+=s.wrong
    }
  }
  for(const [name,t] of Object.entries(total)){
    const latency=t.words.flatMap(w=>w.latency===null?[]:[w.latency]),back=t.jumps.filter(j=>j!==null)
    console.log(label.padEnd(13),name.padEnd(8),`words ${latency.length}/${t.words.length}  latency p50/p95 ${percentile(latency,.5)}/${percentile(latency,.95)} ms  backward ${back.length}/${t.jumps.length} p50/p95 ${percentile(back,.5)}/${percentile(back,.95)} ms  wrong moves ${t.wrong}`)
  }
}
// Audio that is not in the declared passage should not move the highlight.
const tripled=new Float32Array(other.length*3+32000);for(let i=0;i<3;i++)tripled.set(other,i*other.length)
for(const [surah,fromAyah,toAyah] of [[67,1,12],[112,1,4],[1,1,7],[55,1,20],[36,13,30],[36,6,20],[78,1,20]]){
  const range={surah,fromAyah,toAyah},counts={hybrid:0,aligner:0}
  for(const audio of [speech,tripled]){const recording=await record(audio,range);for(const name in counts)counts[name]+=replay(name,recording,range).length}
  console.log(`outside passage ${surah}:${fromAyah}-${toAyah}  false moves`,JSON.stringify(counts))
}
await tilawa.dispose()
