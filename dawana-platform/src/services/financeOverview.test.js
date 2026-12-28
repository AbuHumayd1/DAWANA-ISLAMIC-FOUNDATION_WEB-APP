import test, { before, after } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router-dom'
import { createServer } from 'vite'
let server, Panel, Metrics
before(async () => {
  server = await createServer({configFile:false, server:{middlewareMode:true,hmr:false,ws:false},appType:'custom'})
  const component = await server.ssrLoadModule('/src/components/operations/FinanceSummaryPanel.jsx')
  Panel=component.default; Metrics=component.FinanceSummaryMetrics
})
after(async () => { await server?.close() })
const render=(component, props) => renderToStaticMarkup(createElement(MemoryRouter,{},createElement(component,props)))

test('finance overview renders authoritative values and never invents balances', () => {
  const markup=render(Metrics,{summary:{registration_revenue_kobo:182000000,other_income_kobo:18000000,total_income_kobo:200000000,expenditure_kobo:54000000,available_balance_kobo:146000000}})
  for (const key of ['registration_revenue_kobo','other_income_kobo','total_income_kobo','expenditure_kobo','available_balance_kobo']) assert.ok(markup.includes('data-finance-metric="'+key+'"'))
  assert.match(markup,/1,460,000\.00/)
  assert.match(render(Metrics,{summary:{available_balance_kobo:-10500}}),/-₦105\.00/)
  assert.equal((render(Metrics,{summary:null}).match(/Unavailable/g)||[]).length,5)
  assert.match(render(Metrics,{summary:{registration_revenue_kobo:100,other_income_kobo:200,expenditure_kobo:100}}),/Available balance<\/dt><dd>Unavailable/)
})

test('finance overview is permission and edition-gated before rendering or fetching', () => {
  assert.equal(render(Panel,{edition:1,allowed:false}), '')
  assert.equal(render(Panel,{edition:'invalid',allowed:true}), '')
  assert.match(render(Panel,{edition:1,allowed:true}),/Loading finance totals/)
  const campsite=readFileSync(new URL('../pages/CampsiteFoundation.jsx',import.meta.url),'utf8')
  const dashboard=readFileSync(new URL('../pages/Operations.jsx',import.meta.url),'utf8')
  assert.match(campsite,/user\?\.can_access_campsite && user\?\.permissions\?\.finance && <FinanceSummaryPanel/)
  assert.match(dashboard,/user\?\.permissions\?\.finance && data\.can_view_finance && <FinanceSummaryPanel/)
  const component=readFileSync(new URL('../components/operations/FinanceSummaryPanel.jsx',import.meta.url),'utf8')
  assert.match(component,/summary: '1'/)
  assert.match(component,/cache: 'no-store'/)
  assert.doesNotMatch(component,/localStorage|sessionStorage|rememberPage/)
})
