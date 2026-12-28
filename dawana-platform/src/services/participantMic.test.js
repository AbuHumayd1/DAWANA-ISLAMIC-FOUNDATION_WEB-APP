import test from 'node:test'
import assert from 'node:assert/strict'
import { gatherMicIce, participantMicIceServers } from '../components/competitions/participantMic.js'

class FakePeer extends EventTarget {
  iceGatheringState='gathering'
  finish(){this.iceGatheringState='complete';this.dispatchEvent(new Event('icegatheringstatechange'))}
}
test('participant microphone uses only free public STUN, no paid relays', () => {
  assert.deepEqual(participantMicIceServers,[{urls:'stun:stun.cloudflare.com:3478'}])
})
test('ICE collection resolves on completion rather than waiting the whole timeout', async()=>{
  const peer=new FakePeer(),controller=new AbortController()
  const result=gatherMicIce(peer,controller.signal,10000)
  peer.finish()
  await result
})
test('ICE collection stops immediately on microphone cancellation', async()=>{
  const peer=new FakePeer(),controller=new AbortController()
  const result=gatherMicIce(peer,controller.signal,10000)
  controller.abort()
  await assert.rejects(result,{name:'AbortError'})
  await assert.rejects(gatherMicIce(peer,controller.signal),{name:'AbortError'})
})
test('ICE collection has a bounded fallback even when gathering does not complete', async()=>{
  await gatherMicIce(new FakePeer(),new AbortController().signal,5)
})
