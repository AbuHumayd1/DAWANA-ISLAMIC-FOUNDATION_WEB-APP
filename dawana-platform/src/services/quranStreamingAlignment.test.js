import {test} from 'node:test'
import assert from 'node:assert/strict'
import {verifiedPassageMap,lockedCanonicalPosition,recognitionTiming,streamingMovementInterval,evaluateStreamingPosition,captureRecognitionTiming} from './quranStreamingAlignment.js'

// Synthetic metadata only. Use the exact same tokens on each side to verify
// bounds; real recitation and complete Hafs reference comparison are measured separately.
const passage={lines:[['بِسۡمِ','ٱللَّهِ'],['ٱلرَّحۡمَٰنِ','ٱلرَّحِيمِ ۝١'],['ٱلۡحَمۡدُ','لِلَّهِ']],ayah_starts:[[0,'1:1'],[4,'1:2']]}
const reference=[{s:1,a:1,w:['بِسْمِ','ٱللَّهِ','ٱلرَّحْمَـٰنِ','ٱلرَّحِيمِ']},{s:1,a:2,w:['ٱلْحَمْدُ','لِلَّهِ']}]
const map=verifiedPassageMap(passage,reference)
const event=(word,extra={})=>({type:'position',state:'locked',observed:[{word,confidence:.94,per:.03}],...extra})
test('certifies source words and ayah offsets before mapping recogniser coordinates',()=>{
  assert.deepEqual(map.declared,{surah:1,fromAyah:1,toAyah:2})
  assert.equal(lockedCanonicalPosition(map,event({surah:1,ayah:1,word:4}),0),3)
  assert.equal(lockedCanonicalPosition(map,event({surah:1,ayah:2,word:2}),3),5)
  assert.equal(lockedCanonicalPosition(map,event({surah:1,ayah:1,word:2}),5),1)
  const saved=JSON.stringify(passage);assert.equal(verifiedPassageMap(passage,[reference[0],{s:1,a:2,w:['ٱلْحَمْدُ']}]),null);assert.equal(JSON.stringify(passage),saved)
  assert.equal(verifiedPassageMap(passage,[reference[0],{s:1,a:2,w:['ٱلْحَمْدُ','ٱللَّهُ']}]),null)
})
test('ignores expected positions, private checker events, low confidence, loss and out-of-passage words',()=>{
  assert.equal(lockedCanonicalPosition(map,{type:'position',state:'locked',expected:{surah:1,ayah:1,word:4},observed:[]},0),null)
  for(const extra of [{type:'checker'},{state:'ambiguous'},{state:'lost'},{hold:'start'},{spanHold:true},{observed:[{word:{surah:1,ayah:1,word:3},confidence:.1,per:.01}]},{observed:[{word:{surah:1,ayah:1,word:3},confidence:.9,per:.5}]}])assert.equal(lockedCanonicalPosition(map,event({surah:1,ayah:1,word:3},extra),0),null)
  for(const word of [{surah:2,ayah:1,word:1},{surah:1,ayah:1,word:5},{surah:1,ayah:2,word:0}])assert.equal(lockedCanonicalPosition(map,event(word),0),null)
})

// The two independently licensed Uthmani datasets sometimes differ in word
// segmentation/orthography. Reject discrepancies rather than silently changing
// Qur’anic text or pointing at the wrong word. Audit every canonical ayah.
import fs from 'node:fs'
import {createRequire} from 'node:module'
const require=createRequire(import.meta.url)
test('audits all 6236 verified Hafs ayahs against the pinned recogniser reference',()=>{
  const canonical=JSON.parse(fs.readFileSync(new URL('../../../backend/dic_competitions/hafs/verses.json',import.meta.url),'utf8'))
  const model=JSON.parse(fs.readFileSync(require.resolve('@tilawa/core/assets/ref-v3.json'),'utf8'))
  const refs=new Map(model.ayahs.map(x=>[`${x.s}:${x.a}`,x]))
  const rejected=[]
  for(const item of canonical){const id=item[1];if(!verifiedPassageMap({lines:item[3].map(row=>row[1]),ayah_starts:[[0,id]]},[refs.get(id)]))rejected.push(id)}
  assert.equal(canonical.length,6236)
  assert.deepEqual(rejected,['2:72','10:15','15:7','16:90','20:130','24:11','28:30','30:8','30:16','35:43','42:51','52:21','56:23','70:38','74:52','80:37'])
})

