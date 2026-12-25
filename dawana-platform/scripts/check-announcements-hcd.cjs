// Synthetic browser fixture; run against a local Vite app, never hosted.
const assert = require('node:assert/strict')
const { chromium } = require(process.env.PLAYWRIGHT_MODULE_PATH || 'playwright')
const base = 'http://127.0.0.1:5186'
async function run() {
  const browser = await chromium.launch({ headless: true, ...(process.env.PLAYWRIGHT_EXECUTABLE_PATH ? { executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH } : {}) })
  try {
    for (const width of [320, 390, 1440]) for (const canPublish of [false, true]) {
      const context = await browser.newContext({ viewport: { width, height: 800 }, serviceWorkers: 'block', hasTouch: width < 700, isMobile: width < 700 })
      const page = await context.newPage(), errors = [], calls = [], rows = []
      page.on('pageerror', error => errors.push(error.message))
      await page.route('**/*', async route => {
        const url = new URL(route.request().url())
        if (url.origin !== base) return route.abort()
        if (!url.pathname.startsWith('/api/')) return route.continue()
        const path = url.pathname, method = route.request().method()
        const response = data => route.fulfill({ status: 200, json: data })
        if (path.endsWith('/auth/me/')) return response({ id: 1, display_name: 'Synthetic official', role: 'Camp Official', can_access_campsite: true, permissions: { announcements: true, edit_announcements: true, publish_announcements: canPublish } })
        if (path.endsWith('/auth/csrf/')) return response({ csrfToken: 'synthetic-token' })
        if (path.endsWith('/camp-management/options/')) return response({ editions: [{ id: 1, name: 'DIC 26', is_active: true }] })
        if (path.endsWith('/announcements/') && method === 'POST') {
          const body = route.request().postDataJSON()
          calls.push({ type: 'draft', body })
          const row = { ...body, audience: 'edition', id: rows.length + 1, version: 'draft-v1', status: 'draft', visibility: 'draft' }
          rows.push(row)
          return response(row)
        }
        if (path.endsWith('/announcements/1/publication/') && method === 'POST') {
          const body = route.request().postDataJSON()
          assert.ok(canPublish)
          calls.push({ type: 'publication', body })
          assert.equal(body.version, rows[0].version)
          rows[0] = { ...rows[0], status: body.action === 'publish' ? 'published' : 'draft', visibility: body.action === 'publish' ? 'visible' : 'draft', version: 'reviewed-v2' }
          return response(rows[0])
        }
        if (path.endsWith('/announcements/')) {
          const result = rows.filter(row => (!url.searchParams.get('status') || row.status === url.searchParams.get('status')) && (!url.searchParams.get('q') || row.title.includes(url.searchParams.get('q'))))
          return response({ results: result, count: result.length, next: null, previous: null })
        }
        return response({})
      })
      await page.goto(base + '/dic/operations/announcements')
      const newButton = page.getByRole('button', { name: /New announcement/ })
      const dialog = page.getByRole('dialog')
      await newButton.waitFor()
      await newButton.click()
      await dialog.getByLabel('Title', { exact: true }).fill('Synthetic announcement')
      await dialog.getByLabel('Content', { exact: true }).fill('Synthetic message')
      const reviewButton = dialog.getByRole('button', { name: 'Review & publish' })
      assert.equal(await reviewButton.count(), canPublish ? 1 : 0)
      assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1))
      if (canPublish) {
        await reviewButton.click()
        await dialog.getByRole('heading', { name: 'Review publication' }).waitFor()
        assert.deepEqual(calls.map(call => call.type), ['draft'])
        await dialog.getByLabel('Reason').fill('Reviewed for camp')
        await dialog.getByRole('button', { name: 'Confirm publication' }).click()
        assert.deepEqual(calls.map(call => call.type), ['draft'], 'must require explicit confirmation')
        await dialog.getByRole('checkbox').check()
        await dialog.getByRole('button', { name: 'Confirm publication' }).click()
        await dialog.waitFor({ state: 'detached' })
        assert.deepEqual(calls.map(call => call.type), ['draft', 'publication'])
        assert.equal(calls[1].body.action, 'publish')
        assert.equal(calls[1].body.reason, 'Reviewed for camp')
        await page.getByRole('button', { name: 'Withdraw', exact: true }).waitFor()
      } else {
        await dialog.getByRole('button', { name: 'Save draft' }).click()
        await dialog.waitFor({ state: 'detached' })
        await page.getByRole('button', { name: 'Edit', exact: true }).waitFor()
        assert.deepEqual(calls.map(call => call.type), ['draft'])
        assert.equal(await page.getByRole('button', { name: 'Publish', exact: true }).count(), 0)
      }
      await page.getByRole('heading', { name: 'Synthetic announcement' }).waitFor()
      assert.equal(calls[0].body.status, undefined)
      assert.equal(calls[0].body.audience, undefined)
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
      assert.deepEqual(errors, [])
      console.log(width + 'px ' + (canPublish ? 'publisher' : 'editor') + ': draft isolation and confirmation guarded')
      await context.close()
    }
  } finally { await browser.close() }
}
run().catch(error => { console.error(error); process.exitCode = 1 })
