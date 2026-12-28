import test from 'node:test'
import assert from 'node:assert/strict'
import { createStatePoll, publicGame } from '../components/competitions/competitionApi.js'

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

test('tracking-only delta merges only into the same authorized cached projection', async()=>{
  const paths=[]
  const replies=[
    {version:3,sync_revision:'aaa',tracking_base:'host-base',server_time:1,passage:{lines:[['word']]},tracking:{position:0},my_question:{scores:{Voice:10}}},
    {version:4,sync_revision:'bbb',tracking_base:'host-base',tracking_only:true,server_time:2,tracking:{position:2}},
    {version:5,sync_revision:'ccc',tracking_base:'wrong-role',tracking_only:true,server_time:3,tracking:{position:4}},
    {version:6,sync_revision:'ddd',server_time:4,phase:'finished'}
  ]
  const poll=createStatePoll(async path=>{paths.push(path);return replies.shift()})
  await poll('/private/')
  const moved=await poll('/private/')
  assert.deepEqual(moved.tracking,{position:2})
  assert.deepEqual(moved.my_question,{scores:{Voice:10}})
  assert.ok(moved.passage)
  await assert.rejects(poll('/private/'))
  assert.equal((await poll('/private/')).phase,'finished')
  assert.deepEqual(paths,['/private/?sync=full','/private/?sync=aaa&tracking_base=host-base','/private/?sync=bbb&tracking_base=host-base','/private/?sync=full'])
})

test('projector keeps one URL and stable CORS header names through changing revisions and recovery',async()=>{
  const calls=[]
  const replies=[
    {version:1,sync_revision:'r1',tracking_base:'b1',server_time:1,tracking:{position:0}},
    {version:2,sync_revision:'r2',tracking_base:'b1',tracking_only:true,server_time:2,tracking:{position:1}},
    new Error('network'),
    {version:3,sync_revision:'r3',server_time:3,phase:'finished'},
  ]
  const poll=createStatePoll(async(path,headers)=>{calls.push({path,headers});const next=replies.shift();if(next instanceof Error)throw next;return next},{stableUrl:true})
  await poll('/play/id/')
  assert.equal((await poll('/play/id/')).tracking.position,1)
  await assert.rejects(poll('/play/id/'))
  await poll('/play/id/')
  assert.deepEqual(calls.map(x=>x.path),Array(4).fill('/play/id/'))
  assert.deepEqual(calls.map(x=>x.headers['X-Competition-Sync']),['full','r1','r2','full'])
  assert.deepEqual(calls.map(x=>x.headers['X-Competition-Tracking-Base']),['','b1','b1',''])
  for(const {headers} of calls)assert.equal(Object.keys(headers).length,3)
})


test('public projector uses server no-store and reusable preflight only for stable GETs',async ctx=>{
  const calls=[]
  ctx.mock.method(globalThis,'fetch',async(url,options)=>{
    calls.push({url,options})
    return Response.json({version:1},{headers:{'Cache-Control':'no-store'}})
  })
  const headers={'X-Competition-Sync':'full','X-Competition-Tracking-Base':'','X-Competition-Heartbeat':''}
  await publicGame('/play/synthetic/','test',null,undefined,headers)
  await publicGame('/play/synthetic/?sync=full','test',null)
  await publicGame('/play/synthetic/','test',{action:'select'})
  assert.equal(calls[0].options.cache,'default')
  assert.equal(calls[0].options.headers.Authorization,'Bearer test')
  assert.equal(calls[1].options.cache,'no-store')
  assert.equal(calls[2].options.cache,'no-store')
  assert.equal(calls[2].options.method,'POST')
})

test('older backend CORS rejection falls back to legacy GET without replaying writes',async()=>{
  const calls=[]
  const poll=createStatePoll(async(path,headers)=>{
    calls.push({path,headers})
    if(headers)throw new TypeError('Failed to fetch')
    return {version:1,sync_revision:'legacy',server_time:1}
  },{stableUrl:true})
  await poll('/play/id/')
  await poll('/play/id/')
  assert.deepEqual(calls.map(x=>x.path),['/play/id/','/play/id/?sync=full','/play/id/?sync=legacy'])
})
