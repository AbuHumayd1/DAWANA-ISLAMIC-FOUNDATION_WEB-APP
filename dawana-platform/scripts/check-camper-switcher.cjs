// Synthetic browser fixture only. Run against a local Vite server.
const assert = require('node:assert/strict')
const { chromium } = require(process.env.PLAYWRIGHT_MODULE_PATH || 'playwright')
const base = 'http://127.0.0.1:5186'
const names = ['Abdulqadri Sample Camper', 'Second Sample Camper', ...Array.from({ length: 8 }, (_, i) => 'Synthetic Camper ' + (i + 3))]
const participants = names.map((name, i) => ({ id: 'synthetic-' + i, registration_item_id: i + 1, name,
  registration_basis: 'paid', eligibility: { eligible: true, code: 'verified_paid' }, house_assignment: { name: 'Synthetic House' } }))
async function run() {
  const browser = await chromium.launch({ headless: true, ...(process.env.PLAYWRIGHT_EXECUTABLE_PATH ? { executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH } : {}) })
  try {
    for (const width of [320, 390, 768, 1440]) for (const theme of ['light', 'dark']) {
      const context = await browser.newContext({ viewport: { width, height: 800 }, hasTouch: width < 700, isMobile: width < 700, serviceWorkers: 'block', reducedMotion: 'reduce' })
      await context.addInitScript(theme => localStorage.setItem('dic-camper-appearance', theme), theme)
      const page = await context.newPage(), errors = []
      page.on('pageerror', e => errors.push(e.message))
      page.on('console', message => { if (message.type() === 'error' && message.text().includes('Encountered two children with the same key')) errors.push(message.text()) })
      await page.route('**/*', route => {
        const url = new URL(route.request().url())
        if (url.origin !== base) return route.abort()
        if (!url.pathname.startsWith('/api/')) return route.continue()
        const path = url.pathname
        const data = path.endsWith('/enrollments/') ? {
          authenticated: true, expires_at: new Date(Date.now() + 3600000).toISOString(),
          orders: [{ reference: 'synthetic-booking', edition: 'DIC 2026', payment_status: 'paid', participants }],
        } : path.includes('/scores/') ? { ready: true, total: 0, history: [], standings_ready: true, standings: [], house_leaderboard: [], earn_points: { activities: [], ready: true } }
          : { items: [], entries: [], results: [], activities: [], announcements: [], channels: [], registrations: [], enabled: false }
        return route.fulfill({ status: 200, json: data })
      })
      await page.goto(base + '/dic/participant')
      const control = page.getByRole('button', { name: /My camper/ })
      await control.waitFor()
      await page.getByRole('heading', {name: /Abdulqadri Sample Camper/}).waitFor()
      const metrics = await control.evaluate(el => {
        const text = el.querySelector('span')
        return { height: el.getBoundingClientRect().height, whiteSpace: getComputedStyle(text).whiteSpace,
          width: document.documentElement.scrollWidth, viewport: innerWidth,
          available: text.clientWidth }
      })
      assert.ok(metrics.height >= 44 && metrics.height <= 56, JSON.stringify(metrics))
      assert.equal(metrics.whiteSpace, 'nowrap')
      assert.ok(metrics.width <= metrics.viewport + 1, JSON.stringify(metrics))
      assert.ok(metrics.available >= 120, JSON.stringify(metrics))
      await page.evaluate(() => window.scrollTo(0,0))
      const before = await page.evaluate(() => scrollY)
      const menu = page.getByRole('listbox')
      const click = () => width < 700 ? control.tap() : control.click()
      await click(); await menu.waitFor()
      assert.equal(await page.evaluate(() => scrollY), before, 'first opening must not scroll page')
      const listRect = await menu.boundingBox(); assert.ok(listRect.x >= 0 && listRect.x + listRect.width <= width + 1)
      await menu.press('End'); assert.ok(await menu.evaluate(el => el.scrollTop) > 0)
      assert.equal(await page.evaluate(() => scrollY), before, 'keyboard must only scroll the list')
      await menu.press('Enter')
      await page.getByRole('heading', { name: /Synthetic Camper 10/ }).waitFor()
      assert.equal(await page.evaluate(() => scrollY), before, 'selection must not scroll page')
      await click(); await menu.waitFor()
      assert.equal(await page.evaluate(() => scrollY), before, 'reopening must not scroll page')
      await menu.press('Home'); await menu.press('Escape')
      assert.equal(await control.getAttribute('aria-expanded'), 'false')
      assert.ok(await control.evaluate(el => document.activeElement === el))
      await click(); await menu.waitFor()
      const second = page.getByRole('option', { name: names[1], exact: true })
      await menu.press('Home')
      if (width < 700) await second.tap(); else await second.click()
      await page.getByRole('heading', { name: /Second Sample Camper/ }).waitFor()
      assert.equal(await page.evaluate(() => scrollY), before, 'touch or mouse selection must not scroll page')
      assert.deepEqual(errors, [])
      console.log(width + 'px ' + theme + ': compact first/repeated open, internal list scrolling and keyboard/touch selection passed')
      await context.close()
    }
  } finally { await browser.close() }
}
run().catch(error => { console.error(error); process.exitCode = 1 })
