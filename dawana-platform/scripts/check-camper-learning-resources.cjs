// Synthetic production-bundle browser regression. No hosted services or accounts.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { chromium } = require(process.env.PLAYWRIGHT_MODULE_PATH || 'playwright')
const base = 'http://127.0.0.1:5195'
const campers = ['Synthetic First Camper','Synthetic Second Camper'].map((name,i)=>({
  id:'synthetic-'+i, registration_item_id:i+1, name, registration_basis:'paid',
  eligibility:{eligible:true,code:'verified_paid'}, house_assignment:{name:'Synthetic House'}
}))
const profile = {authenticated:true,expires_at:new Date(Date.now()+3600000).toISOString(),orders:[
  {reference:'synthetic-booking',edition:'DIC 2026',payment_status:'paid',participants:campers}
]}
const publicSlide = {id:'public-slide',title:'Opening Session Slides',speaker:'Example speaker',session:'Opening Session',
  category:'Theme lectures',date:'2026-12-25',format:'PDF',has_pdf:true,has_cover:false,public:true}
const privateSlide = {...publicSlide,id:'camper-slide',title:'Camper-only synthetic slide',public:false,format:'PPTX'}
const slides = {results:[publicSlide,privateSlide],categories:[{id:1,name:'Theme lectures'}],
  editions:[{id:1,name:'DIC 2026'}],page:1,next:false}
const recording = item=>({id:Number(item),kind:'audio',title:'Synthetic recording '+item,lecturer:'Example lecturer',
  session:'Camp lecture',description:'',url:'/api/v1/dic/participant/recordings/audio/'+item+'/?item_id='+item})
