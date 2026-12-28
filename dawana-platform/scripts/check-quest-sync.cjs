// Isolated production-bundle browser test, with controlled HTTP delays and
// synthetic server state. No requests reach DAWANA or production records.
const assert = require('node:assert/strict')
const fs=require('node:fs')
const path=require('node:path')
const { chromium } = require(process.env.PLAYWRIGHT_MODULE_PATH || 'playwright')
const base = process.env.QUEST_TEST_URL || 'http://127.0.0.1:5196'
const baseline = process.env.QUEST_BASELINE === '1'
const getJitter = process.env.QUEST_GET_JITTER === '1'
const getDelays = [60,150,280,115,390,180,95,220]
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms))
const teams=[{id:1,name:'Synthetic A',colour:'#103E30'},{id:2,name:'Synthetic B',colour:'#B79B58'}]
const quantile=(xs,q)=>[...xs].sort((a,b)=>a-b)[Math.ceil(xs.length*q)-1]
async function scenario(browser, separate, width) {
  const hostContext=await browser.newContext({viewport:{width,height:900},serviceWorkers:'block'})
  const displayContext=separate?await browser.newContext({viewport:{width:1440,height:900},serviceWorkers:'block'}):hostContext
  let state={version:1,kind:'quest',id:'synthetic-quest',name:'Synthetic Quest',class_label:'Ta’lim',phase:'question',
    match:0,single_match:true,open_play:true,rehearsal:true,paused:false,teams,scores:[0,0],active:0,tiles:20,used:[0],
    selected:0,question:{prompt:'Synthetic question',options:['Wrong answer','Right answer','Third','Fourth'],correct:1},
    deadline:Date.now()/1000+120,answer_generation:0,matches:[],available_fixtures:[],pairings:[teams],projector_access_id:1}
  const errors=[],metrics=[],posts=[],gets=[],publicPayloads=[],csrfRequests=[]
  let displayRequests=0,hostRequests=0, maxParallel=0,parallel=0,deny=false,requests=0
  async function handler(route) {
    const request=route.request(),url=new URL(request.url()),method=request.method()
    if(url.origin!==base)return route.abort()
    if(!url.pathname.startsWith('/api/')){
      if(!process.env.QUEST_DIST)return route.continue()
      const root=path.resolve(process.env.QUEST_DIST)
      const target=path.resolve(root,'.'+url.pathname)
      assert.ok(target===root||target.startsWith(root+path.sep))
      return route.fulfill({path:fs.existsSync(target)&&fs.statSync(target).isFile()?target:path.join(root,'index.html')})
    }
    const p=url.pathname,json=(data,status=200)=>route.fulfill({json:data,status}).catch(()=>{})
    if(p.endsWith('/auth/me/'))return json({id:1,display_name:'Synthetic host',role:'Camp Official',can_access_campsite:true,permissions:{competitions:true,competition_host:true}})
    if(p.endsWith('/auth/csrf/')){csrfRequests.push(Date.now());await delay(140);return json({csrfToken:'synthetic-csrf'})}
    if(p.endsWith('/competitions/roster/')){if(posts.length)await delay(650);return json({houses:teams,classes:[],judges:[],campers:[]})}
    if(p.endsWith('/competitions/events/')){if(posts.length)await delay(650);return json({events:[{id:state.id,kind:'quest',name:state.name,phase:state.phase,paused:state.paused}]})}
    if(p.endsWith('/competitions/events/synthetic-quest/')||p.endsWith('/competitions/play/synthetic-quest/')){
      const isDisplay=p.includes('/play/')
      if(isDisplay&&deny)return json({detail:'Expired'},404)
      function projection(){
        const data=structuredClone(state)
        data.role=isDisplay?'display':'host';data.server_time=Date.now()/1000
        if(isDisplay&&data.question&&data.phase!=='reveal')delete data.question.correct
        if(isDisplay){delete data.pairings;delete data.available_fixtures;delete data.projector_access_id}
        return data
      }
      if(method==='POST'){
        assert.ok(!isDisplay,'projector must never write')
        assert.equal(request.headers()['x-csrftoken'],'synthetic-csrf')
        const body=request.postDataJSON();assert.equal(body.version,state.version)
        posts.push(body.action);await delay(180)
        if(body.action==='pause'){state.paused=true;state.remaining=80}
        else if(body.action==='resume'){state.paused=false;state.deadline=Date.now()/1000+80}
        else if(body.action==='submit'){
          state.phase=state.phase==='steal'?'steal_answer':'answer'
          state.pending_answer=body.option;state.pending_remaining=60;state.submitted=true;state.deadline=null
        }else if(body.action==='reopen_answer'){
          state.phase=state.phase==='steal_answer'?'steal':'question'
          state.answer_generation++;delete state.pending_answer;delete state.pending_remaining;state.deadline=Date.now()/1000+60
          state.submitted=false
        }else if(body.action==='resolve'){
          const chosen=state.pending_answer;delete state.pending_answer;delete state.pending_remaining;state.submitted=false
          if(chosen!==1&&state.phase==='answer'){
            state.phase='steal';state.active=1;state.attempts=[{seat:0,option:chosen,correct:false}];state.deadline=Date.now()/1000+60
          }else{state.phase='reveal';state.scores[1]+=10;state.attempts=[...(state.attempts||[]),{seat:1,option:chosen,correct:true}];state.deadline=null}
        }else if(body.action==='next'){
          state.phase='board';state.selected=null;delete state.question;delete state.attempts;state.active=1
        }else throw Error('Unexpected action '+body.action)
        state.version++;const data=projection();metrics.at(-1).ack=Date.now();return json(data)
      }
      // Snapshot before artificial network delay, so overlapping host writes
      // can leave an old response arriving after a notification.
      const data=projection()
      const revision='v'+data.version+'-'+data.role
      const compact=url.searchParams.get('sync')===revision
      const reply=compact?{unchanged:true,sync_revision:revision,version:data.version,server_time:data.server_time}:{...data,sync_revision:revision}
      if(isDisplay){displayRequests++;parallel++;maxParallel=Math.max(maxParallel,parallel);gets.push({version:data.version,compact,bytes:Buffer.byteLength(JSON.stringify(reply)),at:Date.now()});publicPayloads.push(compact?{unchanged:true}:data)}
      else hostRequests++
      await delay(getJitter?getDelays[requests++ % getDelays.length]:150)
      if(isDisplay)parallel--
      return json(reply)
    }
    return json({})
  }
  await hostContext.route('**/*',handler)
  if(separate)await displayContext.route('**/*',handler)
  const host=await hostContext.newPage(),display=await displayContext.newPage()
  for(const page of [host,display])page.on('pageerror',e=>errors.push(e.message))
  const stage=(page)=>page.locator('.cc-stage')
  const waitPhase=(page,value)=>page.locator('.cc-stage[data-phase="'+value+'"]').waitFor({timeout:10000})
  try{
    await display.goto(base+'/dic/competition/projector/synthetic-quest#synthetic-display')
    await host.goto(base+'/dic/operations/competitions/quest/synthetic-quest')
    await waitPhase(host,'question');await waitPhase(display,'question')
    assert.equal(await display.getByText('Correct answer:',{exact:false}).count(),0)
    let steady
    if(process.env.QUEST_IDLE_PROBE==='1'){
      // Fixed-duration idle question observation; all subsequent test actions
      // have identical state transitions, but different elapsed wall times.
      const start=Date.now();await delay(4000)
      const sample=gets.filter(row=>row.at>=start&&row.at<start+4000)
      steady={seconds:4,projectorGets:sample.length,jsonBytes:sample.reduce((sum,row)=>sum+row.bytes,0),
        pollsPerSecond:sample.length/4,jsonBytesPerSecond:sample.reduce((sum,row)=>sum+row.bytes,0)/4}
    }
    // Timestamp the actual DOM state change rather than Playwright's
    // locator-poll sampling interval. Both browser contexts share this test host clock.
    for(const page of [host,display])await page.evaluate(()=>{
      window.questTest={changes:[],clicks:[]};let previous=''
      const capture=()=>{
        const s=document.querySelector('.cc-stage[data-phase]')
        if(!s)return
        const key=s.dataset.phase+':'+Boolean(s.querySelector('.cc-pause-overlay'))
        if(key!==previous){previous=key;window.questTest.changes.push({key,at:Date.now()})}
      }
      new MutationObserver(capture).observe(document.body,{childList:true,subtree:true,attributes:true,attributeFilter:['data-phase','class']})
      document.addEventListener('click',()=>window.questTest.clicks.push(Date.now()),true)
      capture()
    })
    const wait=async (label,button,hostState,displayState)=>{
      const metric={label};metrics.push(metric)
      const before=await display.evaluate(()=>window.questTest.changes.length)
      const hostBefore=await host.evaluate(()=>window.questTest.changes.length)
      await button.click()
      await Promise.all([hostState(),displayState()])
      metric.click=await host.evaluate(()=>window.questTest.clicks.at(-1))
      metric.projector=await display.evaluate(i=>window.questTest.changes[i]?.at,before)
      metric.host=await host.evaluate(i=>window.questTest.changes[i]?.at,hostBefore)
      assert.ok(metric.ack&&metric.projector>=metric.ack,'action must commit before display update')
      return metric
    }
    await wait('pause',host.getByRole('button',{name:'Pause match',exact:true}),
      ()=>host.getByRole('button',{name:'Resume match',exact:true}).waitFor(),()=>display.locator('.cc-pause-overlay').waitFor())
    await wait('resume',host.getByRole('button',{name:'Resume match',exact:true}),
      ()=>host.getByRole('button',{name:'Pause match',exact:true}).waitFor(),()=>display.locator('.cc-pause-overlay').waitFor({state:'hidden'}))
    await wait('select',host.getByRole('button',{name:/A Wrong answer/}),
      ()=>waitPhase(host,'answer'),()=>waitPhase(display,'answer'))
    assert.equal(await display.locator('.cc-selected').count(),1)
    assert.equal(await display.locator('.cc-correct').count(),0)
    assert.equal(await display.locator('.cc-incorrect').count(),0)
    assert.deepEqual(state.scores,[0,0])
    await wait('reopen',host.getByRole('button',{name:'Allow Answer Change'}),
      ()=>waitPhase(host,'question'),()=>waitPhase(display,'question'))
    await wait('select again',host.getByRole('button',{name:/A Wrong answer/}),
      ()=>waitPhase(host,'answer'),()=>waitPhase(display,'answer'))
    await wait('confirm wrong',host.getByRole('button',{name:'Confirm & Reveal Answer'}),
      ()=>waitPhase(host,'steal'),()=>waitPhase(display,'steal'))
    assert.equal(await display.locator('.cc-incorrect').count(),1)
    assert.equal(await display.locator('.cc-correct').count(),0)
    await wait('steal selection',host.getByRole('button',{name:/B Right answer/}),
      ()=>waitPhase(host,'steal_answer'),()=>waitPhase(display,'steal_answer'))
    assert.equal(await display.locator('.cc-correct').count(),0)
    await wait('confirm correct',host.getByRole('button',{name:'Confirm & Reveal Answer'}),
      ()=>waitPhase(host,'reveal'),()=>waitPhase(display,'reveal'))
    assert.equal(await display.locator('.cc-correct').count(),1)
    assert.deepEqual(state.scores,[0,10])
    await wait('next',host.getByRole('button',{name:'Next question'}),
      ()=>waitPhase(host,'board'),()=>waitPhase(display,'board'))
    assert.deepEqual(posts,['pause','resume','submit','reopen_answer','submit','resolve','submit','resolve','next'])
    assert.ok(publicPayloads.every(p=>p.phase==='reveal'||!p.question||!Object.hasOwn(p.question,'correct')))
    assert.equal(maxParallel,1,'only one projector GET may be in flight')
    if(!baseline)assert.equal(csrfRequests.length,1,'avoid repeated CSRF round trips')
    if(!baseline){
      deny=true
      await display.getByRole('alert').waitFor()
      assert.equal(await stage(display).count(),0,'revoked display cannot retain state')
    }
    assert.deepEqual(errors,[])
    const elapsed=metrics.map(m=>Math.round(m.projector-m.click))
    const afterAck=metrics.map(m=>Math.round(m.projector-m.ack))
    console.log(JSON.stringify({baseline,getJitter,steady,separate,width,steps:metrics.map((m,i)=>({action:m.label,clickToProjector:elapsed[i],ackToProjector:afterAck[i]})),p95:quantile(elapsed,.95),ackP95:quantile(afterAck,.95),median:quantile(elapsed,.5),hostP95:quantile(metrics.map(m=>m.host-m.click),.95),csrfRequests:csrfRequests.length,displayRequests,hostRequests,compact:gets.filter(x=>x.compact).length,maxParallel}))
  }finally{await hostContext.close();if(separate)await displayContext.close()}
}
async function main(){
  const bundled=process.env.CHROMIUM_BUNDLE? (await import(process.env.CHROMIUM_BUNDLE)).default:null
  const browser=await chromium.launch({headless:true,...(bundled?{executablePath:await bundled.executablePath(),args:bundled.args.filter(x=>x!=='--single-process')}:
    process.env.PLAYWRIGHT_EXECUTABLE_PATH?{executablePath:process.env.PLAYWRIGHT_EXECUTABLE_PATH}:{} )})
  try{if(process.env.QUEST_ONLY_SEPARATE!=='1')await scenario(browser,false,1440);await scenario(browser,true,390)}finally{await browser.close()}
}
main().catch(e=>{console.error(e);process.exit(1)})
