import test from 'node:test'
import assert from 'node:assert/strict'
import { createCheckInPageReader, sameCheckInScope } from './checkInPages.js'
import { checkInPath } from './checkIn.js'

const p = n => checkInPath('', '', n)
const deferred = () => { let resolve, reject; const promise = new Promise((a,b) => { resolve=a; reject=b }); return { promise, resolve, reject } }

test('prefetch and foreground share one request, previous/next are ready without another GET', async () => {
  let calls = 0
  const pending = deferred()
  const reader = createCheckInPageReader(async path => { calls++; return path === p(2) ? pending.promise : { path } }, () => 1)
  await reader.read(p(1))
  const preload = reader.read(p(2))
  const click = reader.read(p(2))
  assert.equal(preload, click)
  pending.resolve({ path: p(2) })
  await click
  assert.deepEqual(reader.peek(p(2)), { path: p(2) })
  await reader.read(p(1))
  assert.equal(calls, 2)
})

test('snapshots are bounded and expire; invalidation removes all previous pages', async () => {
  let clock = 0, generation = 0, calls = 0
  const reader = createCheckInPageReader(async path => ({ path, calls: ++calls }), () => generation, () => clock)
  for (const page of [1,2,3,4]) await reader.read(p(page))
  assert.equal(reader.peek(p(1)), null)
  assert.ok(reader.peek(p(2)))
  clock = 15000
  assert.equal(reader.peek(p(4)), null)
  await reader.read(p(4))
  generation++
  assert.equal(reader.peek(p(4)), null)
  assert.equal((await reader.read(p(4))).calls, 6)
  reader.clear()
  assert.equal(reader.peek(p(4)), null)
})

test('late reads cannot repopulate after permission/session change or mutation', async () => {
  let generation=0
  const pending = deferred()
  const reader = createCheckInPageReader(() => pending.promise, () => generation)
  const stale = reader.read(p(1))
  generation++
  pending.resolve({ private: true })
  await assert.rejects(stale, { name: 'AbortError' })
  assert.equal(reader.peek(p(1)), null)
  const second = deferred()
  const next = createCheckInPageReader(() => second.promise, () => generation)
  const aborted = next.read(p(2))
  next.clear()
  second.resolve({ old: true })
  await assert.rejects(aborted, { name: 'AbortError' })
  assert.equal(next.peek(p(2)), null)
})

test('uncached navigation can retain only the same view, edition and search scope', () => {
  assert.equal(sameCheckInScope(p(1),p(2)), true)
  assert.equal(sameCheckInScope(p(1),checkInPath('', 'other', 2)), false)
  assert.equal(sameCheckInScope(p(1),checkInPath('41','',2,'history')), false)
  assert.equal(sameCheckInScope(checkInPath('41','',1,'history'),checkInPath('42','',2,'history')), false)
})
