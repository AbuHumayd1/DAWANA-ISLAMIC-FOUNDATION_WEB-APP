import test from 'node:test'
import assert from 'node:assert/strict'
import {verifiedReference,REFERENCE_SHA,modelAsset,modelUrl} from './recognitionAssets.js'
const bytes=n=>new Uint8Array([n]).buffer
test('cached reference is verified and reused, corrupt copies fetched again',async()=>{
 let current=bytes(1),fetches=0
 const cache={async match(){return current?new Response(current):null},async delete(){current=null},async put(_,response){current=await response.arrayBuffer()}}
 const deps={cacheApi:{async open(){return cache}},fetcher:async()=>{fetches++;return new Response(bytes(1))},verify:async b=>new Uint8Array(b)[0]===1?REFERENCE_SHA:'bad'}
 assert.deepEqual(await verifiedReference('ref',deps),bytes(1));assert.equal(fetches,0)
 current=bytes(9);assert.deepEqual(await verifiedReference('ref',deps),bytes(1));assert.equal(fetches,1)
 assert.deepEqual(await verifiedReference('ref',deps),bytes(1));assert.equal(fetches,1)
})
test('corrupt HTTP-cache response retries once and rejects unverified reference',async()=>{
 let calls=[]
 await assert.rejects(verifiedReference('ref',{cacheApi:null,verify:async()=> 'bad',fetcher:async(_,options)=>{calls.push(options.cache);return new Response(bytes(9))}}),/integrity/)
 assert.deepEqual(calls,['force-cache','reload'])
 assert.notEqual(modelAsset('lite').sha,modelAsset('full').sha)
 assert.match(modelUrl('full'),/full-c16-l256-int8/)
})
