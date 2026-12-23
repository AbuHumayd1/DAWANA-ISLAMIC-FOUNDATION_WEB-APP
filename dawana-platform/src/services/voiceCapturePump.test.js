import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createVoiceCapturePump} from './voiceCapturePump.js'
const wait=()=>new Promise(resolve=>setImmediate(resolve))
test('continuous serial inference keeps processing after first result, silence and resumed input',async()=>{
 let seen=[],active=0,max=0,clock=0
 const pump=createVoiceCapturePump({clock:()=>clock,pushAudio:async(pcm,rate)=>{active++;max=Math.max(max,active);await wait();seen.push([pcm[0],rate]);active--}})
 for(let i=1;i<=30;i++){clock+=80;pump.receive({sequence:i,samples:new Float32Array(1280).fill(i%3===0?0:.25),sampleRate:16000})}
 for(let i=0;i<35;i++)await wait()
 assert.equal(seen.length,30);assert.equal(max,1)
 assert.deepEqual(pump.snapshot(),{received:30,processed:30,capturedMs:2400,queued:0,dropped:0,inputDb:-120,lastReceivedAt:2400,lastProcessedAt:2400,startedAt:80,engineStatus:'listening',reason:null})
})
test('bounded overload stops rather than silently dropping or reordering audio',async()=>{
 let resolve;const fatal=[];const p=createVoiceCapturePump({maxQueue:2,pushAudio:()=>new Promise(r=>resolve=r),onFatal:x=>fatal.push(x)})
 const receive=n=>p.receive({sequence:n,samples:new Float32Array([0]),sampleRate:16000})
 assert.equal(receive(1),true);assert.equal(receive(2),true);assert.equal(receive(3),true);assert.equal(receive(4),false)
 resolve();await wait();assert.deepEqual(fatal,['audio-overrun']);assert.equal(p.snapshot().processed,0);assert.equal(receive(5),false)
})
test('sequence gap, inference failure and cancellation cannot revive blocked audio',async()=>{
 const errors=[];const a=createVoiceCapturePump({pushAudio:async()=>{},onFatal:x=>errors.push(x)})
 assert.equal(a.receive({sequence:2,samples:new Float32Array([1]),sampleRate:16000}),false)
 const b=createVoiceCapturePump({pushAudio:async()=>{throw Error('fail')},onFatal:x=>errors.push(x)})
 b.receive({sequence:1,samples:new Float32Array([0]),sampleRate:16000});await wait()
 assert.deepEqual(errors,['audio-overrun','inference-error']);assert.equal(b.receive({sequence:2,samples:new Float32Array([1]),sampleRate:16000}),false)
})

import vm from 'node:vm'
import fs from 'node:fs'
test('actual worklet source stays alive, batches successive render quanta and transfers silence',()=>{
 const messages=[];let Processor
 class MockProcessor{constructor(){this.port={postMessage:message=>messages.push(message)}}}
 const source=fs.readFileSync(new URL('./voiceCaptureWorklet.js',import.meta.url),'utf8')
 vm.runInNewContext(source,{AudioWorkletProcessor:MockProcessor,registerProcessor:(name,type)=>{assert.equal(name,'dawana-voice-capture');Processor=type},sampleRate:16000,Float32Array,Math})
 const worklet=new Processor()
 for(let i=0;i<300;i++){
  const input=new Float32Array(128).fill(i<100?.4:i<200?0:.2)
  const output=new Float32Array(128).fill(1)
  assert.equal(worklet.process([[input]],[[output]]),true)
  assert.ok(output.every(x=>x===0))
 }
 assert.equal(messages.length,30)
 assert.deepEqual(messages.map(x=>x.sequence),Array.from({length:30},(_,i)=>i+1))
 assert.ok(messages.every(x=>x.samples.length===1280))
 assert.ok(messages[0].samples.every(x=>x>0));assert.ok(messages[14].samples.every(x=>x===0))
 assert.ok(messages[29].samples.every(x=>x>0))
})
test('backlogged capture coalesces only contiguous audio, preserves every sample, and counts original chunks',async()=>{
 let unblock,seen=[]
 const p=createVoiceCapturePump({catchupBatch:4,pushAudio:async(pcm)=>{seen.push([...pcm]);if(seen.length===1)await new Promise(r=>unblock=r)}})
 for(let n=1;n<=7;n++)p.receive({sequence:n,samples:new Float32Array([n]),sampleRate:16000})
 unblock();for(let i=0;i<5;i++)await wait()
 assert.deepEqual(seen,[[1],[2,3,4,5],[6,7]])
 assert.equal(p.snapshot().received,7);assert.equal(p.snapshot().processed,7);assert.equal(p.snapshot().dropped,0)
})
