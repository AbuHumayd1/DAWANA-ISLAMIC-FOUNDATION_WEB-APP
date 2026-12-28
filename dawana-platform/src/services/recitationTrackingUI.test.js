import test,{before,after} from 'node:test'
import assert from 'node:assert/strict'
import {createElement} from 'react'
import {renderToStaticMarkup} from 'react-dom/server'
import {createServer} from 'vite'

let server,ui
before(async()=>{
  server=await createServer({configFile:false,server:{middlewareMode:true,hmr:false,ws:false},appType:'custom'})
  ui=await server.ssrLoadModule('/src/components/competitions/Recitation.jsx')
})
after(async()=>{await server?.close()})
const game={id:'event',kind:'quran',guided:true,question_scoring:true,phase:'reciting',
  current_id:'participant',current:{name:'Synthetic contestant'},entries:[],categories:[],scored:{},
  judges:3,used:[0],slot:0,count:4,closed:false,private_scoring:true,automatic_tracking_enabled:true,tracking:{position:2,paused:false,revision:0},
  passage:{start:'1:1',end:'1:1',ayah_starts:[[0,'1:1']],lines:[['بِسۡمِ','ٱللَّهِ','ٱلرَّحۡمَٰنِ','ٱلرَّحِيمِ']]},
  my_question:{scores:{Memorisation:12.5,Tajweed:7.5,Fluency:2.5},actions:[]}}
const render=(host,isLead=false,overrides={})=>renderToStaticMarkup(createElement(ui.RecitationDesk,
  {game:{...game,is_lead:isLead,...overrides},host,busy:false,action(){}}))
test('only host sees official voice controls; lead keeps manual tracking',()=>{
  const host=render(true)
  assert.match(host,/Voice tracking off/)
  assert.match(host,/Start voice tracking/)
  assert.match(host,/Microphone source/)
  assert.match(host,/Host \/ external microphone/)
  assert.match(host,/Participant’s own device/)
  assert.match(host,/Test participant microphone/)
  assert.match(host,/Microphone &amp; advanced settings/)
  assert.match(host,/Previous word/)
  assert.match(host,/Next word/)
  assert.match(host,/Pause tracking/)
  assert.doesNotMatch(host,/Check local Arabic support|Start experimental device recognition/)
  assert.match(host,/Āyah 1:1/)
  const lead=render(false,true)
  assert.match(lead,/Previous word/)
  assert.doesNotMatch(lead,/Voice tracking off|Start voice tracking|Microphone source/)
  const privateDesk=render(false,false)
  assert.doesNotMatch(privateDesk,/Voice tracking off|Start voice tracking|Microphone source|Previous word/)
  assert.match(privateDesk,/Private assessment/)
})
test('projector renders verified current word and ayah, never microphone controls',()=>{
  const html=renderToStaticMarkup(createElement(ui.Passage,{game,publicView:true}))
  assert.match(html,/Āyah 1:1/)
  assert.match(html,/qr-current/)
  assert.doesNotMatch(html,/Voice tracking off|Start voice tracking|Microphone|Check local Arabic support|judges submitted/)
})

test('official voice tracking defaults off and only host may enable it',()=>{
  const host=render(true,false,{automatic_tracking_enabled:false})
  assert.match(host,/Enable automatic tracking/)
  assert.match(host,/Official automatic tracking · Off/)
  assert.match(host,/Previous word/)
  assert.doesNotMatch(host,/Check local Arabic support/)
  const lead=render(false,true,{automatic_tracking_enabled:false})
  assert.match(lead,/Previous word/)
  assert.doesNotMatch(lead,/Enable automatic tracking|Disable automatic tracking|Check local Arabic support/)
  assert.match(render(true),/Disable automatic tracking/)
  assert.doesNotMatch(render(false,true),/Disable automatic tracking/)
})
test('host can preflight the participant microphone before opening a passage',()=>{
 const host=render(true,false,{phase:'ready',automatic_tracking_enabled:false})
 assert.match(host,/Test participant microphone before competition/)
 assert.match(host,/Enable automatic tracking/)
 const other=render(false,false,{phase:'ready',automatic_tracking_enabled:false})
 assert.doesNotMatch(other,/Test participant microphone before competition|Participant microphone/)
})
