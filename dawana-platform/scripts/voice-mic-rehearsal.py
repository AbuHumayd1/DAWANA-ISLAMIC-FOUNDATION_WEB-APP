"""Opt-in local real browser microphone regression. No audio leaves localhost.
Requires Python Playwright + psutil and a Chromium binary. Supply lawfully
obtained PCM WAV and manifest {surah, segments:[{ayah,fromMs,toMs}]}.
Build with DIC_VOICE_REHEARSAL_PREVIEW=1 VITE_API_BASE_URL=/api/v1.
The browser receives the WAV from Chromium's emulated getUserMedia DEVICE,
not a file input or direct call to inference. Physical microphones/hall noise
are separate acceptance. Manifest times label ayah clips, not word timings.
"""
import argparse
import json
import pathlib
import statistics
import time
import wave
import os
import tempfile
from playwright.sync_api import sync_playwright
import psutil

p=argparse.ArgumentParser(description=__doc__)
p.add_argument('--wav',required=True,type=pathlib.Path)
p.add_argument('--manifest',required=True,type=pathlib.Path)
p.add_argument('--model',required=True,type=pathlib.Path)
p.add_argument('--chromium',required=True)
p.add_argument('--base',default='http://127.0.0.1:8098/voice-rehearsal.html')
p.add_argument('--strategy',default='aligner',choices=['baseline','fifth','graph','hybrid','aligner'])
p.add_argument('--tier',default='lite',choices=['lite','full'])
p.add_argument('--output',required=True,type=pathlib.Path)
p.add_argument('--lead-seconds',type=float,default=5,help='Silence before speech so capture setup cannot discard the recitation opening.')
p.add_argument('--cold',action='store_true',help='Start directly and serve the local model bytes through the real download URL. Include ample initial silence.')
p.add_argument('--expect-runtime-threads',type=int,choices=[1,2],help='Assert the actual initialized WASM thread setting.')
p.add_argument('--fail-threaded-init',action='store_true',help='Local-only fault injection: first worker fails initialization, proving clean single-thread fallback.')
args=p.parse_args()
assert args.base.startswith('http://127.0.0.1:'),'Only isolated localhost is allowed.'
meta=json.loads(args.manifest.read_text())
# A real participant waits for Listening before reciting. Fake devices start
# playback when getUserMedia grants access, not when the writer is ready.
# Supply a known quiet lead and estimate its actual captured boundary.
tmp=tempfile.TemporaryDirectory(prefix='voice-rehearsal-')
input_wav=pathlib.Path(tmp.name)/'mic.wav'
with wave.open(str(args.wav),'rb') as f:
    params=f.getparams();raw=f.readframes(f.getnframes())
    assert params.sampwidth==2 and params.nchannels==1,'Supply mono 16-bit PCM WAV'
    duration=params.nframes/params.framerate+args.lead_seconds
with wave.open(str(input_wav),'wb') as f:
    f.setparams(params);f.writeframes(bytes(round(args.lead_seconds*params.framerate)*2)+raw)

errors=[];external=[];downloads=[];rss=[];cpu=[];worker_fault=[]
def resources():
    children=psutil.Process(os.getpid()).children(recursive=True)
    return [c for c in children if 'chrom' in c.name().lower()]
def sample():
    mem=0;ct=0
    for c in resources():
        try:
            mem+=c.memory_info().rss
            t=c.cpu_times();ct+=t.user+t.system
        except (psutil.NoSuchProcess,psutil.AccessDenied):pass
    rss.append(mem);cpu.append((time.monotonic(),ct))
def observer(page):
    page.evaluate("""() => { window.positions=[];let previous=null; const sample=()=>{ const e=document.querySelector('.qr-current'); const index=e?.dataset.wordIndex; if(index!=null&&index!==previous){previous=index;window.positions.push([performance.timeOrigin+performance.now(),Number(index)])} };new MutationObserver(sample).observe(document.body,{subtree:true,attributes:true,childList:true});sample(); }""")
def p95(v):
    return round(sorted(v)[max(0,int(len(v)*.95+.999)-1)],2) if v else None
