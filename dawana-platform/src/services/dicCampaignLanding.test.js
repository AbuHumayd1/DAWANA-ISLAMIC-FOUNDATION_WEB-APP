import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
const read=p=>readFileSync(new URL(p,import.meta.url),'utf8')
test('DIC campaign suppresses only already displayed promotional and theme artwork URLs',()=>{
 const dic=read('../pages/DIC.jsx')
 const editorial=read('../components/dic/DICEditorial.jsx')
 const archive=read('../components/media/PublishedStudioArchive.jsx')
 assert.match(dic,/onEditorialReady=\{setPromoUrls\}/)
 assert.match(editorial,/onEditorialReady\?\.\(/)
 assert.match(archive,/!exclusions.has\(item.url\)&&!exclusions.has\(item.playback_url\)/)
 assert.match(dic,/onThemeArtwork=\{setThemeArtwork\}/)
 assert.match(dic,/themeArtwork&&<a/)
 assert.ok(dic.indexOf('<CampShowcase />')<dic.indexOf('<PublishedStudioArchive destination="dic_landing"'))
})
test('compact registration card retains authoritative dates, fee table, registration gating and recovery links',()=>{
 const card=read('../components/dic/DICCampInfo.jsx')
 for(const field of ['camp_start_date','camp_end_date','registration_close_date','venue','early_bird_fee_ngn','regular_fee_ngn','registration_is_open']) assert.ok(card.includes(field))
 assert.match(card,/disabled=\{!canRegister\}/)
 assert.match(card,/dic\/register\/payment-return/)
 assert.match(card,/dic\/participant/)
})

test('editorial campaign uses shared tokens, preserves media modules and reuses registration handler',()=>{
 const dic=read('../pages/DIC.jsx')
 const css=read('../pages/DICCampaign.css')
 assert.match(dic, /<h1 className="dic-event-title">\{options\?\.name/)
 assert.match(dic, /<h2 className="dic-theme">\{theme\}/)
 assert.match(dic, /onClick=\{onRegister\} disabled=\{!canRegister\}/)
 assert.match(dic, /<DICInfoPanel options=\{options\}/)
 assert.match(dic, /<DICEditorial onEditorialReady=\{setPromoUrls\}/)
 assert.match(dic, /<CampShowcase \/>/)
 assert.match(dic, /<PhotoMosaic destination="dic_memories"/)
 assert.match(css,/background:var\(--brand-solid\);color:var\(--on-brand\);border:1px solid var\(--gold\)/)
 assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b/i)
})
