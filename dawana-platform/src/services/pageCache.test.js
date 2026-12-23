import test from 'node:test'
import assert from 'node:assert/strict'
import { recallPage, rememberPage, forgetPages, postOperationsData } from './operationsApi.js'

test('remembered pages are bounded and dropped on any change', async context => {
  forgetPages()
  for (let index = 0; index < 31; index += 1) rememberPage(`/page/${index}`, { index })
  assert.equal(recallPage('/page/0'), null)
  assert.deepEqual(recallPage('/page/30'), { index: 30 })
  context.mock.method(globalThis, 'fetch', async () => new Response('{"csrfToken":"t"}', { headers: { 'Content-Type': 'application/json' } }))
  await postOperationsData('/check-in/', {})
  assert.equal(recallPage('/page/30'), null)
})
