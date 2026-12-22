import test from 'node:test'
import assert from 'node:assert/strict'
import { createStatePoll } from '../components/competitions/competitionApi.js'

test('polling retains private projection only in the effect scope and refreshes server clock', async()=>{
  const paths=[]
  const replies=[
    {version:3, sync_revision:'abc', server_time:1, passage:{lines:['word']}},
    {unchanged:true,sync_revision:'abc',server_time:2,version:4},
    new Error('Disconnected'),
    {version:4,sync_revision:'def',server_time:3,phase:'finished'},
  ]
  const get=createStatePoll(async path=>{paths.push(path);const x=replies.shift();if(x instanceof Error)throw x;return x})
  assert.equal((await get('/scope/?edition=1')).server_time,1)
  assert.deepEqual(await get('/scope/?edition=1'),{version:4,sync_revision:'abc',server_time:2,passage:{lines:['word']}})
  await assert.rejects(get('/scope/?edition=1'))
  assert.deepEqual(await get('/scope/?edition=1'),{version:4,sync_revision:'def',server_time:3,phase:'finished'})
  assert.deepEqual(paths,['/scope/?edition=1&sync=full','/scope/?edition=1&sync=abc','/scope/?edition=1&sync=abc','/scope/?edition=1&sync=full'])
})

test('a fresh role effect requests full state and cannot accept an unmatched heartbeat', async()=>{
  const request=createStatePoll(async path=>{
    assert.equal(path,'/new-scope/?sync=full')
    return {unchanged:true,sync_revision:'other-role',server_time:2}
  })
  await assert.rejects(request('/new-scope/'))
})

test('a stale compact event version cannot advance an in-memory projection', async()=>{
  const replies=[
    {version:9,sync_revision:'abc',server_time:1},
    {unchanged:true,sync_revision:'abc',server_time:2,version:8},
    {version:10,sync_revision:'def',server_time:3},
  ]
  const paths=[]
  const poll=createStatePoll(async path=>{paths.push(path);return replies.shift()})
  await poll('/scope/')
  await assert.rejects(poll('/scope/'))
  assert.equal((await poll('/scope/')).version,10)
  assert.deepEqual(paths,['/scope/?sync=full','/scope/?sync=abc','/scope/?sync=full'])
})
