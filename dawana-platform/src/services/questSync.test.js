import test from 'node:test'
import assert from 'node:assert/strict'
import { createRefreshLoop, openCompetitionWakeup, competitionRefreshDelay } from '../components/competitions/questSync.js'
import { postOperationsData, signOut, primeCompetitionCsrf, getOperationsData } from './operationsApi.js'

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
  const host=openCompetitionWakeup('A',()=>{},FakeChannel)
  const display=openCompetitionWakeup('A',version=>received.push(version),FakeChannel)
  const otherDisplay=openCompetitionWakeup('B',version=>other.push(version),FakeChannel)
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
  const handle=openCompetitionWakeup('A',()=>{throw Error('unexpected')},null)
  handle.publish(2);handle.close()
  const denied=openCompetitionWakeup('A',()=>{},class { constructor(){throw Error('Denied')} })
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
test('dedicated game screens target faster start-to-start reads, with a breather and no mass-player change',()=>{
  const active=(kind,phase='question')=>({kind,phase})
  for(const phase of ['board','selection','question','answer','steal','steal_answer','reveal','between']) {
    for (const role of ['host','seat']) {
      assert.equal(competitionRefreshDelay(active('quest',phase),role,1200,100),200)
      assert.equal(competitionRefreshDelay(active('quest',phase),role,1200,600),150)
    }
  }
  for (const phase of ['board','selection','question','answer','steal','steal_answer','reveal','between']) {
    assert.equal(competitionRefreshDelay(active('quest',phase),'display',1200,0),200)
    assert.equal(competitionRefreshDelay(active('quest',phase),'display',1200,100),100)
    assert.equal(competitionRefreshDelay(active('quest',phase),'display',1200,600),75)
  }
  assert.equal(competitionRefreshDelay({...active('quest'),paused:true},'display',1200,200),75)
  assert.equal(competitionRefreshDelay(active('live'),'host',1500,150),150)
  assert.equal(competitionRefreshDelay(active('live'),'display',1200,100),200)
  assert.equal(competitionRefreshDelay(active('live','lobby'),'display',1200,150),250)
  assert.equal(competitionRefreshDelay(active('quran','reciting'),'display',650,0),150)
  for(const role of ['host','judge','display','participant']) {
    assert.equal(competitionRefreshDelay(active('quran','reciting'),role,650,150),role==='display'?75:250)
    assert.equal(competitionRefreshDelay(active('quran','ready'),role,1200,150),350)
  }
  for (const phase of ['lobby','question','reveal','finished']) {
    assert.equal(competitionRefreshDelay(active('live',phase),'player',1200,150),1200)
    assert.equal(competitionRefreshDelay(active('live',phase),'player',125,150),125)
  }
  for(const kind of ['quest','live','quran'])for(const phase of ['finished','draft'])
    assert.equal(competitionRefreshDelay(active(kind,phase),'display',1200,100),1200)
})
test('fast competition writes use the current CSRF token, clear a refused token, never replay mutations',async ctx=>{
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

test('competition CSRF warm-up shares one authenticated GET with an early click and caches no denied token',async ctx=>{
  let release
  const calls=[]
  ctx.mock.method(globalThis,'fetch',async (url,options)=>{
    calls.push({url:String(url),method:options.method,token:options.headers?.get?.('X-CSRFToken')})
    if(String(url).endsWith('/csrf/')){
      if(release===null)await new Promise(resolve=>{release=resolve})
      return Response.json({csrfToken:'warm-token'})
    }
    if(String(url).endsWith('/denied/'))return Response.json({detail:'Access denied'},{status:403})
    return Response.json({version:1})
  })
  await signOut()
  calls.length=0;release=null
  const warming=primeCompetitionCsrf(new AbortController().signal)
  const click=postOperationsData('/competitions/events/synthetic/',{action:'pause'},{reuseCsrf:true})
  await Promise.resolve()
  assert.equal(calls.length,1,'early click joins warm-up instead of duplicate CSRF fetch')
  release();await Promise.all([warming,click])
  assert.equal(calls.filter(call=>call.url.endsWith('/csrf/')).length,1)
  assert.equal(calls.at(-1).token,'warm-token')
  await signOut()
  calls.length=0
  const abandoned=new AbortController()
  release=null
  const pending=primeCompetitionCsrf(abandoned.signal)
  abandoned.abort();release();await pending
  await postOperationsData('/competitions/events/synthetic/',{action:'next'},{reuseCsrf:true})
  assert.equal(calls.filter(call=>call.url.endsWith('/csrf/')).length,2,'aborted warm-up cannot set the token')
  await signOut()
  calls.length=0;release=null
  const denied=primeCompetitionCsrf(new AbortController().signal)
  await assert.rejects(getOperationsData('/denied/'),/Access denied/)
  release();await denied
  await postOperationsData('/competitions/events/synthetic/',{action:'next'},{reuseCsrf:true})
  assert.equal(calls.filter(call=>call.url.endsWith('/csrf/')).length,2,'permission denial invalidates a pending warm-up')
})
