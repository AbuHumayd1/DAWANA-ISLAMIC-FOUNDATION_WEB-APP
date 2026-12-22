import test from 'node:test'
import assert from 'node:assert/strict'
import {REHEARSAL_ENTRY,applyRehearsalTracking,expireRehearsalTracking,initialRehearsalTracking,publicRehearsalTracking} from './voiceRehearsal.js'

const request=(mode,revision,extra={})=>({entry:REHEARSAL_ENTRY,slot:0,mode,tracking_revision:revision,...extra})
test('rehearsal local reducer follows and resets only the private word position',()=>{
  let state=initialRehearsalTracking()
  for(const req of [request('start_auto',0,{session:'local'}),request('auto_move',1,{session:'local',position:4}),
    request('move',2,{position:2}),request('pause',3),request('resume',4)]){
    const next=applyRehearsalTracking(state,req,40,1000)
    assert.equal(next.ok,true)
    state=next.state
  }
  assert.deepEqual(state,{position:2,paused:false,revision:5})
  assert.equal(applyRehearsalTracking(state,request('auto_move',5,{session:'local',position:8}),40).ok,false)
  assert.equal(applyRehearsalTracking(state,{...request('move',5,{position:8}),entry:'official-event'},40).ok,false)
  assert.equal(applyRehearsalTracking(state,request('mark_question',5),40).ok,false)
})
test('rehearsal isolates writer, rejects stale moves, expires without storing a session',()=>{
  let state=applyRehearsalTracking(initialRehearsalTracking(),request('start_auto',0,{session:'local'}),40,1000).state
  assert.deepEqual(publicRehearsalTracking(state),{position:0,paused:false,revision:1,mode:'automatic',epoch:1})
  assert.equal(applyRehearsalTracking(state,request('auto_move',1,{session:'wrong',position:3}),40,1001).ok,false)
  assert.equal(applyRehearsalTracking(state,request('auto_move',0,{session:'local',position:3}),40,1001).ok,false)
  assert.equal(applyRehearsalTracking(state,request('auto_move',1,{session:'local',position:23}),40,1001).ok,false)
  state=expireRehearsalTracking(state,121001)
  assert.deepEqual(state,{position:0,paused:false,revision:2})
  assert.equal(applyRehearsalTracking(state,request('auto_move',2,{session:'local',position:3}),40,121002).ok,false)
})