test('only local rehearsal accelerates movement; official cadence remains limited',()=>{
  assert.equal(streamingMovementInterval(true),0)
  for(const value of [undefined,false,null,1,'true'])assert.equal(streamingMovementInterval(value),500)
})
test('numeric timing rejects stale or invalid observations without relaxing alignment',()=>{
  assert.deepEqual(recognitionTiming(1700000000000,1000,1700000001600),{audioEventAt:1700000001000,callbackAt:1700000001600,recognitionMs:600})
  assert.equal(recognitionTiming(0,1000,4001),null)
  assert.equal(recognitionTiming(0,1000,700),null)
  assert.equal(recognitionTiming(0,-1,1),null)
  assert.equal(recognitionTiming(NaN,0,1),null)
  assert.equal(recognitionTiming(0,Infinity,1),null)
  assert.equal(recognitionTiming(0,1000,990).recognitionMs,0)
})

test('diagnostics explain every alignment rejection without changing valid coordinates',()=>{
 const word={surah:1,ayah:1,word:3}
 assert.deepEqual(evaluateStreamingPosition(map,event(word),0),{position:2,reason:'accepted'})
 assert.deepEqual(evaluateStreamingPosition(map,event(word),2),{position:2,reason:'unchanged'})
 for(const [extra,reason] of [[{state:'acquiring'},'acquiring'],[{state:'lost'},'lost'],[{state:'ambiguous'},'ambiguous'],[{hold:'start'},'hold'],[{spanHold:true},'span-hold'],[{observed:[{word,confidence:.3,per:.01}]},'low-confidence'],[{observed:[{word,confidence:.9,per:.8}]},'high-per']])assert.equal(evaluateStreamingPosition(map,event(word,extra),0).reason,reason)
 assert.equal(evaluateStreamingPosition(map,event({surah:2,ayah:1,word:1}),0).reason,'outside-passage')
})

test('audio-clock anchoring avoids false wall-clock staleness but still rejects genuine backlog',()=>{
  const captureAt=1700000030000
  assert.deepEqual(captureRecognitionTiming(10160,captureAt,9800,captureAt+60),{recognitionMs:420,audioEventAt:captureAt-360,callbackAt:captureAt+60})
  // Same capture clock, even after a long wall-time start delay.
  assert.equal(captureRecognitionTiming(10160,captureAt+60000,9800,captureAt+60060).recognitionMs,420)
  assert.equal(captureRecognitionTiming(10160,captureAt,6000,captureAt+10),null)
  assert.equal(captureRecognitionTiming(10160,captureAt,9800,captureAt+3200),null)
  assert.equal(captureRecognitionTiming(10160,captureAt,11000,captureAt+10),null)
  assert.equal(captureRecognitionTiming(10160,null,9800,captureAt),null)
})

