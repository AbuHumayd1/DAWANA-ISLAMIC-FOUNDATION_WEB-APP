"""Actual Chromium cross-origin preflight test, synthetic API only."""
import functools,json,time,threading,statistics,os
from http.server import ThreadingHTTPServer,SimpleHTTPRequestHandler,BaseHTTPRequestHandler
from playwright.sync_api import sync_playwright
from pathlib import Path
source=Path(__file__).resolve().parents[2] / 'dawana-platform'
class Front(SimpleHTTPRequestHandler):
 def log_message(self,*args): pass
class API(BaseHTTPRequestHandler):
 stats={'OPTIONS':0,'GET':0}
 def log_message(self,*args): pass
 def cors(self):
  self.send_header('Access-Control-Allow-Origin',origin)
  self.send_header('Access-Control-Allow-Headers','authorization,x-competition-sync,x-competition-tracking-base,x-competition-heartbeat')
  self.send_header('Access-Control-Allow-Methods','GET,OPTIONS')
  self.send_header('Access-Control-Max-Age','600')
  self.send_header('Cache-Control','no-store')
 def do_OPTIONS(self):
  self.stats['OPTIONS']+=1;time.sleep(.15);self.send_response(204);self.cors();self.end_headers()
 def do_GET(self):
  self.stats['GET']+=1;time.sleep(.15)
  n=self.stats['GET'];body=json.dumps({'kind':'quran','role':'display','phase':'reciting','version':n,'sync_revision':f'r{n}','tracking_base':'base','display_heartbeat':f'h{n}','server_time':time.time(),'tracking':{'position':n}}).encode()
  self.send_response(200);self.cors();self.send_header('Content-Type','application/json');self.end_headers();self.wfile.write(body)
front=ThreadingHTTPServer(('127.0.0.1',0),functools.partial(Front,directory=source));origin=f'http://127.0.0.1:{front.server_port}'
api=ThreadingHTTPServer(('127.0.0.1',0),API);endpoint=f'http://127.0.0.1:{api.server_port}/play/isolated/'
for server in [front,api]: threading.Thread(target=server.serve_forever,daemon=True).start()
with sync_playwright() as pw:
 browser=pw.chromium.launch(executable_path=os.environ.get('HIFZ_CHROMIUM','/usr/bin/chromium'),args=['--no-sandbox','--no-zygote','--disable-dev-shm-usage','--disable-gpu'])
 for stable in (False,True):
  ctx=browser.new_context();page=ctx.new_page();page.goto(origin+'/')
  API.stats={'OPTIONS':0,'GET':0}
  times=page.evaluate("""async ({endpoint,stable})=>{
   const {createStatePoll}=await import('/src/components/competitions/competitionApi.js')
   const poll=createStatePoll(async(path,headers)=>{
     const response=await fetch(path,{headers:{Authorization:'Bearer synthetic-only',...headers},credentials:'omit',cache:headers?'default':'no-store'})
     return response.json()
   },{stableUrl:stable})
   const times=[];for(let i=0;i<20;i++){const start=performance.now();await poll(endpoint);times.push(performance.now()-start)}return times
  }""",{'endpoint':endpoint,'stable':stable})
  print('stable',stable,'OPTIONS',API.stats['OPTIONS'],'GET',API.stats['GET'],'warm median ms',round(statistics.median(times[1:]),1),'warm p95 ms',round(sorted(times[1:])[-1],1),flush=True)
  assert API.stats['GET']==20
  assert API.stats['OPTIONS']==(1 if stable else 20)
  ctx.close()
 browser.close()