const sleep = ms=>new Promise(resolve=>setTimeout(resolve,ms))
// A valid, empty single-page PDF avoids PDF-viewer fallback to an HTML error.
function fixturePdf() {
  let text='%PDF-1.4\n',offsets=[0]
  const objects=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 600] /Contents 4 0 R >>','<< /Length 0 >>\nstream\nendstream']
  objects.forEach((object,i)=>{offsets.push(Buffer.byteLength(text));text+=(i+1)+' 0 obj\n'+object+'\nendobj\n'})
  const xref=Buffer.byteLength(text)
  text+='xref\n0 '+offsets.length+'\n0000000000 65535 f \n'+offsets.slice(1).map(value=>String(value).padStart(10,'0')+' 00000 n \n').join('')
  return text+'trailer\n<< /Size '+offsets.length+' /Root 1 0 R >>\nstartxref\n'+xref+'\n%%EOF\n'
}
async function scenario(browser,width,theme) {
  const context=await browser.newContext({viewport:{width,height:844},hasTouch:width<700,isMobile:width<700,
    reducedMotion:'reduce',acceptDownloads:true})
  const page=await context.newPage(),errors=[],requests=[]
  let denySlides=false,emptySlides=false,denyRecordings=false,signedIn=true,slowFirst=false
  page.on('pageerror',e=>{errors.push(e.message);console.error('Page error',e.stack)})
  await context.addInitScript(theme=>{
    if(window.top!==window)return
    localStorage.setItem('dic-camper-appearance',theme)
    // Playwright's generic serviceWorkers:'block' init accesses the API in
    // sandboxed PDF frames and throws SecurityError. Limit our test-only
    // registration stub to the top-level document instead.
    if(navigator.serviceWorker)navigator.serviceWorker.register=async()=>({})
  },theme)
  await page.route('**/*',async route=>{
    const req=route.request(),u=new URL(req.url())
    if(u.origin!==base)return route.abort()
    if(!u.pathname.startsWith('/api/')&&!u.pathname.startsWith('/presentation-files/'))return route.continue()
    const fulfill=(json,status=200)=>route.fulfill({json,status}).catch(()=>{})
    if(u.pathname.endsWith('/enrollments/'))return signedIn?fulfill(profile):fulfill({detail:'Your participant session has expired. Please verify again.'},403)
    if(u.pathname.endsWith('/auth/capabilities/'))return fulfill({accounts:{enabled:true},session:{remember_seconds:1800}})
    if(u.pathname.endsWith('/auth/csrf/'))return fulfill({csrfToken:'synthetic-csrf'})
    if(u.pathname.endsWith('/auth/logout/')){signedIn=false;return fulfill({authenticated:false})}
    if(u.pathname.endsWith('/participant/presentations/')) {
      requests.push({type:'slides',url:u.pathname})
      if(denySlides||!signedIn)return fulfill({detail:'Presentation permission required.'},403)
      return fulfill({...slides,results:emptySlides?[]:slides.results})
    }
    if(u.pathname.includes('/files/')||u.pathname.startsWith('/presentation-files/')){
      requests.push({type:'file',url:u.pathname})
      return route.fulfill({status:200,contentType:'application/pdf',body:fixturePdf(),
        headers:{'Content-Disposition':(u.pathname.includes('/original')?'attachment':'inline')+'; filename="sample.pdf"'}}).catch(()=>{})
    }
    if(u.pathname.endsWith('/participant/resources/')){
      const item=u.searchParams.get('item_id');requests.push({type:'recordings',item})
      if(item==='1'&&slowFirst)await sleep(650)
      if(denyRecordings||!signedIn)return fulfill({detail:'Recording permission required.'},403)
      return fulfill({recordings:[recording(item)],certificate:{available:false,state:'not_released'}})
    }
    if(u.pathname.includes('/participant/recordings/')){
      requests.push({type:'audio',item:u.searchParams.get('item_id')})
      return route.fulfill({status:200,contentType:'audio/mpeg',body:Buffer.alloc(0)}).catch(()=>{})
    }
    return fulfill(u.pathname.includes('/scores/')?{ready:true,total:0,history:[],standings_ready:true,standings:[],house_leaderboard:[],earn_points:{activities:[],ready:true}}:
      {items:[],entries:[],results:[],activities:[],announcements:[],channels:[],registrations:[],enabled:false})
  })
  try {
    await page.goto(base+'/dic/participant')
    await page.getByRole('heading',{name:/Synthetic First Camper/}).waitFor()
    assert.equal(requests.length,0,'resource metadata must not preload on home')
    const home=page.getByRole('button',{name:/Learning Resources/})
    await home.click()
    const hub=page.getByRole('region',{name:'Learning Resources'})
    await hub.getByRole('heading',{name:'Opening Session Slides'}).waitFor()
    assert.equal(await hub.getByRole('button',{name:'Slides',exact:true}).getAttribute('aria-pressed'),'true')
    assert.equal(await hub.getByRole('button',{name:'Recordings',exact:true}).getAttribute('aria-pressed'),'false')
    assert.equal(await hub.getByRole('link',{name:'Download PDF'}).getAttribute('href'),'/presentation-files/public-slide/original')
    assert.equal(await hub.getByRole('link',{name:'Download PPTX'}).getAttribute('href'),'/api/v1/dic/participant/presentations/camper-slide/files/original/')
    assert.equal(requests.filter(x=>x.type==='file'||x.type==='audio'||x.type==='recordings').length,0)
    const metrics=await hub.evaluate(el=>({overflow:document.documentElement.scrollWidth>innerWidth+2,
      tabs:[...el.querySelectorAll('.cp-learning-tabs button')].map(b=>b.getBoundingClientRect().height)}))
    assert.equal(metrics.overflow,false);assert.ok(metrics.tabs.every(h=>h>=44))
    if(process.env.LEARNING_SCREENSHOT_DIR){fs.mkdirSync(process.env.LEARNING_SCREENSHOT_DIR,{recursive:true});await hub.screenshot({path:path.join(process.env.LEARNING_SCREENSHOT_DIR,'slides-'+width+'-'+theme+'.png')})}
    await hub.getByRole('article').filter({hasText:'Opening Session Slides'}).getByRole('button',{name:'View PDF'}).click()
    await hub.locator('iframe[title="Presentation PDF"]').waitFor()
    assert.ok(requests.some(x=>x.type==='file'&&x.url==='/presentation-files/public-slide/pdf'))
    await hub.getByRole('button',{name:'Close preview'}).click()
    // Private slide preview goes through the authorised participant endpoint.
    await hub.getByRole('article').filter({hasText:'Camper-only synthetic slide'}).getByRole('button',{name:'View PDF'}).click()
    await hub.locator('iframe[title="Presentation PDF"]').waitFor()
    assert.ok(requests.some(x=>x.type==='file'&&x.url==='/api/v1/dic/participant/presentations/camper-slide/files/pdf/'))
    await hub.getByRole('button',{name:'Close preview'}).click()
    const download=page.waitForEvent('download')
    await hub.getByRole('link',{name:'Download PPTX'}).click()
    await download
    await hub.getByRole('button',{name:'Recordings',exact:true}).click()
    await hub.getByRole('heading',{name:'Synthetic recording 1'}).waitFor()
    assert.equal(await hub.locator('iframe').count(),0)
    assert.equal(await hub.locator('audio').getAttribute('preload'),'none')
    assert.match(await hub.getByRole('link',{name:'Download audio'}).getAttribute('href'),/item_id=1&download=1$/)
    assert.equal(requests.filter(x=>x.type==='audio').length,0)
    if(process.env.LEARNING_SCREENSHOT_DIR)await hub.screenshot({path:path.join(process.env.LEARNING_SCREENSHOT_DIR,'recordings-'+width+'-'+theme+'.png')})
    const selector=page.getByRole('button',{name:/My camper/})
    await selector.click();await page.getByRole('option',{name:'Synthetic Second Camper',exact:true}).click()
    await hub.getByRole('heading',{name:'Synthetic recording 2'}).waitFor()
    assert.equal(await hub.getByRole('heading',{name:'Synthetic recording 1'}).count(),0)
    // Delayed old response may not reappear after a camper switch.
    slowFirst=true
    await selector.click();await page.getByRole('option',{name:'Synthetic First Camper',exact:true}).click()
    await selector.click();await page.getByRole('option',{name:'Synthetic Second Camper',exact:true}).click()
    await hub.getByRole('heading',{name:'Synthetic recording 2'}).waitFor();await sleep(700)
    assert.equal(await hub.getByRole('heading',{name:'Synthetic recording 1'}).count(),0)
    // Direct legacy bookmarks remain navigable; permission denial clears results.
    denySlides=true;await page.goto(base+'/dic/participant?view=presentations')
    await hub.getByRole('alert').getByText('Presentation permission required.').waitFor()
    assert.equal(await hub.getByText('Camper-only synthetic slide').count(),0)
    denySlides=false;emptySlides=true;await hub.getByRole('button',{name:'Try again'}).click()
    await hub.getByRole('heading',{name:'No presentations yet'}).waitFor()
    emptySlides=false;await page.goto(base+'/dic/participant?view=recordings')
    await hub.getByRole('heading',{name:/Synthetic recording/}).waitFor()
    assert.equal(await hub.getByRole('button',{name:'Recordings',exact:true}).getAttribute('aria-pressed'),'true')
    denyRecordings=true;await page.reload()
    await hub.getByRole('alert').getByText('Recording permission required.').waitFor()
    assert.equal(await hub.locator('audio').count(),0)
    denyRecordings=false;await hub.getByRole('button',{name:'Try again'}).click()
    await hub.getByRole('heading',{name:/Synthetic recording/}).waitFor()
    await page.getByRole('button',{name:'Open camper menu'}).click()
    const menu=page.getByLabel('Camper tools')
    assert.equal(await menu.getByRole('button',{name:'Learning Resources'}).count(),1)
    assert.equal(await menu.getByRole('button',{name:'Lecture recordings'}).count(),0)
    assert.equal(await menu.getByRole('button',{name:'Camp Presentations'}).count(),0)
    await menu.getByRole('button',{name:'Learning Resources'}).click()
    await hub.getByRole('heading',{name:'Opening Session Slides'}).waitFor()
    await page.getByRole('button',{name:'Explore',exact:true}).click()
    await page.getByRole('button',{name:/Learning Resources/}).click()
    await hub.getByRole('heading',{name:'Opening Session Slides'}).waitFor()
    await page.getByRole('button',{name:'Open camper menu'}).click()
    await menu.getByRole('button',{name:'Sign out'}).click()
    await page.getByLabel('Email or username',{exact:true}).waitFor()
    assert.equal(await page.getByText('Camper-only synthetic slide').count(),0)
    assert.equal(await page.locator('audio,iframe[title="Presentation PDF"]').count(),0)
    assert.deepEqual(errors,[])
    console.log(width+'px '+theme+': Home/menu/Explore, legacy links, public & authorised PDF/download, audio no preload, camper switch, denial/retry and logout passed')
  }finally{await context.close()}
}
;(async()=>{const browser=await chromium.launch({headless:true,...(process.env.PLAYWRIGHT_EXECUTABLE_PATH?{executablePath:process.env.PLAYWRIGHT_EXECUTABLE_PATH}:{})});try{for(const width of [320,390,1440])for(const theme of ['light','dark'])await scenario(browser,width,theme)}finally{await browser.close()}})().catch(e=>{console.error(e);process.exitCode=1})
