import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createMovementDispatcher} from './continuousTrackingDispatch.js'
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms))
test('after first recognition, later words wait for a fresh revision and keep moving',async()=>{
 let state={revision:1,position:0},active=true,calls=[],pendingCommit=null
 const d=createMovementDispatcher({getState:()=>state,interval:10,isActive:()=>active,
  send:async(position,snapshot)=>{calls.push([position,snapshot.revision]);pendingCommit={revision:snapshot.revision+1,position};return true}})
 try{
  d.offer(1);await delay(5);d.offer(2);d.offer(3);await delay(25)
  assert.deepEqual(calls,[[1,1]]) // React still reports the first revision
  state=pendingCommit;await delay(70);assert.deepEqual(calls,[[1,1],[3,2]])
  state=pendingCommit;d.offer(4);await delay(30);assert.deepEqual(calls,[[1,1],[3,2],[4,3]])
  active=false;d.offer(5);await delay(20);assert.equal(calls.length,3)
 }finally{d.stop()}
})
test('stale candidates, invalid jumps and cancelled writes never move a new passage',async()=>{
 let state=null,active=true,now=0,calls=0,events=[]
 const d=createMovementDispatcher({clock:()=>now,getState:()=>state,interval:10,isActive:()=>active,
  send:async()=>{calls++;return true},onEvent:type=>events.push(type)})
 try{
  d.offer(1);now=4000;await delay(60);assert.ok(events.includes('stale-audio'));assert.equal(calls,0)
  state={revision:1,position:0};d.offer(20);await delay(10);assert.ok(events.includes('position-jump'))
  active=false;d.offer(2);await delay(10);assert.equal(calls,0)
 }finally{d.stop()}
})
test('a genuine failed write cannot silently retry or create more movements',async()=>{
 let calls=0,events=[]
 const d=createMovementDispatcher({getState:()=>({revision:1,position:0}),isActive:()=>true,send:async()=>{calls++;return false},onEvent:type=>events.push(type)})
 d.offer(1);await delay(5);d.offer(2);await delay(10)
 assert.equal(calls,1);assert.ok(events.includes('write-rejected'))
})

test('synchronous local controller advances multiple candidates without waiting for React paint',async()=>{
 let current={revision:1,position:0},rendered={...current},calls=[]
 const d=createMovementDispatcher({getState:()=>current,interval:10,isActive:()=>true,
  send:async(position,state)=>{calls.push([position,state.revision]);current={position,revision:state.revision+1};return true}})
 try{
  d.offer(1);await delay(20);d.offer(2);await delay(20);d.offer(3);await delay(20)
  assert.deepEqual(calls,[[1,1],[2,2],[3,3]])
  assert.equal(current.position,3);assert.equal(rendered.position,0)
 }finally{d.stop()}
})


test('only private evidence-bound dispatcher admits a distant rewind from its current revision',async()=>{
 for(const allowed of [false,true]){
   let current={revision:12,position:29},calls=[]
   const d=createMovementDispatcher({getState:()=>current,isActive:()=>true,interval:0,allowRelocalization:allowed,send:async(p,s,diagnostic)=>{calls.push([p,diagnostic.relocalizedFrom]);current={position:p,revision:s.revision+1};return true}})
   try{
     d.offer(2,{relocalizedFrom:28});await delay(10);assert.equal(calls.length,0)
     d.offer(2,{relocalizedFrom:29});await delay(10);assert.equal(calls.length,allowed?1:0)
   }finally{d.stop()}
 }
})
