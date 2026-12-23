import test from 'node:test'
import assert from 'node:assert/strict'
import {recognitionThreads,retrySingleThread} from './voiceRecognitionRuntime.js'
test('two WASM threads only in isolated private rehearsal on a capable device',()=>{
  assert.equal(recognitionThreads({rehearsal:true,isolated:true,cores:4}),2)
  assert.equal(recognitionThreads({rehearsal:true,isolated:true,cores:64}),2)
  for(const options of [{rehearsal:false,isolated:true,cores:16},{rehearsal:true,isolated:false,cores:16},{rehearsal:true,isolated:true,cores:2},{rehearsal:true,isolated:true,cores:NaN},{rehearsal:true,isolated:true,cores:4,singleThread:true}]){
    assert.equal(recognitionThreads(options),1)
  }
})
test('failed two-thread start may retry once; cancellation and single-thread failure never retry',()=>{
  assert.equal(retrySingleThread(2,new AbortController().signal),true)
  const cancelled=new AbortController();cancelled.abort()
  assert.equal(retrySingleThread(2,cancelled.signal),false)
  assert.equal(retrySingleThread(1),false)
})
