import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createWordMetrics} from './voiceWordMetrics.js'
test('measures actual host updates without inventing missing words or treating repeated coordinates as new paint',()=>{
 const m=createWordMetrics()
 m.candidate({position:0,audioEventAt:100})
 m.paint(0,180,200)
 m.candidate({position:1,audioEventAt:250})
 m.candidate({position:2,audioEventAt:300})
 m.paint(2,390,420)
 m.paint(2,430,440)
 m.candidate({position:3,audioEventAt:1500})
 m.paint(3,1570,1600)
 assert.deepEqual(m.summary(),{hostP95:120,gapP95:1180,recognised:4,painted:3,skipped:1,stalls:1,longestGap:1180})
})
