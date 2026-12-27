import test from 'node:test'
import assert from 'node:assert/strict'
import { recallPage, peekCheckInBootstrap, takeCheckInBootstrap, rememberPage, forgetPages, pageCacheGeneration, getOperationsUser, postOperationsData } from './operationsApi.js'

test('remembered pages are bounded and dropped on any change', async context => {
  forgetPages()
  for (let index = 0; index < 31; index += 1) rememberPage(`/page/${index}`, { index })
  assert.equal(recallPage('/page/0'), null)
  assert.deepEqual(recallPage('/page/30'), { index: 30 })
  context.mock.method(globalThis, 'fetch', async () => new Response('{"csrfToken":"t"}', { headers: { 'Content-Type': 'application/json' } }))
  await postOperationsData('/check-in/', {})
  assert.equal(recallPage('/page/30'), null)
})

test('a revoked cache generation cannot be repopulated by late responses', () => {
  forgetPages()
  const generation = pageCacheGeneration()
  rememberPage('/private', { name: 'first account' }, generation)
  forgetPages()
  rememberPage('/private', { name: 'late first account' }, generation)
  assert.equal(recallPage('/private'), null)
})

test('new account profile lookup discards private pages before request', async context => {
  rememberPage('/private', { private: 'first account' })
  context.mock.method(globalThis, 'fetch', async () => {
    assert.equal(recallPage('/private'), null)
    return new Response('{"id":2}', { headers: { 'Content-Type': 'application/json' } })
  })
  assert.deepEqual(await getOperationsUser(), { id: 2 })
})

test('check-in bootstrap shares authenticated profile request and is consumed once', async context => {
  const path = '/check-in/?page=2&search=Synthetic'
  const data = { results: [{ name: 'Synthetic' }], page: 2 }
  const calls = []
  context.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push({url, options})
    return Response.json({id: 7, can_access_campsite: true, check_in_bootstrap: data})
  })
  const profile = await getOperationsUser({checkIn: path})
  assert.deepEqual(profile, {id:7, can_access_campsite:true})
  assert.equal(calls.length, 1)
  assert.match(calls[0].url, /auth\/me\/\?bootstrap=check-in&page=2&search=Synthetic$/)
  assert.equal(calls[0].options.cache, 'no-store')
  assert.deepEqual(peekCheckInBootstrap(path), data)
  assert.deepEqual(takeCheckInBootstrap(path), data)
  assert.equal(takeCheckInBootstrap(path), null)
})

test('late bootstrap after session change and non-campsite bootstrap cannot populate cache', async context => {
  const path = '/check-in/?page=1'
  let release
  context.mock.method(globalThis, 'fetch', () => new Promise(resolve => {release=resolve}))
  const pending = getOperationsUser({checkIn:path})
  forgetPages()
  release(Response.json({id:1,can_access_campsite:true,check_in_bootstrap:{results:[{name:'Private'}]}}))
  await pending
  assert.equal(peekCheckInBootstrap(path),null)
  globalThis.fetch = async () => Response.json({id:2,can_access_campsite:false,check_in_bootstrap:{results:[{name:'Private'}]}})
  await getOperationsUser({checkIn:path})
  assert.equal(peekCheckInBootstrap(path),null)
})

test('older backend and failed bootstrap recover without stale data', async context => {
  const path = '/check-in/?page=1'
  const calls=[]
  context.mock.method(globalThis, 'fetch', async url => {
    calls.push(url)
    return calls.length === 1 ? Response.json({detail:'Temporary failure'}, {status:503}) : Response.json({id:3, can_access_campsite:true})
  })
  assert.deepEqual(await getOperationsUser({checkIn:path}),{id:3,can_access_campsite:true})
  assert.equal(calls.length,2)
  assert.ok(calls[1].endsWith('/auth/me/'))
  assert.equal(peekCheckInBootstrap(path),null)
})
