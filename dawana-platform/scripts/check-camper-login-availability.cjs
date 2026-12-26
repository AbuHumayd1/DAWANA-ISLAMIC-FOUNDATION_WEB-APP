// Synthetic-only browser regression. Serve production build on localhost:5195.
// All external requests are blocked; no real accounts or backend are contacted.
const assert = require('node:assert/strict')
const { chromium } = require(process.env.PLAYWRIGHT_MODULE_PATH || 'playwright')
const base = 'http://127.0.0.1:5195'
const expiry = () => new Date(Date.now() + 3600000).toISOString()
const capability = enabled => ({ accounts: { enabled }, session: { remember_seconds: 1800 } })
const profile = name => ({ authenticated: true, expires_at: expiry(), orders: [{ reference: 'synthetic-booking',
  edition: 'DIC 2026', payment_status: 'paid', participants: [{ id: 'synthetic-camper', registration_item_id: 1, name,
    registration_basis: 'paid', eligibility: { eligible: true, code: 'verified_paid' }, house_assignment: { name: 'Synthetic House' } }] }] })
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const deferred = () => { let release; const promise = new Promise(resolve => { release = resolve }); return { promise, release } }

async function scenario(browser, width, theme, mode) {
  const context = await browser.newContext({ viewport: { width, height: 844 }, hasTouch: width < 700,
    isMobile: width < 700, serviceWorkers: 'block', reducedMotion: 'reduce' })
  const startupSession = deferred(), startupCapability = deferred(), credentials = []
  let capabilities = 0, enrollments = 0, signedIn = false, loginLookupFailed = false
  const errors = []
  try {
    await context.addInitScript(({ theme, mode }) => {
      localStorage.setItem('dic-camper-appearance', theme)
      if (mode === 'timeout') {
        // Exercise the production AbortSignal timeout branch without 20s per case.
        const timeout = AbortSignal.timeout.bind(AbortSignal)
        AbortSignal.timeout = ms => timeout(ms === 20000 ? 350 : ms)
      }
    }, { theme, mode })
    const page = await context.newPage()
    page.on('pageerror', error => errors.push(error.message))
    await page.route('**/*', async route => {
      const request = route.request(), url = new URL(request.url())
      if (url.origin !== base) return route.abort()
      if (!url.pathname.startsWith('/api/')) return route.continue()
      const send = (json, status = 200, headers = {}) => route.fulfill({ status, json, headers }).catch(() => {})
      if (url.pathname.endsWith('/auth/capabilities/')) {
        capabilities++
        if (mode === 'slow' && capabilities === 1) { await startupCapability.promise; return send(capability(false)) }
        if (mode === 'timeout' && capabilities === 1) { await sleep(800); return send(capability(false)) }
        if (mode === 'disabled' && capabilities === 1) return send(capability(false))
        if (mode === 'throttle' && capabilities === 1) return send({ detail: 'Request was throttled.' }, 429, { 'Retry-After': '5' })
        return send(capability(true))
      }
      if (url.pathname.endsWith('/enrollments/')) {
        enrollments++
        if (mode === 'slow' && enrollments === 1) { await startupSession.promise; return send(profile('Old Synthetic Camper')) }
        if (mode === 'timeout' && enrollments === 1) { await sleep(800); return send(profile('Old Synthetic Camper')) }
        if (mode === 'throttle' && enrollments === 1) return send({ detail: 'Request was throttled.' }, 429, { 'Retry-After': '5' })
        if (!signedIn) return send({ detail: 'Your participant session has expired. Please verify again.' }, 403)
        if (mode === 'lookup' && !loginLookupFailed) { loginLookupFailed = true; return send({ detail: 'Temporary lookup failure.' }, 503) }
        return send(profile('New Synthetic Camper'))
      }
      if (url.pathname.endsWith('/auth/csrf/')) return send({ csrfToken: 'synthetic-csrf' })
      if (url.pathname.endsWith('/auth/password/login/')) {
        credentials.push(request.postDataJSON())
        assert.equal(request.headers()['x-csrftoken'], 'synthetic-csrf')
        signedIn = true
        return send({ authenticated: true, expires_at: expiry() })
      }
      if (url.pathname.endsWith('/auth/options/')) return send({ channels: [{ value: 'email', label: 'Email', available: true }] })
      return send({ items: [], entries: [], results: [], activities: [], announcements: [], channels: [], registrations: [], enabled: true })
    })
    const start = Date.now()
    await page.goto(base + '/dic/participant')
    const username = page.getByLabel('Email or username', { exact: true }), password = page.getByLabel('Password', { exact: true })
    const submit = page.getByRole('button', { name: 'Sign In', exact: true })
    await username.waitFor()
    assert.ok(Date.now() - start < 5000, 'startup must not wait for 20s timeout')
    if (mode === 'disabled') {
      await page.getByText('Password sign-in is currently unavailable.', { exact: false }).waitFor()
      assert.ok(await username.isDisabled()); assert.ok(await password.isDisabled()); assert.ok(await submit.isDisabled())
      assert.equal(credentials.length, 0)
      await page.getByRole('button', { name: 'Retry', exact: true }).click()
    }
    if (mode === 'throttle') {
      await page.waitForFunction(() => document.body.innerText.includes('Too many requests.') && document.querySelector('fieldset')?.disabled)
      assert.equal(credentials.length, 0)
      await page.getByRole('button', { name: 'Retry secure access' }).waitFor({ timeout: 8000 })
      await page.getByRole('button', { name: 'Retry secure access' }).click()
    }
    await page.waitForFunction(() => !document.querySelector('fieldset input')?.disabled)
    await username.fill('Synthetic Username'); await password.fill('synthetic-password-only')
    if (mode === 'timeout') {
      await page.getByText('Could not check your existing session.', { exact: false }).waitFor()
      assert.ok(await username.isEnabled()); assert.ok(await password.isEnabled())
      assert.equal(await page.getByText('Password sign-in is currently unavailable.', { exact: false }).count(), 0)
      await page.getByRole('button', { name: 'Retry secure access' }).click()
      assert.equal(await username.inputValue(), 'Synthetic Username')
      assert.equal(await password.inputValue(), 'synthetic-password-only')
      await page.waitForFunction(() => !document.body.innerText.includes('Checking your existing session'))
    }
    assert.ok(await submit.isEnabled()); await submit.click()
    if (mode === 'lookup') {
      await page.getByRole('heading', { name: 'Could not load your campers' }).waitFor()
      assert.equal(credentials.length, 1)
      await page.getByRole('button', { name: 'Retry camper lookup' }).click()
    }
    await page.getByRole('heading', { name: /New Synthetic Camper/ }).waitFor()
    if (mode === 'slow') { startupSession.release(); startupCapability.release(); await sleep(350) }
    assert.equal(await page.getByText('Old Synthetic Camper', { exact: true }).count(), 0)
    assert.deepEqual(credentials, [{ identifier: 'Synthetic Username', password: 'synthetic-password-only', remember_device: false }])
    assert.ok(await page.getByRole('heading', { name: /New Synthetic Camper/ }).isVisible())
    assert.equal(await page.getByText('Password sign-in is currently unavailable.', { exact: false }).count(), 0)
    assert.deepEqual(errors, [])
    console.log(width + 'px ' + theme + ': ' + mode + ' passed')
  } finally { startupSession.release(); startupCapability.release(); await context.close() }
}

;(async () => {
  const browser = await chromium.launch({ headless: true, ...(process.env.PLAYWRIGHT_EXECUTABLE_PATH ? { executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH } : {}) })
  try {
    for (const [width, theme] of [[320, 'light'], [390, 'dark'], [1440, 'light']]) {
      for (const mode of ['slow', 'timeout', 'disabled', 'throttle', 'lookup']) await scenario(browser, width, theme, mode)
    }
  } finally { await browser.close() }
})().catch(error => { console.error(error); process.exitCode = 1 })
