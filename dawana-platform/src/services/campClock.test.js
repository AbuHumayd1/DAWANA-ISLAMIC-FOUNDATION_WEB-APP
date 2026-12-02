import test from 'node:test'
import fs from 'node:fs'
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

test('countdown keeps readable text and aligned numerals without repeating landing page dates',()=>{
 const css=fs.readFileSync(new URL('../components/dic/CampCountdown.css',import.meta.url),'utf8')
 const component=fs.readFileSync(new URL('../components/dic/CampCountdown.jsx',import.meta.url),'utf8')
 const landing=fs.readFileSync(new URL('../pages/DIC.jsx',import.meta.url),'utf8')
 assert.match(css,/font-variant-numeric:lining-nums tabular-nums/)
 assert.match(css,/\.dic-page\.dic-campaign \.dic-hero \.camp-countdown > p\{color:var\(--on-brand\)/)
 assert.match(component,/showDates=true/)
 assert.match(component,/showDates && <p className="camp-countdown-date"/)
 assert.match(landing,/<CampCountdown edition=\{options\} compact showDates=\{false\} \/>/)
 assert.match(component,/Knowledge, faith and community await\./)
 assert.match(component,/midnight West Africa Time/)
})

test('public landing countdown spans the hero grid outside both content columns',()=>{
 const landing=fs.readFileSync(new URL('../pages/DIC.jsx',import.meta.url),'utf8')
 const css=fs.readFileSync(new URL('../pages/DICCampaign.css',import.meta.url),'utf8')
 assert.match(landing,/<DICInfoPanel[^>]*\/>\s*<\/div>\s*\{optionsState === 'ready' && <CampCountdown edition=\{options\} compact showDates=\{false\} \/>\}/)
 assert.match(css,/\.dic-hero-grid > \.camp-countdown\{grid-column:1\/-1;display:grid;/)
 assert.match(css,/\.dic-hero-grid > \.camp-countdown\{[^}]*background:var\(--panel-green\);border:1px solid var\(--line\)/)
 assert.match(css,/\.dic-hero-actions \.dic-campaign-details-link\{background:transparent;border:1px solid var\(--line\)/)
 assert.match(css,/\.dic-hero-grid > \.camp-countdown\{grid-template-columns:minmax\(0,1fr\);text-align:center/)
})
