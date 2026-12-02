import test from 'node:test'
import assert from 'node:assert/strict'
import {campClock,campMidnight} from './campClock.js'
const edition={camp_start_date:'2026-12-23',camp_end_date:'2027-01-01'}
test('countdown targets midnight WAT independent of viewer timezone',()=>{
 assert.equal(campMidnight(edition.camp_start_date),Date.parse('2026-12-22T23:00:00Z'))
 assert.deepEqual(campClock(edition,Date.parse('2026-12-22T22:59:59Z')),{stage:'before',total:10,days:0,hours:0,minutes:0,seconds:1})
})
test('arrival, during, final and after phases respect inclusive dates',()=>{
 for(const [time,stage,day] of [['2026-12-22T23:00:00Z','arrival',1],['2026-12-25T23:00:00Z','during',4],['2026-12-31T23:00:00Z','final',10],['2027-01-01T23:00:00Z','after',10]])assert.deepEqual(campClock(edition,Date.parse(time)),{stage,day,total:10})
})
test('missing, invalid and reversed dates never invent an edition',()=>{
 assert.equal(campClock(null),null)
 assert.equal(campClock({camp_start_date:'2026-02-30',camp_end_date:'2026-03-01'}),null)
 assert.equal(campClock({camp_start_date:'2027-01-01',camp_end_date:'2026-12-23'}),null)
})
