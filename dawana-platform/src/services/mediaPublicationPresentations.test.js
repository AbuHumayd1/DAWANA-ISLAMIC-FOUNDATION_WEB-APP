import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
const read=path=>readFileSync(new URL(path,import.meta.url),'utf8')

test('Articles & PDFs mounts the same public presentation library only in that collection',()=>{
  const media=read('../pages/Media.jsx')
  assert.match(media,/import PresentationLibrary from '\.\.\/components\/dic\/PresentationLibrary'/)
  assert.match(media,/selected === 'publications' && <PresentationLibrary scope="public" embedded \/>/)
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
