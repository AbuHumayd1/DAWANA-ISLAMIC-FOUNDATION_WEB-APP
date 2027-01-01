import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const source = readFileSync(new URL('../components/dic/PortalAccountAccess.jsx', import.meta.url), 'utf8')
const api = readFileSync(new URL('./participantApi.js', import.meta.url), 'utf8')

test('signed-in camper account settings expose current-password change rather than OTP recovery', () => {
  assert.match(source, /status\.account\?\.has_password \? <PortalPasswordChange/)
  assert.match(source, /current_password: current, new_password: next, confirm_password: confirm/)
  assert.match(source, /read\('\/auth\/password\/change\/', credentials\)/)
  assert.match(source, /setCurrent\(''\); setNext\(''\); setConfirm\(''\)/)
  assert.match(source, /Password changed\. Your other devices have been signed out\./)
  assert.match(source, /if \(next !== confirm\)/)
})

test('password-change retry cooldown is separate from portal reads and sign-in', () => {
  assert.match(api, /path === '\/auth\/password\/change\/' \? 'password-change' : 'session'/)
})
