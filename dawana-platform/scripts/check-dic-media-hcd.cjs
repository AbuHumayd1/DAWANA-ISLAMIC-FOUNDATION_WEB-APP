// Synthetic browser fixture; no hosted media requests or mutations.
const assert=require('node:assert/strict')
const fs=require('node:fs')
const path=require('node:path')
const {chromium}=require(process.env.PLAYWRIGHT_MODULE_PATH||'playwright')
const base='http://127.0.0.1:5186'
const slide={id:'fixture-slides',title:'Opening Session Slides',speaker:'Example speaker',session:'Opening Session',category:'Theme lectures',date:'2026-12-25',format:'PPTX',has_cover:false,has_pdf:false,public:true}
const video={source_kind:'videos',programme:'dic',title:'DIC lecture video',url:'/fixture-video.mp4'}
const audio={source_kind:'recordings',programme:'dic',title:'DIC lecture audio',url:'/fixture-audio.mp3'}
const other={source_kind:'videos',programme:'ramadan',title:'Ramadan lecture video',url:'/fixture-other.mp4'}
const presentationData={results:[slide],categories:[],editions:[],page:1,next:false}
async function run(){
 const browser=await chromium.launch({headless:true,...(process.env.PLAYWRIGHT_EXECUTABLE_PATH?{executablePath:process.env.PLAYWRIGHT_EXECUTABLE_PATH}:{})})
 try{
  for(const width of [320,390,1440])for(const theme of ['light','dark']){
   const context=await browser.newContext({viewport:{width,height:900},isMobile:width<700,hasTouch:width<700,reducedMotion:'reduce'})
   const page=await context.newPage(),errors=[],requests=[]
   page.on('pageerror',e=>errors.push(e.message))
   await page.route('**/*',route=>{
    const u=new URL(route.request().url())
    if(u.origin!==base)return route.abort()
    if(!u.pathname.startsWith('/api/'))return route.continue()
    if(u.pathname.includes('/files/')){requests.push(u.pathname);return route.abort()}
    if(u.pathname.endsWith('/presentations/public/'))return route.fulfill({json:presentationData})
    if(u.pathname.endsWith('/public-placements/'))return route.fulfill({json:{items:[video,audio,other],has_more:false}})
    return route.fulfill({json:{items:[],collections:[],results:[],has_more:false,enabled:false}})
   })
   await page.goto(base+'/media?collection=dic')
   const nav=page.getByRole('navigation',{name:'Media library collections'})
   const library=page.getByRole('region',{name:'Camp Presentations'})
   await library.getByRole('heading',{name:slide.title}).waitFor()
   await page.getByRole('heading',{name:video.title,exact:true}).waitFor()
   await page.getByRole('heading',{name:audio.title,exact:true}).waitFor()
   assert.equal(await page.getByRole('heading',{name:other.title,exact:true}).count(),0)
   await page.evaluate(theme=>document.documentElement.dataset.theme=theme,theme)
   const metrics=await nav.evaluate(el=>({height:el.getBoundingClientRect().height,overflow:document.documentElement.scrollWidth>innerWidth+1,minTap:Math.min(...Array.from(el.querySelectorAll('button'),b=>b.getBoundingClientRect().height))}))
   assert.equal(metrics.overflow,false)
   assert.ok(metrics.minTap>=44&&metrics.height<= (width<700?250:100),JSON.stringify(metrics))
   assert.equal(await nav.getByRole('button',{name:'Darul Islam Camp'}).getAttribute('aria-current'),'page')
   const filters=page.getByRole('group',{name:'Filter collection format'})
   await filters.getByRole('button',{name:'Presentations',exact:true}).click()
   await page.waitForURL('**/media?collection=dic&format=presentations')
   await page.getByRole('heading',{name:video.title,exact:true}).waitFor({state:'hidden'})
   await page.getByRole('heading',{name:audio.title,exact:true}).waitFor({state:'hidden'})
   assert.equal(await page.getByRole('heading',{name:video.title,exact:true}).count(),0)
   assert.equal(await page.getByRole('heading',{name:audio.title,exact:true}).count(),0)
   assert.equal(await library.count(),1)
   if(process.env.MEDIA_HCD_SCREENSHOT_DIR&&theme==='light'&&[390,1440].includes(width)){
    fs.mkdirSync(process.env.MEDIA_HCD_SCREENSHOT_DIR,{recursive:true})
    await page.locator('.media-clean-section').screenshot({path:path.join(process.env.MEDIA_HCD_SCREENSHOT_DIR,'dic-media-'+width+'.png')})
   }
   await filters.getByRole('button',{name:'Videos',exact:true}).click()
   await page.getByRole('heading',{name:video.title,exact:true}).waitFor()
   assert.equal(await library.count(),0)
   assert.equal(await page.getByRole('heading',{name:audio.title,exact:true}).count(),0)
   await filters.getByRole('button',{name:'Audio',exact:true}).click()
   await page.getByRole('heading',{name:audio.title,exact:true}).waitFor()
   assert.equal(await page.getByRole('heading',{name:video.title,exact:true}).count(),0)
   await nav.getByRole('button',{name:'Articles & PDFs'}).click()
   await library.getByRole('heading',{name:slide.title}).waitFor()
   assert.equal(await library.count(),1)
   assert.equal(await page.getByRole('heading',{name:video.title,exact:true}).count(),0)
   assert.equal(new URL(page.url()).searchParams.has('format'),false)
   await nav.getByRole('button',{name:'All Videos'}).click()
   await page.getByRole('heading',{name:other.title,exact:true}).waitFor()
   assert.equal(await library.count(),0)
   assert.deepEqual(requests,[])
   assert.deepEqual(errors,[])
   await context.close()
   console.log(width+'px '+theme+': compact collection navigation, DIC tabs, Articles & PDFs and all videos passed')
  }
 }finally{await browser.close()}
}
run().catch(e=>{console.error(e);process.exitCode=1})
