// Isolated browser regression, all non-local requests blocked and APIs mocked.
// Start Vite on 127.0.0.1:5187; run with Playwright and installed Chromium.
const assert = require('node:assert/strict')
const { chromium } = require(process.env.PLAYWRIGHT_MODULE_PATH || 'playwright')
const base = 'http://127.0.0.1:5187'
const duplicate = 'This username is already registered. Sign in using its password or choose a different username for a new account.'
const orderId = '11111111-1111-4111-8111-111111111111'
const options = { name: 'Synthetic Camp', registration_is_open: true, camp_start_date: '2027-01-01', camp_end_date: '2027-01-07',
  categories: [{ id: 1, name: 'Synthetic Adult', minimum_age: 18, maximum_age: null, current_fee_ngn: '4000.00', regular_fee_ngn: '4000.00', current_price_type: 'regular' }] }

;(async () => {
  const browser = await chromium.launch({ headless: true, ...(process.env.PLAYWRIGHT_EXECUTABLE_PATH ? { executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH } : {}) })
  try {
    for (const width of [320, 390, 1440]) for (const theme of ['light', 'dark']) {
      const context = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion: 'reduce', hasTouch: width < 700, isMobile: width < 700, serviceWorkers: 'block' })
      const page = await context.newPage(), errors = [], submissions = []
      let paystackCalls = 0, respond, status = 400
      page.on('pageerror', error => errors.push(error.message))
      await page.route('**/*', async route => {
        const req = route.request(), url = new URL(req.url())
        if (url.origin !== base) return route.abort()
        if (!url.pathname.startsWith('/api/')) return route.continue()
        if (url.pathname.endsWith('/registration-options/')) return route.fulfill({ json: options })
        if (url.pathname.endsWith('/orders/') && req.method() === 'POST') {
          submissions.push({ body: req.postDataJSON(), key: req.headers()['idempotency-key'] })
          await new Promise(resolve => { respond = resolve })
          if (status === 400) return route.fulfill({ status, json: { portal_account: { username: [duplicate], password_confirmation: ['Passwords must match.'] } } })
          if (status === 429) return route.fulfill({ status, json: { detail: 'Please wait before requesting another recovery code.' } })
          return route.fulfill({ json: { order_id: orderId, access_token: 'synthetic-opaque', payment_status: 'pending', total_amount_ngn: '4000.00', items: [{ category_name: 'Synthetic Adult', fee_ngn: '4000.00', price_type: 'regular' }] } })
        }
        if (url.pathname.includes('/payments/initialize/')) { paystackCalls++; return route.fulfill({ status: 500, json: {} }) }
        return route.fulfill({ json: { channels: [] } })
      })
      await page.goto(base + '/dic/register')
      await page.getByRole('heading', { name: 'Participant registration' }).waitFor()
      await page.evaluate(value => { document.documentElement.dataset.theme = value }, theme)
      await page.getByLabel('Booking contact name', { exact: true }).fill('Synthetic Booking Contact')
      await page.getByLabel('Booking email', { exact: true }).fill('booking@example.invalid')
      for (const [id, value] of Object.entries({ fullName: 'Synthetic Camper', address: 'Synthetic address', phone: '08000000000' })) await page.locator('#' + id).fill(value)
      async function choose(label, option) {
        await page.getByRole('combobox', { name: label }).click()
        await page.getByRole('option', { name: option, exact: true }).click()
      }
      await choose(/Age and date-of-birth/, 'Adult — 18 or older, do not disclose exact DOB')
      await page.locator('input[name=sex][value=Male]').check()
      await choose(/Academic Status/, 'Tertiary Student')
      await choose(/Occupation/, 'Business')
      await choose(/Marital Status/, 'Single')
      await page.locator('input[name=categoryId][value="1"]').check()
      await page.getByRole('button', { name: /Continue to summary/ }).click()
      const username = page.locator('[name=accountUsername]')
      const password = page.locator('[name=accountPassword]')
      const confirmation = page.locator('[name=accountConfirmation]')
      const save = page.getByRole('button', { name: 'Save registration and continue' })
      const feedback = page.locator('.dic-registration-save-error')
      await username.fill('Synthetic Taken')
      await password.fill('synthetic-secret-1')
      await confirmation.fill('synthetic-secret-2')
      await save.click()
      await feedback.waitFor()
      assert.match(await feedback.innerText(), /Confirm password: Passwords must match/)
      assert.equal(submissions.length, 0)
      await confirmation.fill('synthetic-secret-1')
      assert.equal(await feedback.count(), 0)
      await save.click()
      await page.waitForFunction(() => document.querySelector('[name=accountUsername]')?.matches(':disabled'))
      assert.equal(await username.inputValue(), 'Synthetic Taken')
      assert.equal(await password.inputValue(), 'synthetic-secret-1')
      assert.equal(await page.getByRole('button', { name: 'Saving registration…' }).isDisabled(), true)
      while (!respond) await new Promise(resolve => setTimeout(resolve, 10))
      respond(); respond = undefined
      await feedback.waitFor()
      assert.match(await feedback.innerText(), /Username: This username is already registered/)
      assert.equal(await feedback.evaluate(el => el === document.activeElement), true)
      assert.equal(await username.getAttribute('aria-invalid'), 'true')
      assert.equal(await username.inputValue(), 'Synthetic Taken')
      assert.equal(await password.inputValue(), 'synthetic-secret-1')
      assert.equal(await confirmation.inputValue(), 'synthetic-secret-1')
      assert.equal(await confirmation.getAttribute('aria-invalid'), 'true')
      assert.equal(await page.getByRole('heading', { name: 'Synthetic Camper' }).count(), 1)
      assert.ok(await feedback.evaluate(el => {
        const rect = el.getBoundingClientRect()
        const button = el.nextElementSibling.getBoundingClientRect()
        return rect.left >= 0 && rect.right <= innerWidth + 1 && rect.top >= 0 && rect.bottom <= innerHeight && button.top - rect.bottom <= 12
      }), 'feedback is visible directly beside Save without overflow')
      assert.equal(submissions.length, 1)
      assert.equal(paystackCalls, 0)
      if (process.env.DIC_UI_SCREENSHOTS && width === 390) await feedback.screenshot({ path: '.tmp-registration-error-' + theme + '.png' })
      await username.fill('Synthetic Available')
      assert.equal(await username.getAttribute('aria-invalid'), null)
      assert.equal(await confirmation.getAttribute('aria-invalid'), 'true')
      assert.match(await feedback.innerText(), /Confirm password/)
      assert.doesNotMatch(await feedback.innerText(), /already registered/)
      await confirmation.fill('synthetic-secret-1x')
      await confirmation.fill('synthetic-secret-1')
      status = 429
      await save.click()
      while (!respond) await new Promise(resolve => setTimeout(resolve, 10))
      respond(); respond = undefined
      await feedback.waitFor()
      assert.match(await feedback.innerText(), /Too many attempts.*ask a camp official/)
      assert.equal(await feedback.evaluate(el => el === document.activeElement), true)
      assert.equal(await password.inputValue(), 'synthetic-secret-1')
      assert.equal(submissions.length, 2)
      assert.equal(paystackCalls, 0)
      assert.equal(submissions[0].key, submissions[1].key)
      const storage = await page.evaluate(() => JSON.stringify({ local: { ...localStorage }, session: { ...sessionStorage } }))
      assert.doesNotMatch(storage, /Synthetic Taken|Synthetic Available|synthetic-secret|Synthetic Camper/)
      // Synthetic explicit retry after the mocked throttle clears: same order
      // key, no automatic payment initialization.
      status = 200
      await save.click()
      while (!respond) await new Promise(resolve => setTimeout(resolve, 10))
      respond(); respond = undefined
      await page.getByRole('heading', { name: 'Checkout' }).waitFor()
      assert.equal(submissions.length, 3)
      assert.equal(submissions[2].key, submissions[0].key)
      assert.deepEqual(submissions[2].body.participants, submissions[0].body.participants)
      assert.equal(paystackCalls, 0)
      assert.deepEqual(errors, [])
      console.log(`PASS ${width}px/${theme}: client validation, stable pending fields, field-specific rejection, focused near-Save feedback, rate limit, retained data/key, explicit successful retry without payment`)
      await context.close()
    }
  } finally { await browser.close() }
})().catch(error => { console.error(error); process.exitCode = 1 })
