import test from 'node:test'
import assert from 'node:assert/strict'
import { clearJudgeInvite, judgeInviteLink, judgeRequest, readJudgeInvite } from '../components/competitions/competitionApi.js'

test('judge invites keep the token in the fragment and refresh from this tab only', t => {
  const location = new URL('https://example.com/dic/competition/judges/session-a?lang=en#token=test-token')
  const data = new Map()
  t.mock.method(globalThis, 'fetch', () => assert.fail('A link must not issue a request'))
  globalThis.window = {
    location,
    history: { replaceState: (_state, _title, path) => { location.href = new URL(path, location.origin).href } },
  }
  globalThis.sessionStorage = {
    getItem: key => data.get(key) ?? null,
    setItem: (key, value) => data.set(key, value),
    removeItem: key => data.delete(key),
  }
  t.after(() => { delete globalThis.window; delete globalThis.sessionStorage })
  assert.equal(judgeInviteLink('session-a','test-token'), 'https://example.com/dic/competition/judges/session-a#token=test-token')
  assert.equal(readJudgeInvite('session-a'), 'test-token')
  assert.equal(location.hash,'')
  assert.equal(location.search,'?lang=en')
  assert.equal(readJudgeInvite('session-a'), 'test-token')
  assert.equal(readJudgeInvite('session-b'), null)
  clearJudgeInvite('session-a')
  assert.equal(readJudgeInvite('session-a'), null)
})

test('invited judges use only the judge endpoint and send no login cookies', async t => {
  const fetch = t.mock.method(globalThis,'fetch', async () => Response.json({version: 5}))
  assert.deepEqual(await judgeRequest('session-a/', { action:'complete_question' }, undefined, 'test-token'), {version: 5})
  assert.equal(fetch.mock.callCount(), 1)
  const [[url, options]] = fetch.mock.calls.map(call => call.arguments)
  assert.equal(url, '/api/v1/dic/competitions/judges/session-a/')
  assert.equal(options.method,'POST')
  assert.equal(options.credentials,'omit')
  assert.equal(options.cache,'no-store')
  assert.equal(options.headers.Authorization, 'Bearer test-token')
})
