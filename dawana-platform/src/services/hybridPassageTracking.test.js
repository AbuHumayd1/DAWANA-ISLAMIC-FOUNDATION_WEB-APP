import test from 'node:test'
import assert from 'node:assert/strict'
import {createHybridPassageTracking} from './hybridPassageTracking.js'
const forms=['بaتaكa','مaكaتa','كaمaبa','تaبaمa']
const words=forms.map((form,i)=>({word:{surah:1,ayah:i+1,word:1},forms:[form]}))
const map={declared:{surah:1,fromAyah:1,toAyah:4},words:forms,mapping:new Map(words.map((w,i)=>['1:'+w.word.ayah,{start:i,count:1}]))}
const inv={vocab:[{char:''},{char:'|'},{char:'ب'},{char:'ت'},{char:'ك'},{char:'م'},{char:'a'}]}
function cell(p,start){return {frameMs:40,phonemes:[{p,start,end:start,conf:.98}],posteriors:{k:1,startFrame:start,nFrames:1,ids:[inv.vocab.findIndex(v=>v.char===p)],probs:[.98]}}}
test('hybrid retains baseline forward, verifies new older run with fresh contiguous frames and ignores stale initial tracker',()=>{
 let positions=[],replay=[],first,frame=0
 const t=createHybridPassageTracking({map,words,inventory:inv,initialPosition:0,ctc:false,emit:e=>positions.push(e),createForwardTracker(w){first=w;return {push(e){replay.push(e);return []},dispose(){}}}})
 const event=(position,timeMs)=>({type:'position',timeMs,state:'locked',observed:[{word:words[position].word,confidence:.98,per:0}]})
 t.process([cell('~',frame++)],[event(1,20)])
 t.process([cell('~',frame++)],[event(2,60)])
 t.process([cell('~',frame++)],[event(3,100)])
 assert.deepEqual(positions.map(e=>e.position),[1,2,3])
 for(const p of forms[0]+'|')t.process([cell(p,frame++)],[])
 assert.equal(positions.at(-1).position,0);assert.equal(positions.at(-1).epoch,1)
 assert.equal(first.ayah,1)
 assert.ok(replay.length>=2)
 for(let i=1;i<replay.length;i++)assert.equal(replay[i].posteriors.startFrame,replay[i-1].posteriors.startFrame+replay[i-1].posteriors.nFrames)
 t.process([cell('~',frame++)],[event(3,frame*40)])
 assert.equal(positions.at(-1).position,0)
 t.close()
})
