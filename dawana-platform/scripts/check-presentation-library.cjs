// Synthetic browser fixture. Run against the local Vite server only.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { chromium } = require(process.env.PLAYWRIGHT_MODULE_PATH || 'playwright')
const base = 'http://127.0.0.1:5186'
const opening = { id:'example-opening', title:'Opening Session Slides', speaker:'Example speaker', session:'Opening Session',
  category:'Theme lectures', date:'2026-12-25', format:'PPTX', has_cover:false, has_pdf:false, public:true }
const pdf = { ...opening, id:'example-pdf', title:'A longer lecture title about learning and personal development', format:'PDF', has_pdf:true }
const data = { results:[opening], categories:[{id:1,name:'Theme lectures'}], editions:[{id:1,name:'DIC 2026'}], page:1, next:false }
async function run() {
  const browser = await chromium.launch({ headless:true, ...(process.env.PLAYWRIGHT_EXECUTABLE_PATH ? { executablePath:process.env.PLAYWRIGHT_EXECUTABLE_PATH } : {}) })
  try {
    for(const width of [320,390,1440]) for(const theme of ['light','dark']) {
      const context = await browser.newContext({viewport:{width,height:900},hasTouch:width<700,isMobile:width<700,reducedMotion:'reduce'})
      await context.addInitScript(theme => { if(window.top!==window)return; localStorage.setItem('theme',theme); localStorage.setItem('dawana-theme',theme) },theme)
      const page = await context.newPage(), errors=[], fileRequests=[]
      page.on('pageerror',e=>errors.push(e.message))
      await page.route('**/*',route=>{
        const u=new URL(route.request().url())
        if(u.origin!==base)return route.abort()
        if(!u.pathname.startsWith('/api/'))return route.continue()
        if(u.pathname.includes('/files/')) {
          fileRequests.push(u.pathname)
          return route.fulfill({ status:200, contentType:'application/pdf', body:'%PDF-1.4\n%%EOF' })
        }
        if(u.pathname.endsWith('/presentations/public/'+opening.id+'/')) return route.fulfill({json:opening})
        if(u.pathname.endsWith('/presentations/public/')) {
          const q=u.searchParams.get('q')||''
          return route.fulfill({json:{...data,results:q==='longer'?[pdf]:q==='missing'?[]:[opening]}})
        }
        return route.fulfill({json:{items:[],collections:[],results:[],has_more:false}})
      })
      await page.goto(base+'/media?collection=publications')
      const library=page.getByRole('region',{name:'Camp Presentations'})
      const article=library.locator('article.pl-document')
      await article.waitFor()
      await page.evaluate(theme=>document.documentElement.dataset.theme=theme,theme)
      const metrics=await article.evaluate(el=>{
        const icon=el.querySelector('.pl-document-icon').getBoundingClientRect()
        const card=el.getBoundingClientRect(), heading=el.querySelector('h4').getBoundingClientRect()
        const list=el.parentElement.getBoundingClientRect()
        return {height:card.height,iconHeight:icon.height,width:card.width,left:card.left,listLeft:list.left,headingTop:heading.top,cardTop:card.top,overflow:document.documentElement.scrollWidth>innerWidth+1}
      })
      assert.ok(metrics.iconHeight<=48 && metrics.headingTop-metrics.cardTop<32,JSON.stringify(metrics))
      assert.ok(metrics.height<=190,JSON.stringify(metrics))
      assert.equal(metrics.left,metrics.listLeft)
      assert.equal(metrics.overflow,false)
      assert.equal(await article.locator('img').count(),0)
      assert.match(await article.getByRole('link',{name:'Download PPTX'}).getAttribute('href'),/example-opening\/files\/original\/$/)
      assert.equal(await article.getByRole('link',{name:'Share page'}).getAttribute('href'),'/dic/presentations?presentation=example-opening')
      assert.deepEqual(fileRequests,[])
      if(process.env.PRESENTATION_SCREENSHOT_DIR&&theme==='light'&&[390,1440].includes(width)) {
        fs.mkdirSync(process.env.PRESENTATION_SCREENSHOT_DIR,{recursive:true})
        await library.screenshot({path:path.join(process.env.PRESENTATION_SCREENSHOT_DIR,'presentation-library-'+width+'.png')})
      }
      const search=library.getByRole('textbox',{name:'Search titles or speakers'})
      await search.fill('longer')
      await article.getByRole('heading',{name:pdf.title}).waitFor()
      await article.getByRole('button',{name:'View PDF'}).click()
      await library.getByRole('button',{name:'Close preview'}).waitFor()
      await library.locator('iframe[title="Presentation PDF"]').waitFor()
      assert.equal(fileRequests.length,1)
      assert.match(fileRequests[0],/example-pdf\/files\/pdf\/$/)
      await library.getByRole('button',{name:'Close preview'}).click()
      await search.fill('missing')
      await library.getByRole('heading',{name:'No matching presentations'}).waitFor()
      await library.getByRole('button',{name:'Clear filters'}).click()
      await article.getByRole('heading',{name:opening.title}).waitFor()
      await article.getByRole('link',{name:'Share page'}).click()
      await page.waitForURL('**/dic/presentations?presentation=example-opening')
      await page.getByRole('heading',{name:opening.title}).waitFor()
      assert.equal(await page.getByRole('link',{name:'Share page'}).count(),0)
      assert.equal(await page.getByRole('button',{name:'Browse all presentations'}).count(),1)
      assert.deepEqual(errors,[])
      console.log(width+'px '+theme+': compact no-cover media row, download, search, on-demand PDF, share route passed')
      await context.close()
    }
  } finally { await browser.close() }
}
run().catch(e=>{ console.error(e);process.exitCode=1 })
