// Isolated browser regression; mocked API with controlled network delays.
const assert = require('node:assert/strict')
const { chromium } = require(process.env.PLAYWRIGHT_MODULE_PATH || 'playwright')
const base = 'http://127.0.0.1:5189'
const baseline = process.env.CHECKIN_BASELINE === '1'
const delay = ms => new Promise(resolve => setTimeout(resolve, ms))
const originalArrival = { time: '2026-12-25T15:02:00Z', staff: 'Synthetic official' }
async function run() {
  const browser = await chromium.launch({ headless: true, ...(process.env.PLAYWRIGHT_EXECUTABLE_PATH ? { executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH } : {}) })
  try {
    for (const width of baseline ? [390] : [320, 390, 1440]) {
      const context = await browser.newContext({ viewport: { width, height: 800 }, serviceWorkers: 'block', hasTouch: width < 700, isMobile: width < 700 })
      const page = await context.newPage(), errors = [], posts = [], getStarts = [], replies = []
      page.setDefaultTimeout(12000)
      let dialogs = 0, failureMode = '', releaseFirst
      const firstGate = new Promise(resolve => { releaseFirst = resolve })
      const rows = Array.from({ length: 25 }, (_, i) => ({ participant_id: `camper-${i}`, name: `Synthetic Camper ${String(i).padStart(2, '0')}`,
        eligibility: { eligible: true, label: 'Verified and eligible' }, check_in: null }))
      const snapshot = () => ({ edition: { id: 41, name: 'Synthetic camp' }, editions: [], page: 2, page_size: 25, count: 50,
        totals: { registered: 50, checked_in: rows.filter(row => row.check_in).length, not_yet_arrived: 50 - rows.filter(row => row.check_in).length, needs_attention: 0 },
        results: structuredClone(rows) })
      page.on('pageerror', error => errors.push(error.message))
      page.on('dialog', async dialog => { dialogs += 1; await dialog.accept() })
      await page.route('**/*', async route => {
        const request = route.request(), url = new URL(request.url()), method = request.method()
        if (url.origin !== base) return route.abort()
        if (!url.pathname.startsWith('/api/')) return route.continue()
        const path = url.pathname, response = (data, status = 200) => route.fulfill({ status, json: data }).catch(() => {})
        if (path.endsWith('/auth/me/')) return response({ id: 1, display_name: 'Synthetic official', role: 'Camp Official', can_access_campsite: true, permissions: { check_in: true, ids: true, movement_view: true } })
        if (path.endsWith('/auth/csrf/')) { await delay(30); return response({ csrfToken: 'synthetic-token' }) }
        if (path.endsWith('/check-in/') && method === 'POST') {
          const { participant_id } = request.postDataJSON()
          assert.equal(url.searchParams.get('edition'), '41'); posts.push(participant_id)
          if (!baseline && posts.length === 1) await Promise.all([firstGate, delay(450)])
          else await delay(450)
          replies.push({ participantId: participant_id, at: performance.now() })
          if (failureMode === 'validation') { failureMode = ''; return response({ detail: 'Payment evidence needs review' }, 400) }
          if (failureMode === 'denied') return response({ detail: 'No Camp Check-in permission' }, 403)
          const row = rows.find(item => item.participant_id === participant_id)
          const created = participant_id !== 'camper-21' && !row.check_in
          row.check_in ??= originalArrival
          return response({ created, check_in: row.check_in }, created ? 201 : 200)
        }
        if (path.endsWith('/check-in/')) {
          const data = snapshot()
          getStarts.push(performance.now())
          if (getStarts.length > 1) await delay(800)
          return response(data)
        }
        return response({})
      })
      const row = n => page.locator('.checkin-person').filter({ hasText: `Synthetic Camper ${String(n).padStart(2, '0')}` })
      const button = n => row(n).getByRole('button', { name: 'Check In', exact: true })
      const checked = n => row(n).getByText('Checked in', { exact: true })
      await page.goto(base + '/dic/operations/check-in?page=2&search=Synthetic', { waitUntil: 'domcontentloaded' })
      await button(20).waitFor()
      await row(20).scrollIntoViewIfNeeded()
      const scrollBefore = await page.evaluate(() => window.scrollY)
      const started = performance.now()
      await button(20).click()
      if (!baseline) {
        await row(20).getByRole('button', { name: 'Checking in…', exact: true }).waitFor()
        assert.equal(await checked(20).count(), 0)
        assert.equal(await page.locator('.checkin-person').count(), 25)
        assert.equal(await page.getByText('Loading check-in list…', { exact: true }).count(), 0)
        assert.ok(await row(20).getByRole('button', { name: 'Checking in…', exact: true }).isDisabled())
        releaseFirst()
      }
      await checked(20).waitFor()
      const firstAck = replies[0].at
      const end = performance.now()
      console.log(`${baseline ? 'baseline' : 'candidate'} ${width}px click→visible ${Math.round(end-started)}ms, POST acknowledgement→visible ${Math.round(end-firstAck)}ms, dialogs=${dialogs}`)
      if (!baseline) {
        assert.deepEqual(posts, ['camper-20'])
        assert.equal(dialogs, 0)
        assert.ok(end-firstAck < 650, 'confirmed arrival should not wait for the full GET')
        assert.equal(await page.locator('.checkin-person').count(), 25)
        assert.equal(await page.getByText('Page 2 of 2 · 50 participants').count(), 1)
        assert.equal(await page.locator('.checkin-controls input[type=search]').inputValue(), 'Synthetic')
        assert.ok(Math.abs(await page.evaluate(() => window.scrollY) - scrollBefore) < 80, 'scroll kept near the selected camper')
        await button(21).click()
        await checked(21).waitFor()
        assert.deepEqual(posts, ['camper-20', 'camper-21'])
        await delay(950) // stale GET from the prior action cannot erase either confirmation
        assert.equal(await checked(20).count(), 1)
        assert.equal(await checked(21).count(), 1)
        assert.ok((await page.locator('.ops-metric-card').filter({ hasText: 'Checked In' }).innerText()).includes('2'))
        assert.ok((await row(21).innerText()).includes('16:02') || (await row(21).innerText()).includes('4:02'))
        failureMode = 'validation'
        await button(22).click()
        await row(22).getByRole('alert').waitFor()
        assert.match(await row(22).getByRole('alert').innerText(), /Payment evidence needs review/)
        assert.equal(await checked(22).count(), 0)
        assert.equal(await page.locator('.checkin-person').count(), 25)
        await button(22).click()
        await checked(22).waitFor()
        assert.equal(await row(22).getByRole('alert').count(), 0)
        assert.equal(await page.getByText('Loading check-in list…', { exact: true }).count(), 0)
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
        if (process.env.CHECKIN_SCREENSHOT_DIR) await page.screenshot({ path: `${process.env.CHECKIN_SCREENSHOT_DIR}/checkin-${width}.png` })
        failureMode = 'denied'
        await button(23).click()
        await page.getByRole('alert').getByText('No Camp Check-in permission').waitFor()
        assert.equal(await page.locator('.checkin-person').count(), 0)
      }
      assert.deepEqual(errors, [])
      await page.unrouteAll({ behavior: 'ignoreErrors' })
      await context.close()
    }
  } finally { for (const context of browser.contexts()) for (const page of context.pages()) await page.unrouteAll({ behavior: 'ignoreErrors' }); await browser.close() }
}
run().catch(error => { console.error(error); process.exitCode = 1 })
