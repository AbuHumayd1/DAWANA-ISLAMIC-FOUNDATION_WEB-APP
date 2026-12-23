import test from 'node:test'
import assert from 'node:assert/strict'
import {BroadcastChannel} from 'node:worker_threads'
import {PROTOCOL,MAX_SAMPLES,indexVerifiedVerses,selectVerifiedPassage,rehearsalChannelName,
  previewProjectorToken,snapshotPacket,parseSnapshot,ackPacket,createProjectorMetrics,p95} from './voiceRehearsalProjection.js'

// Synthetic word layout exercises protocol boundaries; the exact Quran source
// is independently checked by the existing Hafs tests and preview import.
const verses=[[1,'1:1',1,[[0,['one','two']]]],[1,'1:2',1,[[0,['three']],[1,['four']]]],
  [1,'2:1',2,[[2,['other']]]]]
const index=indexVerifiedVerses(verses),range={surah:1,start:1,end:2}
test('verified ranges preserve word boundaries and do not cross or invent ayahs',()=>{
  assert.deepEqual(selectVerifiedPassage(index,range),{start:'1:1',end:'1:2',lines:[['one','two','three'],['four']],ayah_starts:[[0,'1:1'],[2,'1:2']]})
  for(const bad of [{surah:1,start:1,end:3},{surah:2,start:1,end:21},{surah:1,start:0,end:1},{surah:3,start:1,end:1},{surah:'1',start:1,end:2}]){
    assert.equal(selectVerifiedPassage(index,bad),null)
  }
  assert.equal(selectVerifiedPassage(indexVerifiedVerses([[1,'1:1',1,[[0,Array(401).fill('word')]]]]),{surah:1,start:1,end:1}),null)
  assert.equal(selectVerifiedPassage(indexVerifiedVerses([[1,'1:2',1,[[0,['word']]]]]),{surah:1,start:1,end:1}),null)
})
test('only coordinates, mode and numeric timing travel; malformed or stale display updates are ignored',()=>{
  const packet=snapshotPacket({sequence:2,selection:{...range,secret:'host'},tracking:{position:3,paused:false,mode:'automatic',session:'private',transcript:'never'},wordCount:4,sentAt:1000})
  assert.deepEqual(packet,{protocol:PROTOCOL,type:'snapshot',sequence:2,selection:range,position:3,paused:false,mode:'automatic',sentAt:1000})
  const parsed=parseSnapshot(packet,index,1)
  assert.deepEqual(parsed.passage.lines,[['one','two','three'],['four']])
  assert.equal(parsed.tracking.position,3)
  assert.equal(parseSnapshot(packet,index,2),null)
  assert.equal(parseSnapshot({...packet,audio:'forbidden'},index,1),null)
  assert.equal(parseSnapshot({...packet,selection:{...range,participant:'not allowed'}},index,1),null)
  assert.equal(parseSnapshot({...packet,position:99},index,1),null)
  assert.equal(snapshotPacket({sequence:1,selection:range,tracking:{position:4},wordCount:4,sentAt:1000}),null)
})
test('channel fragment is validated and unrelated tabs have distinct local rooms',()=>{
  const a='12345678-1234-1234-1234-123456789abc',b='22345678-1234-1234-1234-123456789abc'
  assert.notEqual(rehearsalChannelName(a),rehearsalChannelName(b))
  assert.equal(previewProjectorToken('#projector='+a),a)
  assert.equal(previewProjectorToken('#projector=bad'),'invalid')
  assert.equal(previewProjectorToken(''),null)
})
test('real Node BroadcastChannel carries only a private projector state and measured acknowledgement',async()=>{
  const token=crypto.randomUUID(),host=new BroadcastChannel(rehearsalChannelName(token)),display=new BroadcastChannel(rehearsalChannelName(token)),unrelated=new BroadcastChannel(rehearsalChannelName(crypto.randomUUID()))
  let leaked=false;unrelated.onmessage=()=>{leaked=true}
  const before=performance.timeOrigin+performance.now()
  const packet=snapshotPacket({sequence:1,selection:range,tracking:{position:2,mode:'manual'},wordCount:4,sentAt:before})
  const metrics=createProjectorMetrics()
  metrics.sent(packet)
  try{
    await new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(Error('No local projector ACK')),2000)
      display.onmessage=event=>{
        const receivedAt=performance.timeOrigin+performance.now()
        assert.equal(parseSnapshot(event.data,index).tracking.position,2)
        // Node has no paint engine: simulate a receive-to-paint delay here.
        setTimeout(()=>display.postMessage(ackPacket(event.data.sequence,receivedAt,performance.timeOrigin+performance.now())),10)
      }
      host.onmessage=event=>{
        assert.equal(metrics.ack(event.data,performance.timeOrigin+performance.now()),true)
        clearTimeout(timer);resolve()
      }
      host.postMessage(packet)
    })
    assert.equal(metrics.summary().count,1)
    assert.ok(metrics.summary().latest.paint>=0)
    assert.equal(leaked,false)
  }finally{host.close();display.close();unrelated.close()}
})
test('ACK statistics are bounded, ignore stale/invalid ACKs and do not confuse manual with audio evidence',()=>{
  const metrics=createProjectorMetrics()
  for(let n=1;n<=MAX_SAMPLES+5;n++){
    const packet=snapshotPacket({sequence:n,selection:range,tracking:{position:2,mode:'automatic'},wordCount:4,sentAt:1000+n*50})
    metrics.sent(packet,{position:2,audioEventAt:packet.sentAt-10})
    assert.equal(metrics.ack(ackPacket(n,packet.sentAt+3,packet.sentAt+19),packet.sentAt+22),true)
    assert.equal(metrics.ack(ackPacket(n,packet.sentAt+3,packet.sentAt+19),packet.sentAt+22),false)
  }
  const summary=metrics.summary()
  assert.equal(summary.count,MAX_SAMPLES)
  assert.equal(summary.audioCount,MAX_SAMPLES)
  assert.deepEqual(summary.p95,{transport:3,paint:16,delivery:19,roundTrip:22,audioToPaint:29})
  const packet=snapshotPacket({sequence:999,selection:range,tracking:{position:2,mode:'manual'},wordCount:4,sentAt:50000})
  metrics.sent(packet,{position:2,audioEventAt:49990})
  assert.equal(metrics.ack(ackPacket(999,50003,50019),50022),true)
  assert.equal(metrics.summary().latest.audioToPaint,undefined)
  const invalid={...packet,sequence:1000,sentAt:51000}
  metrics.sent(invalid)
  assert.equal(metrics.ack(ackPacket(1000,50998,51020),51022),false)
  metrics.sent({...packet,sequence:1001,sentAt:52000})
  assert.ok(metrics.summary(90000).missed>=2)
  metrics.clear();assert.equal(metrics.summary().count,0)
  assert.equal(p95([]),null)
})
