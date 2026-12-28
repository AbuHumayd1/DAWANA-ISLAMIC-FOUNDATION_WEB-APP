import test from 'node:test'
import assert from 'node:assert/strict'
import {holdOpening,streamingMovementInterval} from './quranStreamingAlignment.js'

test('a familiar invocation word needs fresh neighbouring evidence to move the cursor',()=>{
  const words=['قل','اعوذ','برب','الفلق','الرجيم','ابن']
  assert.equal(holdOpening(words,1,null,1),true)
  assert.equal(holdOpening(words,1,{position:0,timeMs:100},400),false)
  assert.equal(holdOpening(words,4,{position:0,timeMs:100},500),true)
  assert.equal(holdOpening(words,5,{position:4,timeMs:100},3000),true)
  assert.equal(holdOpening(words,2,null,400),false)
  assert.equal(streamingMovementInterval(false,true),250)
})
