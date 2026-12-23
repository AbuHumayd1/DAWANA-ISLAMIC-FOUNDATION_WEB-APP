import test from 'node:test'
import assert from 'node:assert/strict'
import {createAcousticWordGraph,ctcWordCost} from './acousticWordGraph.js'
import {localisationWords} from './passageWideLocalisation.js'
const inv={vocab:[{char:''},{char:'|'},{char:'ب'},{char:'ت'},{char:'ك'},{char:'م'}]}
const words=['بaتaكa','مaكaتa','بaتaكa','كaمaبa'].map((form,i)=>({word:{surah:1,ayah:i+1,word:1},forms:[form]}))
function feed(g,forms,from=0){
 let frame=from,out=[]
 for(const s of forms){for(const p of s+'|')out.push(...g.push({frameMs:40,phonemes:[{p,start:frame,end:frame++,conf:.98}]}))}
 return {frame,out}
}
test('whole-passage graph rejects ambiguous isolated repetition but resolves distinctive context without silence',()=>{
 const g=createAcousticWordGraph(words,inv,{ctc:false})
 const first=feed(g,['بaتaكa']);assert.equal(first.out.length,0)
 const next=feed(g,['مaكaتa'],first.frame);assert.equal(next.out.at(-1)?.position,1)
 const forward=feed(g,['بaتaكa','كaمaبa'],next.frame);assert.equal(forward.out.at(-1)?.position,3)
 const back=feed(g,['بaتaكa','مaكaتa'],forward.frame);assert.equal(back.out.at(-1)?.position,1)
 assert.equal(feed(g,['مaكaتa'],0).out.length,0)
})
test('CTC constrained alignment needs actual posterior support for every emitted label',()=>{
 const frames=new Map([[0,[[0,.52],[2,.4]]],[1,[[0,.9],[2,.08]]],[2,[[3,.9],[0,.09]]]])
 assert.ok(Number.isFinite(ctcWordCost(frames,[2,3],0,2)))
 assert.equal(ctcWordCost(frames,[2,4],0,2),null)
 assert.equal(ctcWordCost(frames,[2,3],0,4),null)
})
test('connected hamzat al-wasl variant derives only from canonical wasl word',()=>{
 const a={s:1,a:1,w:['ٱلْحَمْدُ','أَكَلَ'],p:'ءaلحaمدu|ءaكaلa',o:[0,9],iso:[[],[]],waqf:[[],[]]}
 const result=localisationWords({ayahs:[a]},{surah:1,fromAyah:1,toAyah:1},2)
 assert.ok(result[0].forms.some(f=>f.startsWith('ل')))
 assert.ok(result[1].forms.every(f=>f.startsWith('ء')))
})

const alphabet=['','|','ب','a','ت','ك','ص','م','د','u','ل','ن']
const prefixInventory={vocab:alphabet.map(char=>({char}))}
function prefixTrace(wordForms,{supported=true}={}){
 const graph=createAcousticWordGraph(wordForms.map((form,i)=>({word:{surah:1,ayah:i+1,word:1},forms:[form]})),prefixInventory,{partialRelocalisation:true})
 let frame=0;const results=[]
 const feed=(p,posterior)=>{
  const row=posterior??[[alphabet.indexOf(p),.99],[0,.01]]
  const e={frameMs:40,phonemes:p?[{p,start:frame,end:frame,conf:.99}]:[],
    posteriors:{k:2,startFrame:frame++,nFrames:1,ids:row.map(x=>x[0]),probs:row.map(x=>x[1])}}
  results.push(...graph.push(e))
 }
 for(const p of 'بaتaكa|')feed(p)
 // The greedy decoder missed ṣād, but the actual acoustic posterior has
 // evidence for it. Prefix recognition must not invent it when absent.
 feed(null,[[0,supported?.60:.99],[alphabet.indexOf('ص'),supported?.40:.01]])
 for(const p of 'aمaد')feed(p)
 return results
}
test('partial backward evidence can establish the currently heard word before its boundary',()=>{
 const partial=prefixTrace(['بaتaكa','صaمaدu','لaنaلa','مaلaنa']).filter(c=>c.partial)
 assert.ok(partial.length)
 assert.ok(partial.every(c=>c.position===1&&c.depth>=2&&c.support>=9))
})
test('partial evidence cannot invent an absent acoustic label or disambiguate an identical phrase',()=>{
 assert.equal(prefixTrace(['بaتaكa','صaمaدu'],{supported:false}).filter(c=>c.partial).length,0)
 assert.equal(prefixTrace(['بaتaكa','صaمaدu','بaتaكa','صaمaدu']).filter(c=>c.partial).length,0)
})
