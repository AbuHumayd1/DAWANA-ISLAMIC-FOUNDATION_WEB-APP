import test from 'node:test'
import assert from 'node:assert/strict'
import {onRequestGet} from '../../functions/presentation-files/[id]/[kind].js'
const id='54f05bea-c811-416d-90df-fc4729e4dc04',kind='pdf',env={DIC_PRESENTATIONS_EDGE_SECRET:'synthetic-only'}
const url='https://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.r2.cloudflarestorage.com/dawana-production-private/camp-presentations/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.pdf?X-Amz-Signature=fake'
test('edge checks backend authorization every request and never exposes the R2 capability',async()=>{
  const previous=global.fetch;let calls=[]
  try{
    global.fetch=async (u,options)=>{calls.push([String(u),options]);return calls.length===1?Response.json({url,mime:'application/pdf'}):new Response('sample',{headers:{'Content-Length':'6'}})}
    const r=await onRequestGet({params:{id,kind},env})
    assert.equal(r.status,200);assert.equal(await r.text(),'sample');assert.equal(r.headers.get('Location'),null)
    assert.match(r.headers.get('Cache-Control'),/no-store/)
    assert.equal(calls[0][1].headers['X-Presentation-Edge'],'synthetic-only')
    assert.equal(calls[0][1].redirect,'manual')
    assert.equal(calls[1][1].redirect,'manual')
    global.fetch=async()=>new Response('gone',{status:404})
    assert.equal((await onRequestGet({params:{id,kind},env})).status,404)
  }finally{global.fetch=previous}
})
test('edge rejects untrusted signing host and missing credentials',async()=>{
  const previous=global.fetch
  try{
    global.fetch=async()=>Response.json({url:'https://evil.invalid/file',mime:'application/pdf'})
    assert.equal((await onRequestGet({params:{id,kind},env})).status,503)
    assert.equal((await onRequestGet({params:{id,kind},env:{}})).status,503)
  }finally{global.fetch=previous}
})

test('pre-December 22 Workers reject redirect:error; manual mode blocks both redirect hops',async()=>{
  const previous=global.fetch;let calls=[]
  try{
    // Older Pages runtime rejects redirect:error before any network request.
    global.fetch=async (u,options)=>{assert.equal(options.redirect,'manual');calls.push(String(u));return new Response(null,{status:302,headers:{Location:'https://evil.invalid/auth'}})}
    let r=await onRequestGet({params:{id,kind},env});assert.equal(r.status,503);assert.equal(r.headers.get('Location'),null);assert.equal(calls.length,1)
    calls=[]
    global.fetch=async (u,options)=>{assert.equal(options.redirect,'manual');calls.push(String(u));return calls.length===1?Response.json({url,mime:'application/pdf'}):new Response(null,{status:307,headers:{Location:'https://evil.invalid/file'}})}
    r=await onRequestGet({params:{id,kind},env});assert.equal(r.status,404);assert.equal(r.headers.get('Location'),null);assert.equal(calls.length,2);assert.ok(calls.every(x=>!x.startsWith('https://evil.invalid')))
  }finally{global.fetch=previous}
})