with sync_playwright() as pw:
    browser=pw.chromium.launch(executable_path=args.chromium,headless=True,args=[
        '--no-sandbox','--disable-dev-shm-usage','--disable-background-timer-throttling','--disable-renderer-backgrounding',
        '--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream',
        '--use-file-for-fake-audio-capture='+str(input_wav)+'%noloop'])
    ctx=browser.new_context(permissions=['microphone'],accept_downloads=True,viewport={'width':1366,'height':900})
    def request(route):
        url=route.request.url
        if url.startswith('http://127.0.0.1:'):
            if args.fail_threaded_init and '/assets/quranInferenceWorker-' in url and url.endswith('.js') and not worker_fault:
                worker_fault.append(True)
                route.fulfill(content_type='text/javascript',headers={'Cache-Control':'no-store','Cross-Origin-Embedder-Policy':'require-corp'},
                    body="self.onmessage=({data})=>self.postMessage({type:'result',id:data.id,ok:false})")
            else:route.continue_()
        elif url.startswith('https://tilawa.dev/v3/models/') and url.endswith('/model.onnx'):
            downloads.append(url.split('/')[-3])
            route.fulfill(path=str(args.model),content_type='application/octet-stream',headers={'Access-Control-Allow-Origin':'*'})
        else:external.append(url);route.abort()
    ctx.route('**/*',request)
    page=ctx.new_page()
    page.on('pageerror',lambda e:errors.append(str(e)))
    page.goto(args.base+'?strategy='+args.strategy,wait_until='domcontentloaded')
    isolated=page.evaluate('self.crossOriginIsolated')
    page.locator('form select').first.select_option(str(meta['surah']))
    page.locator('form input[type=number]').nth(0).fill(str(min(s['ayah'] for s in meta['segments'])))
    page.locator('form input[type=number]').nth(1).fill(str(max(s['ayah'] for s in meta['segments'])))
    page.get_by_role('button',name='Open passage',exact=True).click()
    page.get_by_text('Microphone & advanced settings',exact=True).click()
    page.locator('.qr-voice-settings select').nth(1).select_option(args.tier)
    if not args.cold:
        page.get_by_text('Local model file (optional)',exact=True).click()
        page.locator('input[accept=".onnx"]').set_input_files(str(args.model))
        page.get_by_text('Local model ready.',exact=True).first.wait_for(timeout=120000)
    page.locator('summary').filter(has_text='Private diagnostics').click()
    page.get_by_role('button',name='Record diagnostics',exact=True).click()
    with page.expect_popup() as popup:
        page.get_by_role('button',name='Open local projector').click()
    projector=popup.value
    projector.on('pageerror',lambda e:errors.append(str(e)))
    projector.locator('.qr-current').wait_for(timeout=20000)
    page.bring_to_front()
    observer(page);observer(projector)
    page.locator('summary').filter(has_text='Live microphone & recognition diagnostics').click()
    page.get_by_role('button',name='Start voice tracking',exact=True).click()
    page.get_by_text('Live microphone',exact=True).wait_for(timeout=120000)
    print('Live input active',flush=True)
    runtime_threads=page.get_by_text('Local inference threads',exact=True).locator('..').locator('strong').inner_text() if page.get_by_text('Local inference threads',exact=True).count() else None
    start=time.monotonic()
    stopped_early=None
    # Audio clocks on throttled machines can lag wall time. Don't cut off a
    # genuine trailing phrase merely because wall time reached WAV duration.
    # Preserve the bounded timeout and report whether capture reached target.
    capture_target=int((duration-1)*1000/80)
    captured=0
    while time.monotonic()-start<duration*1.7+15:
        sample()
        page.wait_for_timeout(900)
        if not page.get_by_role('button',name='Pause voice tracking',exact=True).count():
            stopped_early={'elapsed':round(time.monotonic()-start,2),'status':page.locator('.qr-voice-status').inner_text()};break
        meter=page.get_by_text('Received chunks',exact=True).locator('..').locator('strong').inner_text()
        queue=page.get_by_text('Queued chunks',exact=True).locator('..').locator('strong').inner_text()
        captured=int(meter) if meter.isdigit() else 0
        if captured>=capture_target and queue.isdigit() and int(queue)<=1:break
    # Explicitly stop before reading trace; verify manual move on both displays.
    if page.get_by_role('button',name='Pause voice tracking',exact=True).count():page.get_by_role('button',name='Pause voice tracking',exact=True).click()
    host_positions=page.evaluate('window.positions');projector_positions=projector.evaluate('window.positions')
    before=host_positions[-1][1] if host_positions else 0
    manual='Previous word' if before else 'Next word'
    page.get_by_role('button',name=manual,exact=True).click()
    page.wait_for_timeout(350)
    manual_ok=page.locator('.qr-current').get_attribute('data-word-index')==projector.locator('.qr-current').get_attribute('data-word-index') and int(page.locator('.qr-current').get_attribute('data-word-index'))!=before
    page.get_by_role('button',name='Stop recording diagnostics').click()
    with page.expect_download() as d:page.get_by_role('button',name='Download diagnostics').click()
    trace=json.loads(pathlib.Path(d.value.path()).read_text())
    args.output.with_suffix('.trace.json').write_text(json.dumps(trace,indent=2))
    # Reload without supplying a model file; verified persistent cache should
    # avoid another model download. Do not re-run the whole recitation.
    assets_before=page.evaluate("async()=>({names:await caches.keys(),ref:(await (await caches.open('dawana-hifz-reference-v3')).keys()).length})")
    page.reload(wait_until='domcontentloaded')
    page.get_by_text('Microphone & advanced settings',exact=True).click()
    page.locator('.qr-voice-settings select').nth(1).select_option(args.tier)
    page.get_by_role('button',name='Start voice tracking',exact=True).click()
    page.locator('summary').filter(has_text='Live microphone & recognition diagnostics').click()
    page.get_by_text('Live microphone',exact=True).wait_for(timeout=120000)
    if page.get_by_role('button',name='Pause voice tracking',exact=True).count():page.get_by_role('button',name='Pause voice tracking',exact=True).click()
    browser.close()
