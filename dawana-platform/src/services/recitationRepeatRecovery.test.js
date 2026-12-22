import test from 'node:test'
import assert from 'node:assert/strict'
import {createRepeatRecovery} from './recitationRepeatRecovery.js'
const end={surah:1,ayah:7,word:9}
const sound=new Float32Array(1280).fill(.05),quiet=new Float32Array(1280)
const event=(word=end)=>({type:'position',state:'locked',observed:[{word,confidence:.92,per:.02}]})
test('retains uninterrupted capture and acoustic clock through a completed passage and restart',()=>{
 const r=createRepeatRecovery(end)
 assert.equal(r.before(sound,16000),false)
 r.observe(event())
 for(let i=0;i<3;i++)assert.equal(r.before(quiet,16000),false)
 assert.equal(r.before(sound,16000),true)
 assert.equal(r.translate({timeMs:40}).timeMs,360)
 assert.equal(r.before(sound,16000),false)
 r.observe(event())
 for(let i=0;i<3;i++)r.before(quiet,16000)
 assert.equal(r.before(sound,16000),true)
 assert.equal(r.translate({timeMs:40}).timeMs,760)
})
test('silence or uncertain final coordinates never rearm or advance on their own',()=>{
 for(const e of [event({...end,word:8}),{...event(),state:'ambiguous'},{...event(),hold:'start'},{...event(),observed:[{word:end,confidence:.4,per:.02}]},null]){
   const r=createRepeatRecovery(end);r.observe(e)
   for(let i=0;i<10;i++)assert.equal(r.before(quiet,16000),false)
   assert.equal(r.before(sound,16000),false)
   assert.equal(r.translate({timeMs:80}).timeMs,80)
 }
})

test('ordinary pauses before the end and a brief breath at the end preserve decoder continuity',()=>{
 const r=createRepeatRecovery(end)
 r.observe(event({...end,word:3}))
 for(let i=0;i<5;i++)assert.equal(r.before(quiet,16000),false)
 assert.equal(r.before(sound,16000),false)
 r.observe(event())
 for(let i=0;i<2;i++)assert.equal(r.before(quiet,16000),false)
 assert.equal(r.before(sound,16000),false)
 assert.equal(r.translate({timeMs:40}).timeMs,40)
})

test('wrong recitation after the final word does not permanently disarm restart recovery',()=>{
 const r=createRepeatRecovery(end,{surah:1,fromAyah:1,toAyah:7})
 r.observe(event())
 for(let i=0;i<3;i++)r.before(quiet,16000)
 assert.equal(r.before(sound,16000),true)
 r.observe(event({surah:112,ayah:1,word:1}))
 for(let i=0;i<3;i++)r.before(quiet,16000)
 assert.equal(r.before(sound,16000),true)
 const word={surah:1,ayah:2,word:2}
 r.observe({type:'position',state:'locked',spanHold:true,observed:[{word,confidence:1,per:0,span:{start:{...word,word:1},end:word}}]})
 for(let i=0;i<3;i++)r.before(quiet,16000)
 assert.equal(r.before(sound,16000),false)
})
