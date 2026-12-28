// Isolated local browser acceptance. Start Vite with VITE_API_BASE_URL=/api/v1
// on port 5192, provide a permitted mono PCM WAV in MIC_TEST_AUDIO, and run
// this script using a Chromium browser with test-only loopback ICE enabled.
// The mock signalling endpoint never contacts production; actual WebRTC DTLS,
// RTP and decoded audio run between two independent browser contexts.
const assert=require('node:assert/strict')
const {chromium}=require(process.env.PLAYWRIGHT_MODULE_PATH || 'playwright')
const path=require('node:path')
if(!process.env.MIC_TEST_AUDIO)throw new Error('MIC_TEST_AUDIO must point to a locally authorized mono PCM recitation WAV.')
const origin=process.env.MIC_TEST_ORIGIN || 'http://127.0.0.1:5192'
async function main(){
 const browser=await chromium.launch({headless:true,...(process.env.PLAYWRIGHT_EXECUTABLE_PATH?{executablePath:process.env.PLAYWRIGHT_EXECUTABLE_PATH}:{}),args:['--use-fake-device-for-media-stream','--use-file-for-fake-audio-capture='+path.resolve(process.env.MIC_TEST_AUDIO)+'%noloop','--use-fake-ui-for-media-stream','--disable-features=WebRtcHideLocalIpsWithMdns','--no-sandbox','--allow-loopback-in-peer-connection','--disable-background-timer-throttling','--disable-renderer-backgrounding']})
 const hc=await browser.newContext({permissions:['microphone'],viewport:{width:1440,height:900},serviceWorkers:'block'})
 const pc=await browser.newContext({permissions:['microphone'],viewport:{width:390,height:844},serviceWorkers:'block'})
 const errors=[], requests=[]
 let session=null, offer=null, answer=null, closed=false, seq=0
 async function intercept(route){
  const req=route.request(),url=new URL(req.url()),p=url.pathname
  if(url.origin!==origin)return route.abort()
  if(!p.startsWith('/api/'))return route.continue()
  const json=(data,status=200)=>route.fulfill({status,json:data})
  if(p.endsWith('/auth/csrf/'))return json({csrfToken:'synthetic'})
  if(p.endsWith('/play/synthetic/'))return json({kind:'quran',role:'participant',version:closed?2:1,phase:'reciting',current:{name:'Synthetic contestant',category:'One Juz'},count:4,used:[0],slot:0,closed,can_select:false})
  if(p.includes('/voice-mic/')){
   const host=p.includes('/operations/')
   const body=req.method()==='POST'?req.postDataJSON():null
   requests.push({host,body:body?{...body,sdp:body.sdp?'[bounded SDP]':undefined}:null})
   if(body?.action==='open'&&host){session='session'+(++seq);offer=null;answer=null}
   else if(body?.action==='offer'&&!host&&body.session_id===session){assert.ok(body.sdp.includes('a=sendonly'));assert.ok(!body.sdp.includes('m=video'));offer={type:'offer',sdp:body.sdp}}
   else if(body?.action==='answer'&&host&&body.session_id===session){assert.ok(body.sdp.includes('a=recvonly'));answer={type:'answer',sdp:body.sdp}}
   else if(body?.action==='stop'&&body.session_id===session){session=null;offer=null;answer=null}
   else if(body)return json({detail:'Old microphone session'},404)
   return json(session?{session_id:session,status:answer?'connected':offer?'connecting':'waiting',...(host?{offer}:{answer})}:{session_id:null,status:'idle'})
  }
  return json({})
 }
 for(const ctx of [hc,pc]){
  await ctx.route('**/*',intercept)
  await ctx.addInitScript(()=>{
    window.gumCalls=0;window.openTracks=[]
    const get=navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
    navigator.mediaDevices.getUserMedia=async(...a)=>{window.gumCalls++;const stream=await get(...a);window.openTracks.push(...stream.getTracks());return stream}
    // Real browser SDP, DTLS, and RTP on local loopback. Do not contact STUN or
    // use external services during this isolated test.
    const PC=window.RTCPeerConnection
    window.peers=[];window.RTCPeerConnection=function(config){const peer=new PC({...config,iceServers:[]});window.peers.push(peer);return peer}
  })
 }
 const host=await hc.newPage(),player=await pc.newPage()
 for(const p of [host,player])p.on('pageerror',e=>errors.push(e.message))
 host.setDefaultTimeout(25000);player.setDefaultTimeout(25000)
 try{
  await host.goto(origin+'/scripts/fixtures/participant-mic-receiver.html')
  await player.goto(origin+'/dic/competition/participant/synthetic#synthetic-token')
  await player.getByRole('button',{name:'Start microphone'}).waitFor()
  assert.equal(await player.locator('.qr-passage').count(),0)
  await host.getByRole('button',{name:'Choose participant microphone'}).click()
  await host.locator('#status').filter({hasText:'waiting'}).waitFor()
  await player.getByRole('button',{name:'Start microphone'}).click()
  await Promise.all([host.locator('#status').filter({hasText:'connected'}).waitFor(),player.getByText('Connected to host',{exact:true}).waitFor()])
  const proof=await host.evaluate(async()=>{const end=Date.now()+15000;while(Date.now()<end){const stats=await window.peers[0].getStats();const row=[...stats.values()].find(s=>s.type==='inbound-rtp'&&s.kind==='audio'&&s.packetsReceived>20&&s.bytesReceived>100&&s.totalAudioEnergy>0);if(row&&window.mediaPeak>.001)return {packets:row.packetsReceived,bytes:row.bytesReceived,energy:row.totalAudioEnergy,peak:window.mediaPeak};await new Promise(r=>setTimeout(r,200))}throw new Error('No audible remote samples reached host')})
  console.log('verified nonzero decoded microphone frames',proof)
  assert.equal(await host.evaluate(()=>window.gumCalls),0)
  assert.equal(await player.evaluate(()=>window.gumCalls),1)
  console.log('real one-way DTLS/RTP microphone arrived:',await host.evaluate(async()=>({peak:window.mediaPeak,stats:[...(await window.peers[0].getStats()).values()].filter(s=>s.type==='inbound-rtp'&&s.kind==='audio').map(s=>({packets:s.packetsReceived,bytes:s.bytesReceived,energy:s.totalAudioEnergy,level:s.audioLevel}))})),'participant received no passage')
  closed=true
  await player.getByRole('button',{name:'Stop microphone'}).waitFor({state:'hidden'})
  await player.waitForFunction(()=>window.openTracks.every(t=>t.readyState==='ended'))
  await host.locator('#status').filter({hasText:'error'}).waitFor()
  assert.deepEqual(errors,[])
  assert.ok(requests.some(r=>r.body?.action==='stop'))
  console.log('closed passage stopped participant tracks and host stream; no host microphone permission; no browser errors')
 }finally{await browser.close()}
}
main().catch(e=>{console.error(e);process.exitCode=1})