events=trace['events']
pipe=[e for e in events if e['kind']=='pipeline']
align=[e for e in events if e['kind']=='alignment' and e.get('position') is not None]
acoustic=[e for e in events if e['kind']=='acoustics']
ack=[e for e in events if e['kind']=='projector-ack']
maxv=lambda key:max((e.get(key,0) for e in pipe),default=0)
# Compare ayah clip boundaries using the pinned canonical reference word counts.
ref=json.loads((pathlib.Path(__file__).resolve().parent.parent/'node_modules/@tilawa/core/assets/ref-v3.json').read_text())
first,last=min(s['ayah'] for s in meta['segments']),max(s['ayah'] for s in meta['segments'])
coords=[(a['a'],i+1) for a in ref['ayahs'] if a['s']==meta['surah'] and first<=a['a']<=last for i in range(len(a['w']))]
speech=[e for e in pipe if e.get('micStatus')=='live' and e.get('inputDb',-120)>-65 and e.get('capturedMs',0)>0]
speech_offset=max(0,speech[0]['capturedMs']-80) if speech else None
spans=[dict(s,fromMs=s['fromMs']+(speech_offset or 0),toMs=s['toMs']+(speech_offset or 0)) for s in meta['segments']]
covered=[];success=[];bad=0;total=0
for i,s in enumerate(spans):
    moving=[e for e in align if s['fromMs']<=e.get('eventMs',-1)<s['toMs'] and 0<=e['position']<len(coords)]
    good=[e for e in moving if coords[e['position']][0]==s['ayah']]
    total+=len(moving);bad+=len(moving)-len(good)
    covered.append([len({e['position'] for e in good}),sum(a==s['ayah'] for a,w in coords)])
    if i and s['ayah']<=spans[i-1]['ayah']:
        success.append({'ayah':s['ayah'],'found':bool(good),'latencyMs':round(good[0]['eventMs']-s['fromMs'],1) if good else None})
hp=[j for _,j in host_positions];pp=[j for _,j in projector_positions]
forward_gaps=sum(max(0,b-a-1) for a,b in zip(hp,hp[1:]))
oscillations=sum(a==c and a!=b for a,b,c in zip(hp,hp[1:],hp[2:]))
result={'strategy':args.strategy,'tier':args.tier,'runtimeThreads':int(runtime_threads) if runtime_threads and runtime_threads.isdigit() else None,'crossOriginIsolated':isolated,'workerFailureInjected':bool(worker_fault),'duration':duration,'estimatedCaptureSpeechStartMs':speech_offset,'stoppedEarly':stopped_early,'errors':errors,'unexpectedNetworkRequests':external,
        'modelNetworkDownloads':len(downloads),'assetsBeforeReload':assets_before,'received':maxv('received'),'processed':maxv('processed'),'dropped':maxv('dropped'),'unexpectedDropped':max((e.get('dropped',0) for e in pipe if e.get('reason')!='off'),default=0),'captureTargetChunks':capture_target,'captureTargetReached':captured>=capture_target,'maxQueue':maxv('queued'),
        'hostPositions':hp,'projectorPositions':pp,'samePositions':hp==pp,'manualOverride':manual_ok,'ackCount':len(ack),
        'evidenceToProjectorP95Ms':p95([e['audioToPaint'] for e in ack if 'audioToPaint' in e]),
        'recognitionCallbackP95Ms':p95([e['recognitionMs'] for e in align if 'recognitionMs' in e]),
        'inferenceP95Ms':p95([e['inferenceMs'] for e in acoustic if 'inferenceMs' in e]),
        'alignmentP95Ms':p95([e['alignmentMs'] for e in acoustic if 'alignmentMs' in e]),
        'browserSummedRssPeakMiB':round(max(rss,default=0)/2**20,1),'browserMeanCpuCorePercent':round(100*(cpu[-1][1]-cpu[0][1])/max(.1,cpu[-1][0]-cpu[0][0]),1) if len(cpu)>1 else None,
        'ayahClipCandidateMatches':total-bad if speech_offset is not None else None,'ayahClipCandidateTotal':total if speech_offset is not None else None,'segmentWordCoverage':covered,'repeatOrBackwardAyahReacquisition':success,
        'forwardIndexGapsIncludingJumps':forward_gaps,'abaOscillationsIncludingIntentionalRepeats':oscillations,'trace':trace}
args.output.write_text(json.dumps(result,indent=2));tmp.cleanup()
print(json.dumps({k:v for k,v in result.items() if k not in ['trace','hostPositions','projectorPositions']},indent=2))
if (args.expect_runtime_threads and result['runtimeThreads']!=args.expect_runtime_threads) or (args.fail_threaded_init and not worker_fault):raise SystemExit(1)
if errors or external or result['unexpectedDropped'] or not result['captureTargetReached'] or not manual_ok or len(hp)<2 or len(pp)<2 or (stopped_early and stopped_early['elapsed']<duration-3):raise SystemExit(1)
