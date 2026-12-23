import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'

function demo() {
  const html = fs.readFileSync(new URL('../../public/dic-practice.html', import.meta.url), 'utf8')
  const script = html.match(/<script>([\s\S]*?)<\/script>/)[1]
  let now = 100000
  const main = {innerHTML:''}
  const context = vm.createContext({
    Date: class extends Date { static now() { return now } },
    document:{querySelector:()=>main, querySelectorAll:()=>[]},
    setInterval:()=>{}, alert:()=>{}, confirm:()=>true
  })
  const run = code => vm.runInContext(code,context)
  run(script)
  run('openGame(2); startK()')
  return {run, text:()=>main.innerHTML, advance:ms=>{now+=ms}}
}

test('both players can answer once in either order using the same countdown', () => {
  const {run,text,advance} = demo()
  assert.match(text(), /20s/)
  assert.doesNotMatch(text(), /Save answer|Confirm answer/)
  const deadline = run('k.end')
  advance(4200)
  run('answer(1,live[0][5]); answer(1,(live[0][5]+1)%4)')
  assert.equal(run('k.end'),deadline)
  assert.equal(run('k.answers[1][0]===live[0][5]'),true)
  assert.equal(run('Boolean(k.answers[0])'),false)
  assert.match(text(), /16s/)
  assert.match(text(), /Answer locked/)
  run('answer(0,live[0][5])')
  assert.equal(run('k.p'),'reveal')
  assert.equal(run('k.s[0]>0 && k.s[1]>0'),true)
  const score = run('k.s.join()')
  run('revealK(); answer(0,0)')
  assert.equal(run('k.s.join()'),score)
})

test('the question reveals on timeout and late answers do not count', () => {
  const {run,advance} = demo()
  advance(20001)
  run('answer(1,0)')
  assert.equal(run('k.p'),'reveal')
  assert.equal(run('k.s.join()'),'0,0')
  run('nextK()')
  assert.equal(run('k.index ?? k.i'),1)
  assert.equal(run('k.answers.filter(Boolean).length'),0)
})

test('pause blocks answers and resume preserves remaining time', () => {
  const {run,advance} = demo()
  advance(7000)
  run('pause(); answer(0,0)')
  assert.equal(run('k.answers.length'),0)
  advance(3000)
  run('pause()')
  assert.equal(run('k.end-Date.now()'),13000)
})

test('Aminah can answer first while projector shows only the shared question', () => {
  const {run,text,advance} = demo()
  const deadline = run('k.end')
  assert.doesNotMatch(run('kahoot(true)'), /kahoot-lanes|onclick=|Answer [ABCD]<\/b>|Answer locked/)
  run('answer(0,live[0][5])')
  assert.equal(run('k.end'),deadline)
  assert.equal(run('k.answers.filter(Boolean).length'),1)
  assert.match(run('kahoot(true)'), /1 \/ 2 locked/)
  assert.doesNotMatch(run('kahoot(true)'), /Answer [ABCD]<\/b>|onclick=/)
  assert.equal(run('k.s.join()'),'0,0')
  advance(1200)
  run('answer(1,(live[0][5]+1)%4)')
  assert.equal(run('k.p'),'reveal')
  assert.equal(run('k.s[0]>0 && k.s[1]===0'),true)
  assert.match(run('kahoot(true)'), /Answer [ABCD]<\/b>/)
  assert.doesNotMatch(run('kahoot(true)'), /onclick=/)
  assert.match(text(), /Next question/)
})
