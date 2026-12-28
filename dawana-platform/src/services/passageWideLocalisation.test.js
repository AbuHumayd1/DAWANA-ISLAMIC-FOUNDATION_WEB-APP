import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import {createRequire} from 'node:module'
import {localisationWords,createPassageWideLocaliser} from './passageWideLocalisation.js'
import {createRehearsalPassageTracking} from './rehearsalPassageTracking.js'
const require=createRequire(import.meta.url)
const reference=JSON.parse(fs.readFileSync(require.resolve('@tilawa/core/assets/ref-v3.json'),'utf8'))
const declared={surah:1,fromAyah:2,toAyah:7}
const words=localisationWords(reference,declared,25)
const mapping=new Map();let start=0
for(const a of reference.ayahs.filter(a=>a.s===1&&a.a>=2&&a.a<=7)){mapping.set('1:'+a.a,{start,count:a.w.length});start+=a.w.length}
const map={declared,mapping,words:reference.ayahs.filter(a=>a.s===1&&a.a>=2&&a.a<=7).flatMap(a=>a.w)}
function stream(){
 let frame=0
 return {
  phrase(text,confidence=.98){
   // Synthetic decoded phoneme evidence, not a recording or a claimed
   // microphone benchmark. Every token has an increasing audio timestamp.
   return [...text].map(p=>({inventory:'tilawa-atomic-v3',frameMs:40,phonemes:[{p,start:frame,end:frame++,conf:confidence}]}))
  },
  get time(){return frame*40}
 }
}
function phrase(list,indexes){return indexes.map(n=>list[n].forms[0]).join('|')+'|'}
function collect(localiser,cells){return cells.flatMap(e=>localiser.push(e))}
test('maps all selected canonical coordinates with connected and isolated forms',()=>{
 assert.equal(words.length,25)
 assert.deepEqual(words[0].word,{surah:1,ayah:2,word:1})
 assert.deepEqual(words.at(-1).word,{surah:1,ayah:7,word:9})
 assert.equal(localisationWords(reference,declared,24),null)
 assert.equal(localisationWords(reference,null,25),null)
})
test('passage-wide matching on a continuous stream finds a distant immediate restart',()=>{
 const x=stream(),l=createPassageWideLocaliser(words)
 const end=collect(l,x.phrase(phrase(words,[21,22,23,24])))
 assert.equal(end.at(-1).position,24)
 // No silence, reset, or audio replay. The model may merge a boundary;
 // matching the phoneme suffix also handles that.
 const restart=collect(l,x.phrase(words[0].forms[0]+words[1].forms[0]+'|'))
 assert.equal(restart.at(-1).position,1)
 l.commit(restart.at(-1))
 assert.equal(collect(l,x.phrase(phrase(words,[2,3]))).at(-1).position,3)
 assert.equal(collect(l,x.phrase(phrase(words,[9,10,11]))).at(-1).position,11)
})
test('does not disambiguate identical refrains by proximity or a single repeated word',()=>{
 const r=localisationWords(reference,{surah:55,fromAyah:11,toAyah:20},43),l=createPassageWideLocaliser(r),x=stream()
 assert.deepEqual(collect(l,x.phrase(phrase(r,[9,10,11,12]))),[])
 const next=collect(l,x.phrase(phrase(r,[13,14])))
 assert.equal(next.at(-1).position,14)
})
test('rejects weak foreign and replayed phoneme evidence and boundary-only updates',()=>{
 const l=createPassageWideLocaliser(words),x=stream()
 assert.deepEqual(collect(l,x.phrase(phrase(words,[0,1]),.2)),[])
 assert.deepEqual(collect(l,x.phrase('~~~~~~~|')),[])
 const cells=x.phrase(phrase(words,[3,4,5,6]))
 assert.ok(collect(l,cells).length>0)
 assert.deepEqual(collect(l,cells),[])
 assert.deepEqual(collect(l,x.phrase('||||')),[])
})
test('backward localisation replaces old forward context without restarting audio',()=>{
 const x=stream(),updates=[],replayed=[]
 let freshStarts=0,disposed=0
 const t=createRehearsalPassageTracking({map,words,initialPosition:24,emit:e=>updates.push(e),
   createForwardTracker(){freshStarts++;return {push(cell){replayed.push(...cell.phonemes);return []},dispose(){disposed++}}}})
 const cells=x.phrase(phrase(words,[0,1]))
 t.process(cells,[])
 assert.equal(updates.at(-1).position,1)
 assert.equal(updates.at(-1).epoch,1)
 assert.equal(freshStarts,1)
 const stale={type:'position',state:'locked',timeMs:x.time+80,observed:[{word:words[24].word,confidence:1,per:0}]}
 t.process([], [stale])
 assert.equal(updates.at(-1).position,1)
 t.process(x.phrase(phrase(words,[2,3,4,5])),[])
 assert.equal(updates.at(-1).position,5)
 t.process(x.phrase(phrase(words,[0,1])),[])
 assert.equal(updates.at(-1).position,1)
 assert.equal(updates.at(-1).epoch,2)
 assert.equal(freshStarts,2);assert.equal(disposed,1)
 assert.ok(replayed.length>0)
 t.close();assert.equal(disposed,2)
})
test('sequential forward gate retains actual adjacent SDK positions and rejects unsupported rewind',()=>{
 const updates=[],x=stream()
 const t=createRehearsalPassageTracking({map,words,initialPosition:0,emit:e=>updates.push(e),createForwardTracker(){assert.fail('no acoustic relocation')}})
 const event=(position,timeMs)=>({type:'position',state:'locked',timeMs,observed:[{word:words[position].word,confidence:.99,per:0}]})
 t.process([], [event(1,100),event(2,200),event(1,300),event(24,400),event(3,500)])
 assert.deepEqual(updates.map(x=>x.position),[1,2,3])
 t.process(x.phrase('~~~|'),[])
 assert.equal(updates.length,3)
})
test('very old phonemes cannot complete a false phrase across a long interruption',()=>{
 const l=createPassageWideLocaliser(words),x=stream()
 assert.deepEqual(collect(l,x.phrase(phrase(words,[0]))),[])
 for(const cell of x.phrase(phrase(words,[1])))for(const phone of cell.phonemes){phone.start+=400;phone.end+=400;assert.deepEqual(l.push(cell),[])}
})
