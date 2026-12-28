import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import {alignRecitedWords,speechWords,createSpeechMatcher,localSpeechAvailability,installArabicPack,openLocalArabicRecognition} from './localRecitationTracking.js'

const verses=JSON.parse(fs.readFileSync(new URL('../../../backend/dic_competitions/hafs/verses.json',import.meta.url),'utf8'))
const words=verses.slice(7,18).flatMap(row=>row[3].flatMap(([,words])=>words))
const lines=[words]
const normal=(start,end)=>speechWords(words.slice(start,end).join(' '))
test('matches only contiguous unique verified passage words and recognises backward repetition',()=>{
  assert.ok(words.length>30)
  assert.equal(alignRecitedWords(lines,normal(2,7),0),6)
  assert.equal(alignRecitedWords(lines,normal(10,15),6),14)
  assert.equal(alignRecitedWords(lines,normal(5,10),14),9)
  assert.equal(alignRecitedWords(lines,normal(5,8),14),null)
  assert.equal(alignRecitedWords(lines,normal(25,30),0),null)
  assert.equal(alignRecitedWords(lines,normal(2,4),0),null)
  assert.equal(alignRecitedWords([words.slice(2,7),words.slice(2,7)],normal(2,7),0),null)
  assert.equal(alignRecitedWords(lines,speechWords('كلام غير مطابق للمقطع'),5),null)
})
test('normalization ignores only matching marks and never modifies displayed dataset',()=>{
  const source=verses[0][3][0][1]
  const original=source.slice()
  assert.equal(alignRecitedWords([source],speechWords('بسم الله الرحمن الرحيم'),0),3)
  assert.deepEqual(source,original)
  const surah=verses.filter(row=>row[1].startsWith('112:')).flatMap(row=>row[3].flatMap(([,words])=>words))
  assert.ok(surah.some(word=>word.includes('ۥ')))
  assert.equal(alignRecitedWords([surah],speechWords('ولم يكن له كفوا أحد'),surah.length-5),surah.length-1)
})
test('matcher uses final confident results, clears uncertain context and emits no fabricated match',()=>{
  const received=[]
  const matcher=createSpeechMatcher(value=>received.push(value))
  matcher.accept({isFinal:false,0:{confidence:1,transcript:'كلام'}})
  matcher.accept({isFinal:true,0:{confidence:.4,transcript:'كلام'}})
  matcher.accept({isFinal:true,0:{confidence:.9,transcript:'بسم الله'}})
  matcher.accept({isFinal:true,0:{confidence:.89,transcript:'الرحمن الرحيم'}})
  matcher.accept({isFinal:true,0:{confidence:0,transcript:'كلام'}})
  assert.deepEqual(received,[null,['بسم','الله'],['بسم','الله','الرحمن','الرحيم'],null])
})
function mock(status='available',local=true){
  const calls=[]
  let instance
  class Recognition {
    static async available(options){calls.push(['available',options]);return status}
    static async install(options){calls.push(['install',options]);return true}
    get processLocally(){return local&&this._local}
    set processLocally(value){this._local=value}
    start(){calls.push(['start',this.lang,this.processLocally]);instance=this}
    abort(){calls.push(['abort'])}
  }
  return {platform:{SpeechRecognition:Recognition},calls,instance:()=>instance}
}
test('does not use network speech or microphone if strict support/local pack is unavailable',async()=>{
  const legacy={SpeechRecognition:class {start(){throw Error('must not start')}}}
  assert.equal(await localSpeechAvailability(legacy),'unsupported')
  for(const value of ['unavailable','downloadable','downloading']){
    const m=mock(value)
    assert.equal(await localSpeechAvailability(m.platform),value)
    await assert.rejects(openLocalArabicRecognition({onWords(){},onStop(){}},m.platform))
    assert.ok(!m.calls.some(([name])=>name==='start'))
  }
  const m=mock('available',false)
  await assert.rejects(openLocalArabicRecognition({onWords(){},onStop(){}},m.platform))
  assert.ok(!m.calls.some(([name])=>name==='start'))
})
test('pack download explicitly local, cancellation before microphone, and stop releases callbacks',async()=>{
  const m=mock('downloadable')
  assert.equal(await installArabicPack(m.platform),true)
  assert.deepEqual(m.calls,[['install',{langs:['ar-SA'],processLocally:true,quality:'dictation'}]])
  const available=mock()
  await assert.rejects(openLocalArabicRecognition({onWords(){},onStop(){},isActive:()=>false},available.platform))
  assert.ok(!available.calls.some(([name])=>name==='start'))
  const seen=[],stopped=[]
  const tracker=await openLocalArabicRecognition({onWords:value=>seen.push(value),onStop:reason=>stopped.push(reason)},available.platform)
  assert.deepEqual(available.calls.at(-1),['start','ar-SA',true])
  const recognizer=available.instance()
  recognizer.onresult({resultIndex:0,results:[{isFinal:true,0:{confidence:.92,transcript:'بسم الله الرحمن'}}]})
  assert.deepEqual(seen,[['بسم','الله','الرحمن']])
  const delayed=recognizer.onresult
  tracker.stop()
  delayed({resultIndex:0,results:[{isFinal:true,0:{confidence:1,transcript:'الرحيم'}}]})
  assert.equal(seen.length,1)
  assert.ok(available.calls.some(([name])=>name==='abort'))
  assert.equal(stopped.length,0)
})
test('natural end or error requires explicit restart rather than another recognition request',async()=>{
  const m=mock();const messages=[]
  await openLocalArabicRecognition({onWords(){},onStop:message=>messages.push(message)},m.platform)
  m.instance().onend()
  assert.equal(messages.length,1)
  assert.equal(m.calls.filter(([name])=>name==='start').length,1)
})
