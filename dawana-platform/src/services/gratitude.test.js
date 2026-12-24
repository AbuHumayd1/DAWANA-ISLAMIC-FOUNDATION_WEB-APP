import test from 'node:test'
import assert from 'node:assert/strict'
import {portalView,activeDestination} from './premiumPortal.js'
import {visibleOperationsNavigation} from './operationsNavigation.js'
test('gratitude is a camper Explore destination without changing existing navigation',()=>{
 assert.equal(portalView('gratitude'),'gratitude')
 assert.equal(activeDestination('gratitude'),'explore')
})
test('only the server-issued gratitude permission displays the owner workspace',()=>{
 for(const permissions of [{},{media:true,competitions:true},{operations:true,camper_account_recovery:true}]){
  assert.equal(visibleOperationsNavigation({can_access_campsite:true,permissions}).some(x=>x.to.endsWith('/gratitude')),false)
 }
 assert.equal(visibleOperationsNavigation({permissions:{gratitude:true}}).some(x=>x.to.endsWith('/gratitude')),true)
})
