import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
const source = path => fs.readFileSync(new URL(path,import.meta.url),'utf8')
test('live refresh is scoped to visible screens and rank differences use server ranks',()=>{
 const scores=source('../components/dic/CamperScores.jsx')
 assert.match(scores,/30000/)
 assert.match(scores,/!document.hidden/)
 assert.match(scores,/ranks.get\(row.house_id\)-row.rank/)
 assert.match(scores,/old\?\.path === path/)
 assert.match(source('../components/dic/CampUpdates.jsx'),/30000/)
})
test('presentation uses published edition content and explicitly selected unchanged announcements',()=>{
 const display=source('../components/operations/LiveCampPresentation.jsx')
 assert.match(display,/key=\{edition.id\}/)
 assert.match(display,/value.body===row.body/)
 assert.match(display,/credentials:'omit'/)
 assert.match(display,/String\(item.edition\)!==String\(data.edition.year\)/)
 assert.match(display,/if\(!running\|\|review\)return/)
 assert.match(display,/muted loop playsInline/)
 assert.doesNotMatch(display,/localStorage|sessionStorage|dangerouslySetInnerHTML/)
})
test('command centre prioritises existing metrics and distinguishes arrival from attendance',()=>{
 const dashboard=source('../pages/CampsiteFoundation.jsx')
 assert.match(dashboard,/eligible_not_arrived/)
 assert.match(dashboard,/shortcutPriority/)
 assert.match(dashboard,/60000/)
 assert.match(dashboard,/phase=\{phase\}/)
})
