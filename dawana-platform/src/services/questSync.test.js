import test from 'node:test'
import assert from 'node:assert/strict'
import { createRefreshLoop, openQuestWakeup, questPollDelay } from '../components/competitions/questSync.js'
import { postOperationsData, signOut } from './operationsApi.js'

class FakeChannel {
  static peers = new Set()
  constructor(name) { this.name=name; FakeChannel.peers.add(this) }
  postMessage(data) {
    for (const peer of FakeChannel.peers) {
      if(peer!==this && peer.name===this.name)peer.onmessage?.({data})
    }
  }
  close() { FakeChannel.peers.delete(this) }
}
test('Quest wake notifications carry only a version and stay event-scoped',()=>{
  const received=[], other=[]
  const host=openQuestWakeup('A',()=>{},FakeChannel)
  const display=openQuestWakeup('A',version=>received.push(version),FakeChannel)
  const otherDisplay=openQuestWakeup('B',version=>other.push(version),FakeChannel)
  const inspector=new FakeChannel('dic-quest-changed:A')
  const messages=[]
  inspector.onmessage=event=>messages.push(event.data)
  host.publish(4)
  host.publish({version:5,correct:2,token:'never-send'})
  assert.deepEqual(received,[4])
  assert.deepEqual(other,[])
  assert.deepEqual(messages,[{version:4}])
  display.close();host.publish(5)
  assert.deepEqual(received,[4])
  host.close();otherDisplay.close();inspector.close()
})
test('disabled or unavailable BroadcastChannel falls back safely',()=>{
  const handle=openQuestWakeup('A',()=>{throw Error('unexpected')},null)
  handle.publish(2);handle.close()
  const denied=openQuestWakeup('A',()=>{},class { constructor(){throw Error('Denied')} })
  denied.publish(2);denied.close()
})
test('wake during in-flight read queues exactly one immediate authoritative refresh',async()=>{
  let time=0, active=0,maxActive=0,reads=0,finish
  const timers=new Map()
  let key=0
  const loop=createRefreshLoop(async()=>{
    reads++;active++;maxActive=Math.max(active,maxActive)
    await new Promise(resolve=>{finish=resolve})
    active--;return 600
  },{now:()=>time,schedule:(fn,delay)=>{timers.set(++key,{fn,delay});return key},cancel:id=>timers.delete(id)})
  const first=loop.start()
  for(let i=0;i<10;i++)loop.wake()
  time=200;finish();await first
  assert.equal(timers.size,0)
  assert.equal(reads,2,'queued hint immediately starts the next read')
  time=220;loop.wake();finish();await Promise.resolve();await Promise.resolve()
  assert.equal(maxActive,1);assert.equal(reads,2)
  assert.equal([...timers.values()][0].delay,130)
  loop.stop();assert.equal(timers.size,0)
})
test('wake replaces the normal 600ms wait with a debounced prompt poll',async()=>{
  let time=0,id=0,reads=0;const timers=new Map()
  const loop=createRefreshLoop(async()=>{reads++;return 600},{now:()=>time,schedule:(fn,delay)=>{timers.set(++id,{fn,delay});return id},cancel:key=>timers.delete(key)})
  await loop.start()
  assert.equal([...timers.values()][0].delay,600)
  time=220;loop.wake();assert.equal(timers.size,0);assert.equal(reads,2)
  await Promise.resolve()
  loop.stop();assert.equal(timers.size,0)
})
test('fast polling targets Quest active phases only; other modes retain prior intervals',()=>{
  for(const phase of ['board','selection','question','answer','steal','steal_answer','reveal','between'])assert.equal(questPollDelay({kind:'quest',phase},1200),450)
  assert.equal(questPollDelay({kind:'quest',phase:'question',paused:true},1200),450)
  for(const phase of ['finished','draft'])assert.equal(questPollDelay({kind:'quest',phase},1200),1200)
  assert.equal(questPollDelay({kind:'live',phase:'question'},1200),1200)
  assert.equal(questPollDelay({kind:'quran',phase:'reciting'},650),650)
})
test('fast Quest writes use the current CSRF token, clear a refused token, never replay mutations',async ctx=>{
  const calls=[];let refuse=false
  ctx.mock.method(globalThis,'fetch',async (url,options)=>{
    calls.push({url:String(url),method:options.method,token:options.headers?.get?.('X-CSRFToken')})
    if(String(url).endsWith('/csrf/'))return Response.json({csrfToken:'synthetic-token'})
    if(refuse){refuse=false;return Response.json({detail:'Action forbidden'},{status:403})}
    return Response.json({version:1})
  })
  const path='/competitions/events/synthetic/'
  await postOperationsData(path,{action:'pause'},{reuseCsrf:true})
  await postOperationsData(path,{action:'resume'},{reuseCsrf:true})
  assert.equal(calls.filter(e=>e.url.endsWith('/csrf/')).length,1)
  assert.equal(calls.filter(e=>e.method==='POST').every(e=>e.token==='synthetic-token'),true)
  refuse=true
  await assert.rejects(postOperationsData(path,{action:'resolve'},{reuseCsrf:true}),/forbidden/)
  assert.equal(calls.filter(e=>e.method==='POST').length,3)
  await postOperationsData(path,{action:'next'},{reuseCsrf:true})
  assert.equal(calls.filter(e=>e.url.endsWith('/csrf/')).length,2)
  await signOut()
  await postOperationsData(path,{action:'pause'},{reuseCsrf:true})
  assert.equal(calls.filter(e=>e.url.endsWith('/csrf/')).length,3)
})
