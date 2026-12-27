// Synthetic, isolated browser rehearsal. No production network or data.
const assert = require('node:assert/strict')
const { chromium } = require(process.env.PLAYWRIGHT_MODULE_PATH || 'playwright')
const base = 'http://127.0.0.1:5189'
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
async function run() {
  const browser = await chromium.launch({ headless:true, ...(process.env.PLAYWRIGHT_EXECUTABLE_PATH ? {executablePath:process.env.PLAYWRIGHT_EXECUTABLE_PATH}: {}) })
  try {
    for (const width of [390,1440]) {
      const ctx = await browser.newContext({viewport:{width,height:800},serviceWorkers:'block',hasTouch:width<700,isMobile:width<700})
      const page = await ctx.newPage(); page.setDefaultTimeout(15000)
      const reads = [], errors = []; let releaseThird, denyFourth=false
      const thirdGate = new Promise(resolve => {releaseThird=resolve})
      page.on('pageerror',e=>errors.push(e.message))
      const response = (route,data,status=200) => route.fulfill({status,json:data}).catch(()=>{})
      await page.route('**/*',async route=>{
        const req=route.request(),url=new URL(req.url())
        if(url.origin!==base && url.origin!=='https://example.test') return route.abort()
        if(!url.pathname.startsWith('/api/')) return route.continue()
        if(url.pathname.endsWith('/auth/me/')) return response(route,{id:1,display_name:'Synthetic official',role:'Camp Official',can_access_campsite:true,permissions:{check_in:true,ids:true,movement_view:true}})
        if(url.pathname.endsWith('/auth/csrf/')) return response(route,{csrfToken:'synthetic'})
        if(url.pathname.endsWith('/check-in/')) {
          assert.equal(req.method(),'GET')
          const n=Number(url.searchParams.get('page')||1); reads.push(n)
          if(n===3) await thirdGate
          if(n===4 && denyFourth) return response(route,{detail:'Permission revoked'},403)
          await sleep(n===1?100:850)
          return response(route,{edition:{id:41,name:'Synthetic camp'},editions:[],page:n,page_size:25,count:100,totals:{registered:100,checked_in:10,not_yet_arrived:90,needs_attention:0},results:Array.from({length:25},(_,i)=>({participant_id:`p${n}-${i}`,name:`Page ${n} Camper ${i}`,eligibility:{eligible:true,label:'Verified'},check_in:null}))})
        }
        return response(route,{})
      })
      const row=n=>page.getByText(`Page ${n} Camper 0`,{exact:true})
      const next=page.getByRole('button',{name:'Next',exact:true}), prev=page.getByRole('button',{name:'Previous',exact:true})
      const loading=page.getByText('Loading check-in list…',{exact:true})
      const navigateMs = (direction,n) => page.evaluate(({direction,n}) => new Promise((resolve,reject)=>{
        const button=[...document.querySelectorAll('.checkin-pagination button')].find(el=>el.textContent===direction)
        const start=performance.now()
        const observer=new MutationObserver(()=>{if([...document.querySelectorAll('.checkin-person strong')].some(el=>el.textContent===`Page ${n} Camper 0`)){observer.disconnect();clearTimeout(timer);resolve(performance.now()-start)}})
        const timer=setTimeout(()=>{observer.disconnect();reject(new Error('Page did not change'))},5000)
        observer.observe(document.querySelector('.executive-checkin-page'),{subtree:true,childList:true,characterData:true});button.click()
      }),{direction,n})
      const warm=page.waitForResponse(r=>r.url().includes('/check-in/?page=2')&&r.status()===200)
      await page.goto(`${base}/dic/operations/check-in`,{waitUntil:'domcontentloaded'});await row(1).waitFor()
      await (await warm).finished();await sleep(200)
      assert.deepEqual(reads,[1,2]);const forward=await navigateMs('Next',2)
      assert.equal(await loading.count(),0);assert.equal(reads.filter(x=>x===2).length,1);assert.ok(forward<500,`warm next ${forward}ms`)
      // Third-page prefetch is deliberately held. The previous page must stay
      // visible with its real page number and non-operable attendance actions.
      await next.click(); await page.getByText('Opening page 3…',{exact:false}).waitFor()
      assert.equal(await row(2).count(),1);assert.equal(await row(3).count(),0);assert.equal(await loading.count(),0)
      assert.ok(await page.locator('.checkin-person').first().getByRole('button',{name:'Check In',exact:true}).isDisabled())
      assert.ok(await next.isDisabled()); releaseThird(); await row(3).waitFor()
      assert.equal(await loading.count(),0);assert.equal(reads.filter(x=>x===3).length,1)
      const backward=await navigateMs('Previous',2)
      assert.equal(reads.filter(x=>x===2).length,1);assert.ok(backward<500,`warm previous ${backward}ms`);assert.equal(await loading.count(),0)
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1))
      console.log(`${width}px warm Next ${Math.round(forward)}ms, warm Previous ${Math.round(backward)}ms; in-flight Next leaves correct page visible; one GET per page`)
      // Refresh invalidates all snapshots. A background 403 must clear rows,
      // not leave a cached private list accessible.
      denyFourth=true; await page.goto(`${base}/dic/operations/check-in?page=3`,{waitUntil:'domcontentloaded'});await page.getByRole('alert').getByText('Permission revoked').waitFor();assert.equal(await page.locator('.checkin-person').count(),0)
      assert.deepEqual(errors,[]);await page.unrouteAll({behavior:'ignoreErrors'});await ctx.close()
    }
  } finally { await browser.close() }
}
run().catch(e=>{console.error(e);process.exitCode=1})
