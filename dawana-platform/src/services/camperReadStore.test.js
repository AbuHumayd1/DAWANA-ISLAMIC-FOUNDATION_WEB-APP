import test from 'node:test'
import assert from 'node:assert/strict'
import {createCamperReadStore} from './camperReadStore.js'
const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no});return {promise,resolve,reject}}
test('same session reads share in-flight work; repeat navigation is instant and refresh retains data',async()=>{
 let calls=0,clock=1000,pending=deferred()
 const store=createCamperReadStore(()=>{calls++;return pending.promise},{now:()=>clock})
 const a=store.read('/feedback/options/'),b=store.read('/feedback/options/')
 assert.equal(a,b);pending.resolve({items:[1]});await a
 assert.equal(calls,1);await store.read('/feedback/options/');assert.equal(calls,1)
 clock+=31000;pending=deferred();const refreshing=store.read('/feedback/options/')
 assert.deepEqual(store.snapshot('/feedback/options/').data,{items:[1]});assert.equal(store.snapshot('/feedback/options/').pending,true)
 pending.resolve({items:[2]});await refreshing;assert.deepEqual(store.snapshot('/feedback/options/').data,{items:[2]})
})
test('denied reads erase every private snapshot and discard outstanding responses',async()=>{
 const late=deferred()
 const store=createCamperReadStore(path=>path==='late'?late.promise:path==='deny'?Promise.reject(Object.assign(new Error('Forbidden'),{status:403})):Promise.resolve({private:1}))
 await store.read('previous');const old=store.read('late');await store.read('deny')
 assert.equal(store.snapshot('previous').data,null);assert.equal(store.snapshot('deny').error,'Forbidden')
 late.resolve({private:2});await old;assert.equal(store.snapshot('late').data,null)
})
test('logout and camper switches cannot repopulate a new scope from a late response',async()=>{
 const late=deferred();const prior=createCamperReadStore(()=>late.promise),next=createCamperReadStore(()=>Promise.resolve({items:[2]}))
 const a=prior.read('same');prior.clear();await next.read('same');late.resolve({items:[1]});await a
 assert.equal(prior.snapshot('same').data,null);assert.deepEqual(next.snapshot('same').data,{items:[2]})
})
test('submission invalidates previously read complaint history and errors never masquerade as empty data',async()=>{
 let n=0;const store=createCamperReadStore(()=>++n===2?Promise.reject(new Error('unavailable')):Promise.resolve({results:[]}))
 await store.read('history');store.invalidate('history');assert.equal(store.snapshot('history').data,null)
 await store.read('history');assert.equal(store.snapshot('history').error,'unavailable')
 await store.read('history',true);assert.deepEqual(store.snapshot('history').data,{results:[]})
})
