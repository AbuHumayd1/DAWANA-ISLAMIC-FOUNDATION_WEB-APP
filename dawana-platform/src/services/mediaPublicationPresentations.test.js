import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
const read=path=>readFileSync(new URL(path,import.meta.url),'utf8')

test('Articles & PDFs and dedicated DIC collection reuse one public presentation library',()=>{
  const media=read('../pages/Media.jsx')
  assert.match(media,/import PresentationLibrary from '\.\.\/components\/dic\/PresentationLibrary'/)
  assert.match(media,/const showPresentations = selected === 'publications' \|\| dicSelected && \['all','presentations'\]\.includes\(format\)/)
  assert.match(media,/showPresentations && <PresentationLibrary scope="public" embedded \/>/)
  assert.equal((media.match(/<PresentationLibrary\b/g)||[]).length,1)
  assert.match(media,/selected === 'publications'\) return \['article','document'\]\.includes\(item.kind\)/)
})

test('embedded public presentations retain canonical share links and direct DIC access',()=>{
  const library=read('../components/dic/PresentationLibrary.jsx')
  const app=read('../App.jsx')
  assert.match(library,/scope==='public'&&!embedded\?/)
  assert.match(library,/href=\{'\/dic\/presentations\?presentation='\+row.id\}/)
  assert.match(library,/scope==='public'\|\|scope==='camper'&&row.public/)
  assert.match(app,/path="\/dic\/presentations" element=\{<PresentationLibrary \/>\}/)
})

test('presentation documents do not require a cover banner or fetch a missing cover',()=>{
  const library=read('../components/dic/PresentationLibrary.jsx')
  const css=read('../components/dic/PresentationLibrary.css')
  assert.doesNotMatch(library,/pl-card-art/)
  assert.match(library,/className="pl-document-icon"[^>]*><SlideIcon small\/>\{row.has_cover&&<img loading="lazy"/)
  assert.match(library,/Optional thumbnail<input type="file" name="cover" accept="\.jpg,\.jpeg,\.png,\.webp"\/>/)
  assert.match(library,/row.has_pdf\?'pl-secondary':'pl-primary'/)
  assert.match(css,/\.pl-document-icon[^}]*width:48px; height:48px/)
  assert.doesNotMatch(css,/article:only-child|\.pl-card-art/)
})

test('DIC media format is navigable and isolates its presentations from recording results',()=>{
  const media=read('../pages/Media.jsx')
  assert.match(media,/const formats = dicSelected \? \['all','presentations','videos','audio'\]/)
  assert.match(media,/const presentationOnly = dicSelected && format === 'presentations'/)
  assert.match(media,/if \(presentationOnly\) return false/)
  assert.match(media,/!presentationOnly && <>/)
  assert.match(media,/next\.delete\('format'\)/)
  assert.match(media,/next\.set\('format', value\)/)
  assert.match(media,/row\.programme === 'dic'/)
  const css=read('../pages/MediaCollections.css')
  assert.match(css,/\.media-clean-collections\{display:flex;flex-wrap:wrap/)
  assert.match(css,/\.media-clean-collections button\{[^}]*min-height:44px/)
})
