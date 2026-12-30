import test,{before,after} from 'node:test'
import assert from 'node:assert/strict'
import {createServer} from 'vite'
import {createElement} from 'react'
import {renderToStaticMarkup} from 'react-dom/server'
import {MemoryRouter} from 'react-router-dom'
import {portalView,activeDestination} from './premiumPortal.js'
let server,Experience
before(async()=>{server=await createServer({configFile:false,server:{middlewareMode:true,hmr:false,ws:false},appType:'custom'});Experience=(await server.ssrLoadModule('/src/components/dic/CamperExperience.jsx')).default})
after(async()=>await server?.close())
const person={id:'person-1',name:'Authorized Camper',registration_item_id:1,eligibility:{eligible:true,code:'verified_paid'},registration_basis:'tutor'}
const order={reference:'booking',edition:'DIC 2026',participants:[person]}
const render=(orders,view='home')=>renderToStaticMarkup(createElement(MemoryRouter,{initialEntries:['/dic/participant?view='+view]},createElement(Experience,{orders,expiresAt:'2026-12-23T10:00:00Z'})))
test('one camper is named without an interactive listbox',()=>{const html=render([order]);assert.match(html,/cp-single-camper/);assert.match(html,/Authorized Camper/);assert.doesNotMatch(html,/aria-haspopup="listbox"|data-multiple="true"/)})
test('multiple authorized campers retain a functioning controlled selector',()=>{const html=render([{...order,participants:[person,{...person,id:'person-2',registration_item_id:2,name:'Authorized Sibling'}]}]);assert.match(html,/aria-haspopup="listbox"/);assert.match(html,/data-multiple="true"/);assert.match(html,/My camper/)})
test('Learning Resources and old recording/presentation links resolve inside Explore; certificates stay in Me',()=>{
  for(const view of ['learning','recordings','presentations']){assert.equal(portalView(view),view);assert.equal(activeDestination(view),'explore')}
  assert.equal(portalView('certificate'),'certificate');assert.equal(activeDestination('certificate'),'me')
})
test('old direct links render one Learning Resources heading and the matching private library',()=>{
  for(const view of ['learning','presentations','recordings']){
    const html=render([order],view)
    assert.equal((html.match(/<h1 id="cp-learning-heading">Learning Resources<\/h1>/g)||[]).length,1)
    assert.match(html,/aria-label="Learning resource types"/)
    assert.match(html,/>Slides<\/button>/)
    assert.match(html,/>Recordings<\/button>/)
    if(view==='recordings'){
      assert.match(html,/aria-pressed="true"[^>]*><svg[^>]*>[^]*?Recordings<\/button>/)
      assert.match(html,/aria-label="Preparing recordings"/)
      assert.doesNotMatch(html,/data-scope="camper"/)
    }else{
      assert.match(html,/data-scope="camper"/)
      assert.match(html,/Camp Presentations/)
      assert.doesNotMatch(html,/aria-label="Preparing recordings"/)
    }
    assert.doesNotMatch(html,/Participation certificate/)
  }
})
