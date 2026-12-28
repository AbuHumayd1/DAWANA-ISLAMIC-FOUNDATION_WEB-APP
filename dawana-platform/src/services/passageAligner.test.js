import test from 'node:test'
import assert from 'node:assert/strict'
import {createPassageAligner} from './passageAligner.js'

// Synthetic posteriors: these check the alignment logic, not recognition accuracy.
const vocab=['','|',...'bdfgklmnrstwyzaiu'].map(char=>({char}))
const inventory={vocab},id=c=>vocab.findIndex(v=>v.char===c)
const make=forms=>forms.map((f,i)=>({word:{surah:1,ayah:1,word:i+1},forms:[f]}))
const passage=['bada','kilu','mira','sutu','nafa']
function harness(forms=passage,options){
  const moves=[];let frame=0
  const aligner=createPassageAligner({words:make(forms),inventory,options,emit:e=>moves.push(e)})
  const push=rows=>{
    const ids=[],probs=[]
    for(const [a,p] of rows){ids.push(a,0);probs.push(p,1-p)}
    aligner.process([{frameMs:40,posteriors:{startFrame:frame,nFrames:rows.length,k:2,ids,probs}}]);frame+=rows.length
  }
  const say=text=>push([...text].flatMap(c=>[[id(c),.95],[0,.02],[0,.02]]))
  const quiet=n=>push(Array.from({length:n},()=>[0,.02]))
  return {moves,say,quiet,positions:()=>moves.map(m=>m.position)}
}
test('follows forward one word at a time, while the word is being spoken',()=>{
  const h=harness()
  h.say('bada');h.say('ki')
  assert.deepEqual(h.positions(),[1])
  h.say('lu');h.say('mira');h.say('sutu');h.say('nafa')
  assert.deepEqual(h.positions(),[1,2,3,4])
  assert.ok(h.moves.every(m=>m.epoch===0&&m.source==='sequential'))
})
test('silence after speech never advances',()=>{
  const h=harness();h.say('badakilu');const before=h.moves.length;h.quiet(500)
  assert.equal(h.moves.length,before)
})
test('returns to an earlier word without a pause and then continues',()=>{
  const h=harness();h.say('badakilumirasutu');h.say('kilu')
  assert.equal(h.positions().at(-1),1)
  assert.equal(h.moves.at(-1).source,'relocated');assert.equal(h.moves.at(-1).epoch,1)
  h.say('mira')
  assert.equal(h.positions().at(-1),2)
})
test('restarts from the opening after the passage has finished',()=>{
  const h=harness();h.say(passage.join(''));h.say('badakilu')
  assert.deepEqual(h.positions(),[1,2,3,4,0,1])
})
test('keeps timestamps strictly increasing',()=>{
  const h=harness();h.say(passage.join(''));h.say(passage.join(''))
  assert.ok(h.moves.every((m,i)=>!i||m.timeMs>h.moves[i-1].timeMs))
})
test('an identical refrain continues in order instead of jumping to its twin',()=>{
  const h=harness(['bada','kilu','mira','sutu','kilu','nafa'])
  h.say('badakilumirasutukilunafa')
  assert.deepEqual(h.positions(),[1,2,3,4,5])
})
test('speech that is not in the passage does not move the highlight',()=>{
  const h=harness();h.say('bada');h.say('gwzygwzyfdgwzy')
  assert.deepEqual(h.positions(),[])
})
test('ignores replayed frames and malformed posteriors',()=>{
  const moves=[],a=createPassageAligner({words:make(passage),inventory,emit:e=>moves.push(e)})
  a.process([{frameMs:40},{frameMs:40,posteriors:{startFrame:0,nFrames:2,k:2,ids:[1],probs:[1]}}])
  assert.equal(moves.length,0)
})

test('malformed posterior rows cannot poison the stream or move the highlight',()=>{
  const moves=[],a=createPassageAligner({words:make(passage),inventory,emit:e=>moves.push(e)})
  let frame=0
  const feed=(ids,probs)=>a.process([{frameMs:40,posteriors:{startFrame:frame++,nFrames:1,k:2,ids,probs}}])
  feed([id('b'),0],[NaN,.05])
  feed([vocab.length,0],[.95,.05])
  feed([id('k'),0],[1.01,0])
  a.process([{frameMs:40,posteriors:{startFrame:frame,nFrames:1,k:2}}])
  assert.equal(moves.length,0)
  const say=text=>{for(const char of text){feed([id(char),0],[.95,.05]);feed([0,0],[.02,.98]);feed([0,0],[.02,.98])}}
  say('badakilumirasutunafa');say('badakilu')
  assert.deepEqual(moves.map(m=>m.position),[1,2,3,4,0,1])
})
