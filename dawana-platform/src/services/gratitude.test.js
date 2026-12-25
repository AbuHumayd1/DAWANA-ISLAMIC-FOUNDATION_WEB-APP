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

import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'
test('gratitude overview uses six concise summary metrics with every required count represented',async()=>{
 const server=await createServer({configFile:false,server:{middlewareMode:true,hmr:false,ws:false},appType:'custom'})
 try{
  const {GratitudeSummary, GratitudeEmpty}=await server.ssrLoadModule('/src/components/dic/Gratitude.jsx')
  const counts={total:17,unreviewed:6,reviewed:11,shortlisted:3,finalist:2,winner:1,document:8,handwritten:5,audio:4,new:4,under_review:2}
  const metrics=renderToStaticMarkup(createElement(GratitudeSummary,{counts}))
  assert.equal((metrics.match(/<dt>/g)||[]).length,6)
  for(const [label,count] of [['Total submissions',17],['To review',6],['Reviewed',11],['Shortlisted',3],['Finalists',2],['Winners',1]])assert.ok(metrics.includes('<dt>'+label+'</dt><dd>'+count+'</dd>'))
  for(const [label,count] of [['documents',8],['handwritten',5],['audio',4],['new',4],['under review',2]])assert.ok(metrics.includes('<b>'+count+'</b> '+label))
  assert.match(renderToStaticMarkup(createElement(GratitudeEmpty)),/No stories yet/)
  assert.match(renderToStaticMarkup(createElement(GratitudeEmpty,{filtered:true})),/No matching stories/)
 }finally{await server.close()}
})
