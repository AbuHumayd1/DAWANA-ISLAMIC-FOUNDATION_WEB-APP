import test from 'node:test'
import assert from 'node:assert/strict'
import {createVoiceDiagnosticTrace} from './voiceDiagnosticTrace.js'
test('trace is opt-in, only numeric and canonical coordinates are exported, and clear discards everything',()=>{
  let now=0;const t=createVoiceDiagnosticTrace(()=>now)
  t.add({kind:'alignment',position:1});assert.equal(t.snapshot().events.length,0)
  t.start({surah:1,start:1,end:7,token:'secret'})
  now=110
  t.add({kind:'alignment',position:2,candidate:'1:2:1',confidence:.83,reason:'accepted',audio:[1,2],words:'private',deviceId:'private',session:'private'})
  t.add({kind:'acoustics',inferenceMs:11,phoneConfidence:.73,phones:10,phonemes:['private']})
  t.add({kind:'projector-ack',sequence:1,audioToPaint:632})
  t.stop();t.add({kind:'pipeline',received:2})
  assert.deepEqual(t.snapshot().range,{surah:1,start:1,end:7})
  assert.equal(t.snapshot().events.length,3);assert.equal(t.snapshot().events[0].t,110)
  assert.doesNotMatch(JSON.stringify(t.snapshot()),/secret|private|phonemes|deviceId|session|words/)
  t.clear();assert.equal(t.snapshot().events.length,0)
})
