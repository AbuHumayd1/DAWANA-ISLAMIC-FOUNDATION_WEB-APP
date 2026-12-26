import { test } from 'node:test'
import assert from 'node:assert/strict'
import { clockReading, shouldTick } from '../components/competitions/questClock.js'

test('delayed projector and host refresh show the entire allotment until the server starts the clock',()=>{
  const pending={deadline:null,pending_clock:{id:'clock',seconds:60},server_time:100,receivedAt:100_000}
  assert.deepEqual(clockReading(pending,300_000),{seconds:60,running:false})
  const ready={deadline:365,server_time:305,receivedAt:305_000}
  assert.deepEqual(clockReading(ready,305_000),{seconds:60,running:true})
  assert.deepEqual(clockReading(ready,306_500),{seconds:59,running:true})
})
test('pending answer and paused timer stay fixed, resumed clock uses the committed remaining time',()=>{
  assert.deepEqual(clockReading({pending_remaining:18},20_000),{seconds:18,running:false})
  assert.deepEqual(clockReading({paused:true,remaining:17},20_000),{seconds:17,running:false})
  assert.deepEqual(clockReading({deadline:100,server_time:83,receivedAt:83_000},83_000),{seconds:17,running:true})
  assert.deepEqual(clockReading({deadline:null},20_000),{seconds:null,running:false})
})
test('ticking stays silent during pending or paused state and never repeats on the same second',()=>{
  assert.equal(shouldTick(null,60,true),false)
  assert.equal(shouldTick(60,60,true),false)
  assert.equal(shouldTick(60,59,true),true)
  assert.equal(shouldTick(59,57,true),true) // one click, no burst to catch up
  assert.equal(shouldTick(57,30,false),false)
  assert.equal(shouldTick(1,0,true),false)
})
