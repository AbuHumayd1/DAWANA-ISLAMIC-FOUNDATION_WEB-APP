import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { unreadReplyCount } from './welfareNotifications.js'
test('unread reply counts exclude viewed and repeated reply IDs',()=>{
  assert.equal(unreadReplyCount(['a','a','b','c'],new Set(['a'])),2)
  assert.equal(unreadReplyCount(['a'],new Set(['a'])),0)
})
test('camper app launches at portal and caches only static build assets',()=>{
  const manifest=JSON.parse(fs.readFileSync(new URL('../../public/dic-camper.webmanifest',import.meta.url),'utf8'))
  assert.equal(manifest.start_url,'/dic/participant')
  assert.equal(manifest.display,'standalone')
  const worker=fs.readFileSync(new URL('../../public/dic-camper-sw.js',import.meta.url),'utf8')
  assert.match(worker,/request.method !== 'GET'/)
  assert.match(worker,/request.mode === 'navigate'/)
  assert.match(worker,/private\|no-store/)
  assert.match(worker,/staticAsset\(new URL\(request.url\)\)/)
})