test('rehearsal only accepts evidence-backed unique adjacent span, not ambiguous or predicted words',()=>{
 const a={surah:1,ayah:1,word:1},b={surah:1,ayah:1,word:2}
 const partial={type:'position',timeMs:900,state:'locked',spanHold:true,observed:[{word:b,span:{start:a,end:b},confidence:.55,per:.03}]}
 assert.equal(evaluateStreamingPosition(map,partial,0).position,null)
 assert.equal(evaluateStreamingPosition(map,partial,0,{rehearsal:true,previousEvidence:{position:0,timeMs:250}}).position,1)
 assert.equal(evaluateStreamingPosition(map,{...partial,state:'ambiguous'},0,{rehearsal:true,previousEvidence:{position:0,timeMs:250}}).position,null)
 assert.equal(evaluateStreamingPosition(map,{...partial,hold:'start'},0,{rehearsal:true,previousEvidence:{position:0,timeMs:250}}).position,null)
 assert.equal(evaluateStreamingPosition(map,{...partial,observed:[...partial.observed,...partial.observed]},0,{rehearsal:true,previousEvidence:{position:0,timeMs:250}}).position,null)
 assert.equal(evaluateStreamingPosition(map,{...partial,observed:[{...partial.observed[0],per:.12}]},0,{rehearsal:true,previousEvidence:{position:0,timeMs:250}}).position,null)
 assert.equal(evaluateStreamingPosition(map,{...partial,observed:[{...partial.observed[0],span:{start:a,end:a}}]},0,{rehearsal:true,previousEvidence:{position:0,timeMs:250}}).position,null)
})
test('safety: identical spans inside declared passage cannot enable relaxed contextual gate',()=>{
 const repeated=verifiedPassageMap({lines:[['بسم','الله','بسم','الله']],ayah_starts:[[0,'1:1']]},[{s:1,a:1,w:['بسم','الله','بسم','الله']}])
 const a={surah:1,ayah:1,word:1},b={surah:1,ayah:1,word:2}
 assert.equal(evaluateStreamingPosition(repeated,{type:'position',state:'locked',spanHold:true,observed:[{word:b,span:{start:a,end:b},confidence:.55,per:0}]},0,{rehearsal:true,previousEvidence:{position:0,timeMs:250}}).position,null)
})

test('rehearsal holds low-confidence positions after a break in acoustic evidence',()=>{
 const a={surah:1,ayah:1,word:1},b={surah:1,ayah:1,word:2}
 const e={type:'position',timeMs:3000,state:'locked',observed:[{word:b,span:{start:a,end:b},confidence:.55,per:.03}]}
 assert.equal(evaluateStreamingPosition(map,e,0,{rehearsal:true,previousEvidence:{position:0,timeMs:250}}).position,null)
 assert.equal(evaluateStreamingPosition(map,e,0,{rehearsal:true,previousEvidence:{position:0,timeMs:2200}}).position,1)
 assert.equal(evaluateStreamingPosition(map,e,0,{rehearsal:true}).position,null)
})


test('rehearsal can rewind from final word only with an unambiguous multi-word acoustic span',()=>{
 const words=Array.from({length:30},(_,i)=>'كلمة'+String.fromCodePoint(0x628+Math.floor(i/10),0x633+i%10))
 const ref=words.map((w,i)=>({s:1,a:i+1,w:[w]}))
 const long=verifiedPassageMap({lines:words.map(w=>[w]),ayah_starts:words.map((_,i)=>[i,'1:'+(i+1)])},ref)
 const first={surah:1,ayah:1,word:1},second={surah:1,ayah:2,word:1}
 const e={type:'position',state:'locked',timeMs:32000,observed:[{word:second,span:{start:first,end:second},confidence:.9,per:.02}]}
 assert.deepEqual(evaluateStreamingPosition(long,e,29,{rehearsal:true}),{position:1,reason:'accepted',relocalizedFrom:29})
 assert.equal(evaluateStreamingPosition(long,e,29).position,null)
 assert.equal(evaluateStreamingPosition(long,{...e,state:'ambiguous'},29,{rehearsal:true}).position,null)
 assert.equal(evaluateStreamingPosition(long,{...e,observed:[{...e.observed[0],span:{start:second,end:second}}]},29,{rehearsal:true}).position,null)
 assert.equal(evaluateStreamingPosition(long,{...e,observed:[{...e.observed[0],confidence:.7}]},29,{rehearsal:true}).position,null)
 const duplicate=[...words];duplicate[20]=words[0];duplicate[21]=words[1]
 const twin=verifiedPassageMap({lines:duplicate.map(w=>[w]),ayah_starts:duplicate.map((_,i)=>[i,'1:'+(i+1)])},duplicate.map((w,i)=>({s:1,a:i+1,w:[w]})))
 assert.equal(evaluateStreamingPosition(twin,e,29,{rehearsal:true}).position,null)
})
