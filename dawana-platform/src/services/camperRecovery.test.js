import test from 'node:test'
import assert from 'node:assert/strict'
import {createServer} from 'vite'
import {createElement} from 'react'
import {renderToStaticMarkup} from 'react-dom/server'
import {MemoryRouter} from 'react-router-dom'
import {readFileSync} from 'node:fs'
import {visibleOperationsNavigation, visibleOperationsGroups} from './operationsNavigation.js'

test('camper recovery has a dedicated permission-gated navigation route', () => {
  const allowed={can_access_campsite:true,permissions:{camper_account_recovery:true}}
  const denied={can_access_campsite:true,permissions:{}}
  assert.equal(visibleOperationsNavigation(allowed).filter(i=>i.to.endsWith('/camper-account-recovery')).length,1)
  assert.equal(visibleOperationsGroups(allowed).flatMap(g=>g.items).filter(i=>i.to.endsWith('/camper-account-recovery')).length,1)
  assert.equal(visibleOperationsNavigation(denied).some(i=>i.to.endsWith('/camper-account-recovery')),false)
  const page=readFileSync(new URL('../pages/Operations.jsx',import.meta.url),'utf8')
  assert.match(page,/user\.can_access_campsite && user\.permissions\.camper_account_recovery/)
})

test('recovery defaults to a private search, never browser storage or account creation',async () => {
  const server=await createServer({configFile:false,server:{middlewareMode:true,hmr:false,ws:false},appType:'custom'})
  try {
    const nav=await server.ssrLoadModule('/src/components/operations/OperationsNavigation.jsx')
    const dashboard=await server.ssrLoadModule('/src/pages/CampsiteFoundation.jsx')
    const allowed={can_access_campsite:true,permissions:{camper_account_recovery:true}}
    const denied={can_access_campsite:true,permissions:{}}
    for (const Component of [nav.default,dashboard.default]) {
      const render=user=>renderToStaticMarkup(createElement(MemoryRouter,{initialEntries:['/dic/operations/camper-account-recovery']},createElement(Component,{user})))
      assert.match(render(allowed), /href="\/dic\/operations\/camper-account-recovery"/)
      assert.doesNotMatch(render(denied), /href="\/dic\/operations\/camper-account-recovery"/)
    }
    const mod=await server.ssrLoadModule('/src/components/operations/CamperAccountRecovery.jsx')
    const html=renderToStaticMarkup(createElement(mod.default))
    assert.match(html,/Camper Account Recovery/)
    assert.match(html,/Camper name, registration reference or participant ID/)
    assert.doesNotMatch(html,/Temporary password:|Username:|Generate temporary password/)
    const source=readFileSync(new URL('../components/operations/CamperAccountRecovery.jsx',import.meta.url),'utf8')
    assert.doesNotMatch(source,/localStorage|sessionStorage|console\.|rememberPage|register\(/)
    assert.match(source,/identity_confirmed: true/)
    assert.match(source,/cache: 'no-store'/)
    assert.match(source,/clearPrivate/)
    assert.match(source,/navigator\.clipboard\.writeText/)
  } finally {await server.close()}
})
