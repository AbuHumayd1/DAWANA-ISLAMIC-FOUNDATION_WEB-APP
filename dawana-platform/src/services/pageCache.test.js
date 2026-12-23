import test from 'node:test'
import assert from 'node:assert/strict'
import { recallPage, rememberPage, forgetPages, pageCacheGeneration, getOperationsUser, postOperationsData } from './operationsApi.js'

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
