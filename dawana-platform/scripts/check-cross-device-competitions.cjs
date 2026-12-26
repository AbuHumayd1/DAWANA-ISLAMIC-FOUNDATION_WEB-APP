// Isolated production bundle browser regression: each role has an independent browser
// context and synthetic API credentials/state. All non-local network is blocked.
// Synthetic passages are placeholders, not Qur'anic text.
const assert=require('node:assert/strict')
const fs=require('node:fs')
const path=require('node:path')
const {chromium}=require(process.env.PLAYWRIGHT_MODULE_PATH||'playwright')
const origin='http://127.0.0.1:5197'
const dist=path.resolve(process.env.GAME_SYNC_DIST||'dist')
const jitter=process.env.GAME_SYNC_JITTER==='1'
const delay=ms=>new Promise(r=>setTimeout(r,ms))
const percentile=(rows,p)=>[...rows].sort((a,b)=>a-b)[Math.ceil(rows.length*p)-1]
const intervals=[70,155,280,95,390,180,115,220]
const contestant={id:'synthetic-camper',name:'Synthetic Camper',category:'One Juz',parts:[1]}
const question={prompt:'Synthetic game question',options:['Option one','Option two','Option three','Option four'],correct:1}
const clone=structuredClone
async function scenario(browser,kind,format) {
  const id='synthetic-game'
  const roles=kind==='live'?['host','display','player']:['host','display','participant','judge']
  const contexts={},pages={},errors=[],gets=[],posts=[],metrics=[],inFlight={},maxParallel={}
  let csrf=0,requests=0,deny=new Set(),offline=new Set(),revision=0
  const state=kind==='live'?{kind,id,name:'Synthetic Kahoot',version:1,phase:'lobby',format,mode:'intermission',paused:false,
    players:1,nicknames:['Synthetic Player'],answered:0,index:-1,count:2,deadline:null,pin:'123456',generation:0,projector_access_id:1}:
    {kind,id,name:'Synthetic Hifz',version:1,phase:'reciting',guided:true,question_scoring:true,paused:false,current:contestant,current_id:contestant.id,
      entries:[contestant],categories:['One Juz','Two Juz','Three Juz'],criteria:{Tajweed:30,Fluency:10,Voice:10},judges:3,
      judge_ids:[20,21,22],judge_slots:{},results:[],marks:{},scored:{},count:4,used:[],can_select:true,
      selected_slot:null,slot:-1,closed:false,registration:false,projector_access_id:1,deadline:null,can_judge:false,question_submissions:0}
  let answer
  function projection(role) {
    const base={...clone(state),role,server_time:Date.now()/1000}
    if(kind==='live') {
      if(role!=='host'&&base.phase!=='reveal'&&base.question)delete base.question.correct
      if(role==='player'){
        delete base.pin;delete base.projector_access_id;delete base.nicknames
        base.me={label:'Synthetic Player',...(format==='classic'?{score:state.phase==='reveal'?500:0}:{})}
        base.submitted=answer!=null
        if(base.submitted)base.selected_answer=answer
        if(format==='classic'&&state.phase==='reveal')base.feedback={correct:true,points:500,rank:1,streak:1}
      }
    } else if(role==='participant') {
      return {id,kind,role,version:state.version,phase:state.phase,current:contestant,paused:state.paused,count:state.count,
        slot:state.slot,used:state.used,closed:state.closed,selected_slot:state.selected_slot,can_select:state.can_select,server_time:base.server_time}
    } else if(role==='display') {
      delete base.entries;delete base.marks;delete base.judge_ids;delete base.judge_slots;delete base.scored;delete base.criteria
      delete base.question_scoring;delete base.count;delete base.used;delete base.selected_slot;delete base.slot
      if(base.passage&&!base.closed)base.question_number=state.slot+1
      if(base.closed){delete base.passage;delete base.tracking}
    } else if(role==='judge'){
      base.can_judge=true;base.judge_name='Synthetic Judge';base.private_scoring=true
      base.my_question={scores:{Memorisation:10,Tajweed:5,Fluency:2},actions:[],submitted:false}
      delete base.marks;delete base.results
    }
    return base
  }
  async function route(role,route) {
    const request=route.request(),url=new URL(request.url()),method=request.method()
    if(url.origin!==origin)return route.abort()
    if(!url.pathname.startsWith('/api/')){
      const target=path.resolve(dist,'.'+url.pathname)
      assert.ok(target===dist||target.startsWith(dist+path.sep))
      return route.fulfill({path:fs.existsSync(target)&&fs.statSync(target).isFile()?target:path.join(dist,'index.html')})
    }
    const p=url.pathname,json=(data,status=200)=>route.fulfill({json:data,status}).catch(()=>{})
    if(p.endsWith('/auth/me/'))return json({id:1,display_name:'Synthetic Host',role:'Camp Official',can_access_campsite:true,permissions:{competitions:true,competition_host:true}})
    if(p.endsWith('/auth/csrf/')){csrf++;await delay(140);return json({csrfToken:'synthetic-csrf'})}
    if(p.endsWith('/competitions/roster/')){if(posts.length)await delay(650);return json({houses:[],classes:[],judges:[],campers:[]})}
    if(p.endsWith('/competitions/events/')){if(posts.length)await delay(650);return json({events:[{id,kind,name:state.name,phase:state.phase}]})}
    if(!p.endsWith('/'+id+'/'))return json({})
    if(deny.has(role))return json({detail:'Expired'},404)
    if(offline.has(role)&&method==='GET')return json({detail:'Unavailable'},503)
    if(method==='POST'){
      assert.notEqual(role,'display')
      const body=request.postDataJSON()
      if(role==='host')assert.equal(request.headers()['x-csrftoken'],'synthetic-csrf')
      posts.push({role,action:body.action})
      await delay(180)
      if(kind==='live'){
        if(body.action==='start'){state.phase='question';state.index++;state.question=clone(question);answer=undefined;state.answered=0;state.deadline=Date.now()/1000+60}
        else if(body.action==='pause'){state.paused=true;state.remaining=60}
        else if(body.action==='resume'){state.paused=false;state.deadline=Date.now()/1000+60}
        else if(body.action==='answer'){assert.equal(role,'player');answer=body.option;state.answered=1}
        else if(body.action==='resolve'){state.phase='reveal';state.deadline=null;state.distribution=[0,1,0,0]}
        else if(body.action==='leaderboard'){state.phase='leaderboard';delete state.question;state.leaderboard=[{label:'Synthetic Player',score:500,rank:1}]}
        else throw Error('Unexpected Live action '+body.action)
      }else{
        if(body.action==='select'){assert.equal(role,'participant');state.selected_slot=body.slot}
        else if(body.action==='open_selected'){state.slot=state.selected_slot;state.selected_slot=null;state.used=[state.slot];state.can_select=false
          state.passage={start:'Synthetic start',end:'Synthetic end',lines:[['Test word A','Test word B','Test word C']]}
          state.tracking={position:0,paused:false,revision:0}}
        else if(body.action==='track_position'){state.tracking={...state.tracking,position:body.position,revision:++revision}}
        else if(body.action==='finish_passage'){state.closed=true}
        else throw Error('Unexpected Hifz action '+body.action)
      }
      state.version++;metrics.at(-1).ack=Date.now();return json(projection(role))
    }
    const data=projection(role),rev='v'+data.version+':'+role
    const compact=url.searchParams.get('sync')===rev
    const reply=compact?{unchanged:true,sync_revision:rev,version:data.version,server_time:data.server_time}:{...data,sync_revision:rev}
    if(role==='participant')assert.equal(Object.hasOwn(reply,'passage'),false)
    if(role==='display'&&kind==='quran'){assert.equal(Object.hasOwn(reply,'marks'),false);assert.equal(Object.hasOwn(reply,'my_question'),false)}
    if(kind==='live'&&role!=='host'&&state.phase!=='reveal')assert.equal(reply.question?.correct,undefined)
    inFlight[role]=(inFlight[role]||0)+1;maxParallel[role]=Math.max(maxParallel[role]||0,inFlight[role])
    gets.push({role,at:Date.now(),bytes:Buffer.byteLength(JSON.stringify(reply)),compact})
    await delay(jitter?intervals[requests++%intervals.length]:150)
    inFlight[role]--
    return json(reply)
  }
  async function metric(label,actor,button,screen,expected,screenKey) {
    const m={label};metrics.push(m)
    const before=await pages[screen].evaluate(()=>window.syncFixture.changes.length)
    await button.click()
    await expected()
    m.click=await pages[actor].evaluate(()=>window.syncFixture.clicks.at(-1))
    const changes=await pages[screen].evaluate(i=>window.syncFixture.changes.slice(i),before)
    m.reached=changes.find(item=>item.key.includes(screenKey))?.at
    assert.ok(m.ack&&m.reached>=m.ack,'visible update follows committed response: '+label+' '+JSON.stringify({m,changes}))
    m.latency=m.reached-m.click;m.afterAck=m.reached-m.ack
  }
  async function phase(role,value){
    await pages[role].locator('.cc-stage[data-phase="'+value+'"]').waitFor({timeout:10000})
  }
  try {
    for(const role of roles){
      contexts[role]=await browser.newContext({viewport:{width:role==='participant'||role==='player'?390:1440,height:900},serviceWorkers:'block'})
      await contexts[role].route('**/*',r=>route(role,r))
      pages[role]=await contexts[role].newPage();pages[role].on('pageerror',e=>errors.push(role+': '+e.message))
    }
    await Promise.all(roles.map(role=>pages[role].goto(origin+(role==='host'?'/dic/operations/competitions/'+kind+'/'+id:
      role==='judge'?'/dic/competition/judges/'+id+'#token=synthetic-invite':
        '/dic/competition/'+(role==='display'?'projector':role==='participant'?'participant':'play')+'/'+id+'#synthetic-'+role))))
    if(kind==='live'){await Promise.all(roles.map(role=>phase(role,'lobby')))}
    else {await pages.host.getByText('Waiting for contestant.',{exact:false}).waitFor();await pages.participant.getByRole('button',{name:'Question 1, available'}).waitFor();await phase('display','reciting');await pages.judge.getByText('Synthetic Judge',{exact:false}).first().waitFor()}
    for(const page of Object.values(pages))await page.evaluate(()=>{
      let prior='';window.syncFixture={changes:[],clicks:[]}
      const capture=()=>{const stage=document.querySelector('.cc-stage[data-phase]'),passage=document.querySelector('.qr-passage'),current=document.querySelector('.qr-current'),hostOpen=[...document.querySelectorAll('button')].find(b=>b.textContent.startsWith('Open question'))
        const key=[stage?.dataset.phase||'',!!stage?.querySelector('.cc-pause-overlay'),!!passage,current?.textContent?.trim()||'',hostOpen?.textContent||'',!!document.querySelector('.cc-selected')].join('|')
        if(key!==prior){prior=key;window.syncFixture.changes.push({key,at:Date.now()})}}
      new MutationObserver(capture).observe(document.body,{childList:true,subtree:true,attributes:true,attributeFilter:['data-phase','class','disabled']})
      document.addEventListener('click',()=>window.syncFixture.clicks.push(Date.now()),true);capture()
    })
    const probeStart=Date.now();await delay(4000)
    const steady=Object.fromEntries(roles.map(role=>{const sample=gets.filter(r=>r.at>=probeStart&&r.at<probeStart+4000&&r.role===role)
      return [role,{requests:sample.length,jsonBytes:sample.reduce((a,b)=>a+b.bytes,0)}]}))
    if(kind==='live'){
      await metric('start', 'host', pages.host.getByRole('button',{name:'Start game'}),'display',()=>phase('display','question'),'question|false')
      await phase('player','question')
      if(format==='classic'){
        await metric('pause','host',pages.host.getByRole('button',{name:'Pause timer'}),'display',()=>pages.display.locator('.cc-pause-overlay').waitFor(),'question|true')
        await metric('resume','host',pages.host.getByRole('button',{name:'Resume timer'}),'display',()=>pages.display.locator('.cc-pause-overlay').waitFor({state:'hidden'}),'question|false')
        await pages.player.locator('.cc-pause-overlay').waitFor({state:'hidden'})
      }
      const answerMetric={label:'player answer'};metrics.push(answerMetric)
      await pages.player.getByRole('button',{name:/B Option two/}).click()
      await pages.player.locator('.cc-selected').waitFor()
      assert.equal(await pages.player.locator('.cc-correct').count(),0)
      assert.equal(await pages.player.getByText('Correct ·',{exact:false}).count(),0)
      await pages.player.getByText('✓ Answer saved',{exact:true}).waitFor()
      assert.equal(await pages.display.locator('.cc-correct').count(),0)
      if(format==='classic'){
        await metric('reveal','host',pages.host.getByRole('button',{name:'Reveal results'}),'display',()=>phase('display','reveal'),'reveal|false')
        await metric('leaderboard','host',pages.host.getByRole('button',{name:'Show leaderboard'}),'display',()=>phase('display','leaderboard'),'leaderboard|false')
        await metric('next','host',pages.host.getByRole('button',{name:'Next question'}),'display',()=>phase('display','question'),'question|false')
      }
    }else{
      await metric('participant selects','participant',pages.participant.getByRole('button',{name:'Question 1, available'}),'host',()=>pages.host.getByRole('button',{name:'Open question 1'}).waitFor(),'Open question 1')
      await metric('open','host',pages.host.getByRole('button',{name:'Open question 1'}),'display',()=>pages.display.locator('.qr-passage').waitFor(),'reciting|false|true')
      await pages.judge.locator('.qr-passage').waitFor()
      assert.equal(await pages.participant.locator('.qr-passage').count(),0)
      await metric('next manual word','host',pages.host.getByRole('button',{name:'Next word'}),'display',()=>pages.display.locator('.qr-current').filter({hasText:'Test word B'}).waitFor(),'Test word B')
      await pages.judge.locator('.qr-current').filter({hasText:'Test word B'}).waitFor()
      await metric('finish','host',pages.host.getByRole('button',{name:'Finish passage',exact:true}),'display',()=>pages.display.locator('.qr-passage').waitFor({state:'hidden'}),'reciting|false|false')
    }
    // Recover from a transient failure using ordinary polling; no writes/duplicate mutations.
    offline.add('display')
    await pages.display.getByRole('alert').waitFor()
    offline.delete('display');await pages.display.locator('.cc-connection:not(.cc-offline)').waitFor({timeout:10000})
    deny.add('display');await pages.display.getByRole('alert').waitFor()
    assert.equal(await pages.display.locator('.cc-stage').count(),0)
    for(const role of roles)assert.equal(maxParallel[role],1,role+' has one GET in flight')
    assert.deepEqual(errors,[])
    const actions=metrics.filter(m=>m.latency!=null)
    console.log(JSON.stringify({kind,format,jitter,steady,actions,p50:percentile(actions.map(m=>m.latency),.5),p95:percentile(actions.map(m=>m.latency),.95),ackP95:percentile(actions.map(m=>m.afterAck),.95),csrf,maxParallel,posts}))
  }finally{await Promise.all(Object.values(contexts).map(c=>c.close()))}
}
;(async()=>{
  const bundled=process.env.CHROMIUM_BUNDLE?(await import(process.env.CHROMIUM_BUNDLE)).default:null
  const browser=await chromium.launch({headless:true,...(bundled?{executablePath:await bundled.executablePath(),args:bundled.args.filter(x=>x!=='--single-process')}:
    process.env.PLAYWRIGHT_EXECUTABLE_PATH?{executablePath:process.env.PLAYWRIGHT_EXECUTABLE_PATH}:{})})
  try {await scenario(browser,'live','classic');await scenario(browser,'live','sprint');await scenario(browser,'quran')}finally{await browser.close()}
})().catch(error=>{console.error(error);process.exitCode=1})
