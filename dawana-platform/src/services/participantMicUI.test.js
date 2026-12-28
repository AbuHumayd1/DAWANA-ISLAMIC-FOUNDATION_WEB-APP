import test,{before,after} from 'node:test'
import assert from 'node:assert/strict'
import {createServer} from 'vite'
import {createElement} from 'react'
import {renderToStaticMarkup} from 'react-dom/server'
let vite,Board
before(async()=>{vite=await createServer({configFile:false,server:{middlewareMode:true,hmr:false,ws:false},appType:'custom'});Board=(await vite.ssrLoadModule('/src/components/competitions/HifzParticipant.jsx')).ParticipantBoard})
after(async()=>{await vite?.close()})
const game={kind:'quran',role:'participant',phase:'reciting',current:{name:'Synthetic contestant',category:'One Juz'},count:4,used:[0],slot:0,closed:false,can_select:false,passage:{lines:[['NEVER_EXPOSE_PASSAGE']]},marks:{secret:'NEVER_EXPOSE_MARKS'}}
const render=(overrides={},connected=true)=>renderToStaticMarkup(createElement(Board,{game:{...game,...overrides},connected,busy:false,select:()=>{},microphone:createElement('button',null,'Start microphone')}))
test('participant display stays number-only even when an erroneous response contains private fields',()=>{
 const html=render();assert.match(html,/Question 1 is open/);assert.match(html,/Start microphone/);assert.doesNotMatch(html,/NEVER_EXPOSE|qr-passage/)
})
test('participant microphone control disappears before opening, after closing, when paused or disconnected',()=>{
 for(const html of [render({slot:null,used:[],selected_slot:0}),render({closed:true}),render({paused:true}),render({},false)])assert.doesNotMatch(html,/Start microphone/)
})
