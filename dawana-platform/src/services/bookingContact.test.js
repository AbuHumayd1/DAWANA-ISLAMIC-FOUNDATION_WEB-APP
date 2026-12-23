import test, { before, after } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'vite'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import fs from 'node:fs'
import { primaryRegistrantPayload, registrationCredentialsPayload } from './bookingContact.js'
let server, Fields
before(async () => {
  server = await createServer({ configFile: false, server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom' })
  Fields = (await server.ssrLoadModule('/src/components/dic/PrimaryRegistrantFields.jsx')).default
})
after(async () => { await server?.close() })

test('main registration collects exactly one booking email and no participant email', () => {
  const html = renderToStaticMarkup(createElement(Fields, { contactOnly: true, onChange() {},
    contact: { fullName: 'Booking owner', email: 'owner@example.test' },
  }))
  assert.equal((html.match(/type="email"/g) || []).length, 1)
  assert.match(html, /owner@example.test/)
  assert.doesNotMatch(html, /name="email"/)
  const source = fs.readFileSync(new URL('../pages/DIC.jsx', import.meta.url), 'utf8')
  assert.match(source, /PrimaryRegistrantFields contactOnly contact=\{bookingContact\}/)
  assert.match(source, /PrimaryRegistrantFields readOnly contact=/)
  assert.doesNotMatch(source, /Field label="Email" name="email"|email: participant.email/)
})
test('booking contact is explicit and normalized without borrowing a child identity', () => {
  assert.deepEqual(primaryRegistrantPayload({ fullName: ' Guardian ', email: ' Guardian@Example.test ', phone: '' }), { full_name: 'Guardian', email: 'guardian@example.test', phone: '' })
  for (const value of [undefined, {}, { fullName: 'Guardian' }, { email: 'guardian@example.test' }, { fullName: 'Guardian', email: 'invalid' }]) assert.throws(() => primaryRegistrantPayload(value))
})
test('registration shows explicit contact and keeps existing submitted contact locked', () => {
  const html = renderToStaticMarkup(createElement(Fields, { contact: {}, onChange() {}, locked: true }))
  assert.match(html, /fieldset disabled=""/); assert.match(html, /Booking email/); assert.match(html, /type="email"/)
  assert.match(html, /Booking contact/); assert.doesNotMatch(html, /type="password"/)
})
test('pre-payment password and confirmation are required but separate from persisted contact', () => {
  const password = 'River-Cedar!Sparrow-84'
  assert.deepEqual(registrationCredentialsPayload({ username: ' Camper-84 ', password, password_confirmation: password }), { username: 'camper-84', password, password_confirmation: password })
  assert.throws(() => registrationCredentialsPayload({ username: 'camper-84', password, password_confirmation: 'different' }))
  const html = renderToStaticMarkup(createElement(Fields, { contact: {}, onChange() {}, credentials: { username: '', password: '', password_confirmation: '' }, onCredentials() {} }))
  assert.equal((html.match(/type="password"/g) || []).length, 2)
  assert.match(html, /Username/)
  assert.match(html, /autoComplete="section-dic-account username"/)
  assert.throws(() => registrationCredentialsPayload({ password, password_confirmation: password }))
})
test('legacy optional setup keeps password confirmation while primary signup uses username', () => {
  const source = fs.readFileSync(new URL('../components/dic/PortalAccountAccess.jsx', import.meta.url), 'utf8')
  assert.match(source, /password_confirmation: passwordConfirmation/)
  assert.match(source, /label="Confirm password"/)
  assert.doesNotMatch(source, /Continue with Google|Link Google to/)
})
test('registration keeps private draft fields in memory and validates complete submission', () => {
  const source = fs.readFileSync(new URL('../pages/DIC.jsx', import.meta.url), 'utf8')
  assert.match(source, /registrationSubmission\(flow, credentials, primaryRegistrantPayload, participantPayload, registrationCredentialsPayload\)/)
  const save = source.slice(source.indexOf('function saveFlow('), source.indexOf('function clearSavedFlow('))
  assert.doesNotMatch(save, /password|password_confirmation/)
  assert.match(save, /JSON.stringify\(privateDraft\(flow\)\)/)
  assert.match(source, /flow\.orderId \|\| busy \|\| flow\.submissionUncertain/)
})

test('a verified email or legacy username signs into an existing account only', () => {
  const password = '  Legacy! Guardian Pass  '
  for (const [identifier, expected] of [[' Guardian@Example.test ', 'guardian@example.test'], [' Legacy  Guardian ', 'legacy  guardian']]) {
    assert.deepEqual(registrationCredentialsPayload({ mode: 'existing', username: identifier, password }), {
      mode: 'existing', username: expected, password,
    })
  }
  for (const username of ['guardian@example.test', 'admin']) {
    assert.throws(() => registrationCredentialsPayload({ mode: 'create', username, password, password_confirmation: password }))
  }
})

test('Pay Now and saved checkout recovery never resubmit portal credentials or camper details', () => {
  const source = fs.readFileSync(new URL('../pages/DIC.jsx', import.meta.url), 'utf8')
  const checkout = source.slice(source.indexOf('function Checkout('), source.indexOf('function Confirmation('))
  assert.match(checkout, /onClick=\{onInitialize\}/)
  assert.doesNotMatch(checkout, /registrationCredentials|createRegistrationOrder|Restore checkout/)
  const create = source.slice(source.indexOf('const createOrder ='), source.indexOf('const recoverCheckout ='))
  assert.match(create, /new FormData\(event.currentTarget\)/)
  assert.match(create, /createRegistrationOrder\(payload, flow.idempotencyKey\)/)
  assert.doesNotMatch(create, /initializeForOrder|initializePayment/)
  const recover = source.slice(source.indexOf('const recoverCheckout ='), source.indexOf('const verifyCurrentPayment ='))
  assert.match(recover, /getRegistrationOrder\(orderId, token\)/)
  assert.doesNotMatch(recover, /createRegistrationOrder|registrationCredentialsPayload/)
})
