import test from 'node:test'
import assert from 'node:assert/strict'
import {initialVoicePipeline,reduceVoicePipeline,noteActualVoicePosition,canonicalHighlight,voiceReasonLabel} from './voicePipelineDiagnostics.js'

test('private diagnostics accept bounded pipeline fields, never transcript, audio, or unrelated metadata',()=>{
  const now=1700000000000
  const result=reduceVoicePipeline(initialVoicePipeline(),{kind:'pipeline',micStatus:'live',engineStatus:'processing',inputDb:-22,
    received:6,processed:4,queued:2,dropped:0,recognitionEvents:2,accepted:1,rejected:1,latestCandidate:'1:2:3',
    confidence:.82,per:.06,position:5,reason:'low-confidence',lastUpdateAt:now-200,sampleRate:48000,source:'mic',
    transcript:'PRIVATE',audio:new Uint8Array([1,2]),rawError:'PRIVATE',eventId:'official'},now,29)
  assert.equal(result.micStatus,'live')
  assert.equal(result.received,6)
  assert.equal(result.lastInputAt,now)
  assert.equal(result.lastProcessedAt,now)
  assert.equal(result.latestCandidate,'1:2:3')
  assert.equal(result.rejected,1)
  assert.equal(result.lastRejectedReason,'low-confidence')
  assert.deepEqual(result.observedRejections,{'low-confidence':1})
  assert.equal(result.lastUpdateAt,now-200)
  assert.doesNotMatch(JSON.stringify(result),/PRIVATE|transcript|rawError|eventId/)
})
test('unknown diagnostics, impossible values, stale counters and arbitrary text are not rendered',()=>{
  const state=reduceVoicePipeline(initialVoicePipeline(),{kind:'pipeline',received:10,rejected:2,reason:'high-per',confidence:.9},1000)
  const result=reduceVoicePipeline(state,{kind:'pipeline',received:2,rejected:1,processed:Infinity,queued:-1,inputDb:200,
    confidence:5,per:NaN,position:99999,latestCandidate:'<private transcript>',micStatus:'SECRET',
    engineStatus:'SECRET',reason:'SECRET',lastUpdateAt:1e20,sampleRate:17,source:'SECRET'},2000,29)
  assert.equal(result.received,10)
  assert.equal(result.rejected,2)
  assert.equal(result.confidence,.9)
  for(const key of ['processed','queued','inputDb','per','position','latestCandidate','lastUpdateAt','sampleRate','source'])assert.equal(result[key],null,key)
  assert.equal(result.micStatus,'unknown')
  assert.equal(result.engineStatus,'unknown')
  assert.equal(result.reason,'other')
  assert.doesNotMatch(JSON.stringify(result),/SECRET|private transcript/)
  assert.equal(voiceReasonLabel(result.reason),'Other or unclassified reason')
})
test('cumulative rejected counters and sampled reasons remain distinct; reset clears prior run',()=>{
  let state=reduceVoicePipeline(initialVoicePipeline(),{kind:'pipeline',rejected:5,reason:'low-confidence'},1000)
  state=reduceVoicePipeline(state,{kind:'pipeline',rejected:8,reason:'high-per',rejectionReasons:{'low-confidence':5,'high-per':3,'evil transcript':9}},2000)
  assert.equal(state.rejected,8)
  assert.deepEqual(state.observedRejections,{'low-confidence':1,'high-per':1})
  assert.deepEqual(state.rejectionReasons,{'low-confidence':5,'high-per':3})
  const reset=reduceVoicePipeline(state,{kind:'pipeline',reset:true,received:0,processed:0,micStatus:'requesting'},3000)
  assert.equal(reset.received,0)
  assert.equal(reset.rejected,null)
  assert.equal(reset.rejectionReasons,null)
  assert.deepEqual(reset.observedRejections,{})
})
test('actual local highlighted position is independent of candidate/engine update and only automatic updates count',()=>{
  const previous=reduceVoicePipeline(initialVoicePipeline(),{kind:'pipeline',position:5,lastUpdateAt:1000},1000)
  assert.equal(previous.actualPosition,null)
  assert.equal(noteActualVoicePosition(previous,{mode:'manual',position:2},1200,29),previous)
  const next=noteActualVoicePosition(previous,{mode:'automatic',position:2},1300,29)
  assert.equal(next.actualPosition,2)
  assert.equal(next.actualUpdateAt,1300)
  assert.equal(noteActualVoicePosition(next,{mode:'automatic',position:2},1400,29),next)
  assert.equal(noteActualVoicePosition(next,{mode:'automatic',position:99},1400,29),next)
  assert.deepEqual(canonicalHighlight({lines:[['one','two'],['three','four']],ayah_starts:[[0,'1:1'],[2,'1:2']]},3),{ref:'1:2',word:2,position:4,total:4})
  assert.equal(canonicalHighlight({lines:[['one']],ayah_starts:[[0,'1:1']]},1),null)
})
