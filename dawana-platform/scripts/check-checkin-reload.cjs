// Isolated production-build rehearsal. All API responses and participants are synthetic.
const assert = require('node:assert/strict')
const { chromium } = require(process.env.PLAYWRIGHT_MODULE_PATH || 'playwright')
const base = 'http://127.0.0.1:5189'
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const delay = 850
async function run() {
  const browser = await chromium.launch({headless:true, ...(process.env.PLAYWRIGHT_EXECUTABLE_PATH ? {executablePath:process.env.PLAYWRIGHT_EXECUTABLE_PATH}: {})})
  try {
    for (const width of [390,1440]) {
      const results = {}
      for (const mode of ['legacy','bootstrap','denied']) {
        const ctx = await browser.newContext({viewport:{width,height:800}, serviceWorkers:'block',hasTouch:width<700,isMobile:width<700})
        const page=await ctx.newPage(), calls=[]
        page.setDefaultTimeout(15000)
        const profile={id:mode==='denied'?2:1,display_name:'Synthetic official',role:'Camp Official',can_access_campsite:mode!=='denied',permissions:{check_in:true,ids:true}}
        const data={edition:{id:41,name:'Synthetic camp'},editions:[],page:2,page_size:25,count:26,totals:{registered:26,checked_in:1,not_yet_arrived:25,needs_attention:0},results:[{participant_id:'synthetic-26',name:'Synthetic final camper',eligibility:{eligible:true,label:'Verified'},check_in:null}]}
        await page.route('**/*',async route=>{
          const url=new URL(route.request().url())
          if(url.origin!==base && url.origin!=='https://example.test') return route.abort()
          if(!url.pathname.startsWith('/api/')) return route.continue()
          if(url.pathname.endsWith('/auth/me/')) {
            calls.push('profile'); assert.equal(url.searchParams.get('bootstrap'),'check-in');assert.equal(url.searchParams.get('page'),'2')
            await sleep(delay)
            return route.fulfill({json:mode==='bootstrap'?{...profile,check_in_bootstrap:data}:profile})
          }
          if(url.pathname.endsWith('/check-in/')) {
            calls.push('list');await sleep(delay)
            return route.fulfill({json:data})
          }
          return route.fulfill({json:{}})
        })
        await page.goto(base+'/dic/operations/check-in?page=2',{waitUntil:'domcontentloaded'})
        await page.getByRole('status',{name:'Preparing check-in'}).waitFor()
        assert.equal(await page.locator('.checkin-person').count(),0)
        assert.equal(await page.getByRole('button',{name:'Check In',exact:true}).count(),0)
        assert.equal(await page.getByText('Loading check-in list…',{exact:true}).count(),0)
        if(mode==='denied') {
          await page.getByText('Campsite staff access required',{exact:true}).waitFor()
          assert.equal(await page.locator('.checkin-person').count(),0)
          assert.deepEqual(calls,['profile'])
        } else {
          await page.getByText('Synthetic final camper',{exact:true}).waitFor()
          const ms=await page.evaluate(()=>performance.now())
          results[mode]=Math.round(ms)
          assert.deepEqual(calls,mode==='legacy'?['profile','list']:['profile'])
          assert.equal(await page.getByRole('status',{name:'Preparing check-in'}).count(),0)
          assert.ok(await page.getByRole('button',{name:'Check In',exact:true}).isEnabled())
          assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1))
          // Hard reload again: a fresh authenticated response is required.
          calls.length=0
          await page.reload({waitUntil:'domcontentloaded'})
          await page.getByText('Synthetic final camper',{exact:true}).waitFor()
          assert.deepEqual(calls,mode==='legacy'?['profile','list']:['profile'])
        }
        await page.unrouteAll({behavior:'ignoreErrors'})
        await ctx.close()
      }
      assert.ok(results.legacy-results.bootstrap>500,JSON.stringify(results))
      console.log(width+'px: sequential '+results.legacy+'ms; combined '+results.bootstrap+'ms; single authenticated request; hard reload, fallback and denial passed')
    }
  } finally { await browser.close() }
}
run().catch(e=>{console.error(e);process.exitCode=1})
