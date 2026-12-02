import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
const read=p=>fs.readFileSync(new URL(p,import.meta.url),'utf8')
test('lecturers keep stable original flyer links and native scroll track',()=>{
 const source=read('../components/dic/CampShowcase.jsx')
 assert.match(source,/className="showcase-lecturer-track" loop centered/)
 assert.match(source,/lecturers\.map\(\(lecturer,index\)/)
 assert.match(source,/href=\{resolveMediaUrl\(lecturer.image_url\)\}/)
 assert.doesNotMatch(source,/onTouchEnd|key=\{offset\}/)
})
test('opt-in looping settles in equivalent middle copy and avoids autoplay during interaction',()=>{
 const source=read('../components/media/MediaGlide.jsx')
 assert.match(source,/values\[count\+index%count\]/)
 assert.match(source,/inert=\{copy!==1\?true:undefined\}/)
 assert.match(source,/interacting.current\|\|\(automatic&&busy.current\)/)
 assert.match(source,/requestAnimationFrame/)
 assert.match(source,/prefers-reduced-motion: reduce/)
 assert.match(source,/pointercancel/)
})
test('mobile rails preserve artwork and large touch targets without variable active width',()=>{
 const css=read('../components/dic/CampShowcase.css')
 const shared=read('../components/media/MediaGlide.css')
 assert.match(css,/showcase-lecturer-track>\*\{flex-basis:76%!important/)
 assert.match(css,/showcase-flyer img\{object-fit:contain\}/)
 assert.match(shared,/min-width:44px;min-height:44px/)
 assert.match(shared,/scroll-snap-align:center/)
})
