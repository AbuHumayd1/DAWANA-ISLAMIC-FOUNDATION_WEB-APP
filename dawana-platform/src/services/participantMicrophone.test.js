import test from 'node:test'
import assert from 'node:assert/strict'
import {prepareParticipantMicrophone,prepareExternalRecitationStream,preferredMicrophone,rememberMicrophone,listMicrophones} from './participantMicrophone.js'
const ctx=class{async resume(){}async close(){this.closed=true}}
test('explicit participant device is selected and silent until model is ready',async()=>{
 let input,stops=0;const track={enabled:true,stop(){stops++}},stream={getTracks:()=>[track],getAudioTracks:()=>[track]}
 const mic=prepareParticipantMicrophone('usb',{Context:ctx,media:{async getUserMedia(value){input=value;return stream}}})
 await mic.stream;assert.deepEqual(input.audio.deviceId,{exact:'usb'});assert.equal(track.enabled,false);mic.enable();assert.equal(track.enabled,true)
 mic.release();mic.release();assert.equal(stops,1)
})
test('missing preferred microphone falls back to default once, denied permission does not',async()=>{
 let calls=0
 const track={stop(){}},stream={getTracks:()=>[track],getAudioTracks:()=>[track]}
 const media={async getUserMedia(){if(++calls===1)throw Object.assign(new Error(),{name:'NotFoundError'});return stream}}
 const mic=prepareParticipantMicrophone('gone',{Context:ctx,media});await mic.stream;assert.equal(mic.usedDefault,true);assert.equal(calls,2);mic.release()
 calls=0;const denied=prepareParticipantMicrophone('usb',{Context:ctx,media:{async getUserMedia(){calls++;throw Object.assign(new Error(),{name:'NotAllowedError'})}}})
 await assert.rejects(denied.stream);assert.equal(calls,1)
})
test('late permission after cancellation closes every track without enabling capture',async()=>{
 let ready,stopped=0;const track={enabled:true,stop(){stopped++}},stream={getTracks:()=>[track],getAudioTracks:()=>[track]}
 const mic=prepareParticipantMicrophone('',{Context:ctx,media:{getUserMedia(){return new Promise(r=>{ready=r})}}})
 mic.release();ready(stream);await assert.rejects(mic.stream);assert.equal(stopped,1)
})
test('device preference remains in supplied browser storage and listing only audio inputs',async()=>{
 const m=new Map(),storage={getItem:k=>m.get(k),setItem:(k,v)=>m.set(k,v),removeItem:k=>m.delete(k)}
 rememberMicrophone('usb',storage);assert.equal(preferredMicrophone(storage),'usb');rememberMicrophone('',storage);assert.equal(preferredMicrophone(storage),'')
 assert.deepEqual(await listMicrophones({async enumerateDevices(){return [{kind:'audioinput',deviceId:'usb',label:'USB'},{kind:'audiooutput',deviceId:'other'}]}}),[{id:'usb',label:'USB'}])
})

test('remote input never opens host microphone or stops a peer-owned track',async()=>{
  let stopped=0,closed=0
  const track={readyState:'live',stop(){stopped++}}
  const stream={getAudioTracks:()=>[track]}
  class Context{resume(){return Promise.resolve()}close(){closed++;return Promise.resolve()}}
  const prepared=prepareExternalRecitationStream(stream,{Context})
  assert.equal(await prepared.stream,stream)
  prepared.enable();prepared.release();prepared.release()
  assert.equal(stopped,0);assert.equal(closed,1)
  assert.throws(()=>prepareExternalRecitationStream({getAudioTracks:()=>[]},{Context}))
})
