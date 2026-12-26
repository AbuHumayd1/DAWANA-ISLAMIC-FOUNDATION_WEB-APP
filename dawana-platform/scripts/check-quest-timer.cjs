/* Isolated Chromium acceptance: separate host/projector browser storage,
   controlled 2-second projector delay and visibility, synthetic state only. */
const assert=require('node:assert/strict')
const fs=require('node:fs'),path=require('node:path')
const {chromium}=require(process.env.PLAYWRIGHT_MODULE_PATH||'playwright')
const base='http://127.0.0.1:5210'
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms))
const dist=path.resolve(process.env.QUEST_DIST||'dist')
const teams=[{id:1,name:'Synthetic A',colour:'#103E30'},{id:2,name:'Synthetic B',colour:'#B79B58'}]
async function test(browser,label,duration){
  const hc=await browser.newContext({viewport:{width:1440,height:900},serviceWorkers:'block'})
  const pc=await browser.newContext({viewport:{width:1440,height:900},serviceWorkers:'block'})
  const host=await hc.newPage(),display=await pc.newPage()
  const errors=[];for(const p of [host,display])p.on('pageerror',error=>errors.push(error.message))
  let state={id:'timer-test',kind:'quest',name:'Synthetic timer',class_label:label,phase:'board',version:1,
    match:0,active:0,scores:[0,0],teams,tiles:20,used:[],selected:null,paused:false,deadline:null,
    matches:[],available_fixtures:[],pairings:[teams],projector_access_id:1,answer_generation:0}
  let firstPendingGet=true, ackCount=0, firstVisible=null, hiddenAck=false
  function projection(isDisplay){
    const data=structuredClone(state);data.role=isDisplay?'display':'host';data.server_time=Date.now()/1000
    if(isDisplay){delete data.projector_access_id;delete data.pairings;delete data.available_fixtures
      if(data.question&&data.phase!=='reveal')delete data.question.correct}
    return data
  }
  async function routes(route){
    const req=route.request(),u=new URL(req.url()),p=u.pathname,isDisplay=p.includes('/play/')
    if(u.origin!==base)return route.abort()
    if(!p.startsWith('/api/')){
      const f=path.resolve(dist,'.'+p);assert.ok(f===dist||f.startsWith(dist+path.sep))
      return route.fulfill({path:fs.existsSync(f)&&fs.statSync(f).isFile()?f:path.join(dist,'index.html')})
    }
    const reply=(data,status=200)=>route.fulfill({json:data,status}).catch(()=>{})
    if(p.endsWith('/auth/me/'))return reply({id:1,display_name:'Synthetic host',role:'Camp Official',can_access_campsite:true,permissions:{competitions:true,competition_host:true}})
    if(p.endsWith('/auth/csrf/'))return reply({csrfToken:'synthetic'})
    if(p.endsWith('/competitions/roster/'))return reply({houses:teams,classes:[],judges:[],campers:[]})
    if(p.endsWith('/competitions/events/'))return reply({events:[state]})
    if(p.endsWith('/competitions/events/timer-test/')||p.endsWith('/competitions/play/timer-test/')){
      if(req.method()==='POST'){
        const body=req.postDataJSON()
        if(isDisplay){
          assert.equal(req.headers().authorization,'Bearer synthetic-display')
          assert.equal(body.action,'projector_ready')
          assert.equal(body.clock_id,state.pending_clock.id)
          firstVisible=await display.evaluate(()=>({hidden:document.hidden,prompt:document.querySelector('.cc-question h1')?.textContent,clock:document.querySelector('.cc-clock span')?.textContent,opacity:getComputedStyle(document.querySelector('.cc-question')).opacity}))
          hiddenAck=firstVisible.hidden
          assert.equal(firstVisible.prompt,'Synthetic timer question')
          assert.equal(firstVisible.clock,String(duration).padStart(2,'0'))
          assert.equal(firstVisible.opacity,'1','The question must be fully readable before acknowledgement')
          await sleep(140)
          state.deadline=Date.now()/1000+state.pending_clock.seconds
          delete state.pending_clock;ackCount++;state.version++
          return reply(projection(true))
        }
        assert.equal(body.version,state.version)
        if(body.action==='select'){
          assert.equal(body.await_projector,true)
          state.phase='question';state.selected=body.tile;state.used=[body.tile]
          state.question={prompt:'Synthetic timer question',options:['Wrong','Right','Third','Fourth'],correct:1}
          state.pending_clock={id:'synthetic-clock',seconds:duration}
        }else if(body.action==='submit'){assert.ok(state.deadline);state.phase='answer';state.pending_answer=body.option;state.pending_remaining=duration-3;state.deadline=null}
        else if(body.action==='resolve'){assert.equal(state.pending_answer,1);state.phase='reveal';delete state.pending_answer;delete state.pending_remaining;state.attempts=[{seat:0,option:1,correct:true}];state.scores=[10,0]}
        else throw Error('Unexpected action '+body.action)
        state.version++;return reply(projection(false))
      }
      const shot=projection(isDisplay)
      if(isDisplay&&shot.pending_clock&&firstPendingGet){firstPendingGet=false;await sleep(2000)}
      const revision='v'+shot.version+'-'+shot.role
      return reply(u.searchParams.get('sync')===revision?{unchanged:true,sync_revision:revision,version:shot.version,server_time:shot.server_time}:{...shot,sync_revision:revision})
    }
    return reply({})
  }
  await hc.route('**/*',routes);await pc.route('**/*',routes)
  await display.addInitScript(()=>{
    window.syntheticHidden=true
    Object.defineProperty(document,'hidden',{configurable:true,get:()=>window.syntheticHidden})
    window.tickCount=0
    const start=AudioBufferSourceNode.prototype.start
    AudioBufferSourceNode.prototype.start=function(...args){window.tickCount++;return start.apply(this,args)}
  })
  try{
    await display.goto(base+'/dic/competition/projector/timer-test#synthetic-display')
    await host.goto(base+'/dic/operations/competitions/quest/timer-test')
    await host.locator('.cc-stage[data-phase="board"]').waitFor()
    await display.locator('.cc-stage[data-phase="board"]').waitFor()
    await display.getByRole('button',{name:'Enable timer sound'}).click()
    await display.getByRole('button',{name:'Mute timer sound'}).waitFor()
    await host.getByRole('button',{name:'01',exact:true}).click()
    await host.getByText('Waiting for projector',{exact:true}).waitFor()
    assert.equal(await host.getByRole('button',{name:'Start timer manually'}).isVisible(),true)
    await sleep(1000)
    assert.equal(ackCount,0);assert.equal(state.deadline,null)
    await display.locator('.cc-question h1').waitFor()
    assert.equal(await display.locator('.cc-clock span').textContent(),String(duration).padStart(2,'0'))
    await sleep(600)
    assert.equal(ackCount,0);assert.equal(state.deadline,null)
    assert.equal(await display.evaluate(()=>window.tickCount),0)
    await display.evaluate(()=>{window.syntheticHidden=false;document.dispatchEvent(new Event('visibilitychange'))})
    await host.getByText('Waiting for projector',{exact:true}).waitFor({state:'hidden'})
    assert.equal(hiddenAck,false);assert.equal(ackCount,1)
    assert.ok(state.deadline-Date.now()/1000>duration-2)
    await display.waitForFunction(()=>window.tickCount>0)
    await host.getByRole('button',{name:/B Right/}).click()
    await display.locator('.cc-stage[data-phase="answer"]').waitFor()
    assert.equal(await display.locator('.cc-confirmed-correct').count(),0)
    await host.getByRole('button',{name:'Confirm & Reveal Answer'}).click()
    const correct=display.locator('.cc-confirmed-correct')
    await correct.waitFor()
    assert.match(await correct.evaluate(el=>getComputedStyle(el).animationName),/cc-quest-confirmed/)
    await display.emulateMedia({reducedMotion:'reduce'})
    assert.equal(await correct.evaluate(el=>getComputedStyle(el).animationName),'none')
    assert.deepEqual(errors,[])
    console.log(JSON.stringify({label,duration,firstVisible,hiddenAck,ackCount,ticks:await display.evaluate(()=>window.tickCount),confirmedPulse:true,reducedMotion:true}))
  } finally{await hc.close();await pc.close()}
}
async function main(){
  const bundled=process.env.CHROMIUM_BUNDLE?(await import(process.env.CHROMIUM_BUNDLE)).default:null
  const browser=await chromium.launch({headless:true,...(bundled?{executablePath:await bundled.executablePath(),args:bundled.args.filter(x=>x!=='--single-process')}:
    process.env.PLAYWRIGHT_EXECUTABLE_PATH?{executablePath:process.env.PLAYWRIGHT_EXECUTABLE_PATH}:{})})
  try{await test(browser,'Tahdheeb Upper',60);await test(browser,'Ta’lim',30)}finally{await browser.close()}
}
main().catch(error=>{console.error(error);process.exit(1)})
