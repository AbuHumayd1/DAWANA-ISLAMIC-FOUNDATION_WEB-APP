import test from 'node:test'
import assert from 'node:assert/strict'
import { examRead } from './examRead.js'

const fail = status => { throw Object.assign(new Error('failed'), { status }) }
const noop = () => {}

test('cold catalogue, roster and camper status reads recover after temporary unavailability', async () => {
  for (const kind of ['catalogue', 'roster', 'status']) {
    let attempts = 0
    const delays = []
    const output = await examRead(kind, () => ++attempts < 4 ? fail(503) : 'ok',
      new AbortController().signal, noop, delay => delays.push(delay))
    assert.equal(output, 'ok')
    assert.deepEqual(delays, [7000, 15000, 25000])
  }
})

test('never repeat commands, denied requests or throttled reads', async () => {
  for (const [kind, status] of [['launch',503], ['register',503], ['open',503], ['close',503],
    ['status',401], ['roster',403], ['catalogue',429]]) {
    let calls = 0
    await assert.rejects(examRead(kind, () => { calls++; fail(status) },
      new AbortController().signal, noop, noop), { status })
    assert.equal(calls, 1)
  }
})

test('stop after four retries and cancel outstanding timers on navigation', async () => {
  let calls = 0
  const controller = new AbortController()
  const request = () => { calls++; fail(503) }
  await assert.rejects(examRead('status', request, controller.signal, noop, noop), { status: 503 })
  assert.equal(calls, 5)
  const pending = examRead('catalogue', request, controller.signal, noop)
  controller.abort()
  await assert.rejects(pending, { name: 'AbortError' })
  assert.equal(calls, 6)
})
