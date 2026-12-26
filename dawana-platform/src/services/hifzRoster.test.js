import test, { before, after } from 'node:test'
import assert from 'node:assert/strict'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'

let server, ui
before(async () => {
  server = await createServer({configFile:false,server:{middlewareMode:true,hmr:false,ws:false},appType:'custom'})
  ui = await server.ssrLoadModule('/src/components/competitions/Recitation.jsx')
})
after(async () => { await server?.close() })
const entries=[
  {id:'1',name:'Synthetic One',category:'1 Juz',parts:[30]},
  {id:'2',name:'Synthetic Two',category:'2 Ajzā’',parts:[1,2]},
  {id:'3',name:'Synthetic Three',category:'3 Ajzā’',parts:[3,4,5]},
  {id:'4',name:'Synthetic Unassigned',category:'',parts:[]}
]
const roster={campers:entries.map((row,i)=>({
  id:row.id,name:row.name,participant_number:'QA-'+(i+1),house:i%2+1,house_name:i%2?'Olive':'Cedar',
  academic_class:1,class_name:'Tahdheeb Upper'
})),classes:[{id:1,name:'Tahdheeb Upper'}]}
const game={id:'event',kind:'quran',guided:true,question_scoring:true,registration:true,phase:'ready',
  judges:0,categories:['1 Juz','2 Ajzā’','3 Ajzā’'],entries,scored:{},absent:[]}
const render=(overrides={},host=true)=>renderToStaticMarkup(createElement(ui.RecitationDesk,{
  game:{...game,...overrides},roster,host,busy:false,action(){}}))

test('host roster groups authoritative entries and includes camp identity, filters and category export',()=>{
  const html=render()
  assert.match(html, /<strong>4<\/strong><small>Total registered/)
  assert.match(html, /One Juz’ — جزء واحد · 1/)
  assert.match(html, /Two Juz’ — جزآن · 1/)
  assert.match(html, /Three Juz’ — ثلاثة أجزاء · 1/)
  assert.match(html, /Unassigned · 1/)
  for(const label of ['QA-1','Cedar','Tahdheeb Upper','Search contestants','All categories','All houses','All classes','Register camper','Export category CSV'])assert.ok(html.includes(label),label)
  assert.equal((html.match(/disabled="">Start recitation/g)||[]).length,3)
  assert.doesNotMatch(html, /Scored|Completed/)
})
test('active and completed queue retains accurate status and prevents category edits after commencement',()=>{
  const html=render({phase:'reciting',judges:3,current_id:'2',scored:{'1':3},current:{name:'Synthetic Two'}})
  assert.match(html,/Completed/)
  assert.match(html,/Currently competing/)
  assert.match(html,/Awaiting turn/)
  assert.doesNotMatch(html,/Register camper|Edit category/)
  const finished=render({phase:'finished',judges:3,scored:{'1':3,'2':3,'3':3}})
  assert.match(finished,/Registered contestants/)
  assert.doesNotMatch(finished,/disabled="">Edit category/)
})
test('judges cannot render roster identity, counts or export controls',()=>{
  const html=render({},false)
  assert.doesNotMatch(html,/QA-1|Registered contestants|Export category CSV|Edit category/)
})

test('pre-start registration is a visible primary action in both current and older guided sessions',()=>{
  for(const questionScoring of [true,false]){
    const html=render({question_scoring:questionScoring})
    assert.match(html, /class="cc-primary">Register camper<\/button>/)
    assert.doesNotMatch(html, /<summary>Register or edit a camper/)
    assert.match(html, /Edit category/)
  }
  assert.doesNotMatch(render({paused:true}), /Register camper|Edit category/)
  assert.doesNotMatch(render({},false), /Register camper/)
})
