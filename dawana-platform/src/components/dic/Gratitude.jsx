import {useEffect,useRef,useState} from 'react'
import {CamperPlaceholder} from './CamperReadContext'
import {participantRequest} from '../../services/participantApi'
import {getOperationsData,postOperationsData} from '../../services/operationsApi'
import {readCsrfToken} from '../../services/apiResponse'
import './Gratitude.css'
const root=(import.meta.env.VITE_API_BASE_URL||'/api/v1').replace(/\/$/,'')+'/dic'
const id=()=>crypto.randomUUID()
const DisclosureChevron=()=> <svg className="gratitude-chevron" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><path d="m6 4 4 4-4 4"/></svg>
const labels={document:'Written document',handwritten:'Handwritten story',audio:'Audio recording'}
const localDateTime=value=>{const date=new Date(value);return new Date(date.getTime()-date.getTimezoneOffset()*60000).toISOString().slice(0,16)}
const reviews=['new','under_review','reviewed','shortlisted','finalist','winner']
const accept={document:'.doc,.docx,.pdf',handwritten:'.jpeg,.jpg,.png,.heic,.heif,.webp',audio:'.mp3,.m4a,.aac,.wav,.ogg,.webm'}
function FilePreview({file,url,download=false}){
 const [visible,setVisible]=useState(false)
 const [zoom,setZoom]=useState(false)
 const [pdf,setPdf]=useState(null),[previewError,setPreviewError]=useState('')
 useEffect(()=>{if(!visible||file.mime!=='application/pdf')return;const controller=new AbortController();let blobUrl;fetch(url,{credentials:'include',cache:'no-store',signal:controller.signal}).then(r=>{if(!r.ok)throw Error('Preview unavailable');return r.blob()}).then(blob=>{if(!controller.signal.aborted){blobUrl=URL.createObjectURL(blob);setPdf(blobUrl)}}).catch(()=>{if(!controller.signal.aborted)setPreviewError('Preview unavailable; download instead.')});return()=>{controller.abort();if(blobUrl)URL.revokeObjectURL(blobUrl);setPdf(null)}},[visible,url,file.mime])
 return <div className="gratitude-file"><span>{file.name} · {Math.ceil(file.size/1024)} KB</span><button type="button" onClick={()=>setVisible(v=>!v)}>{visible?'Close preview':'Preview'}</button>{visible&&(file.mime.startsWith('image/')?<button type="button" className="gratitude-image" onClick={()=>setZoom(!zoom)} aria-label="Zoom page"><img alt="Submitted handwritten page" src={url} style={{maxWidth:zoom?'none':'100%',width:zoom?'160%':undefined}}/></button>:file.mime.startsWith('audio/')?<audio controls preload="none" src={url}/>:file.mime==='application/pdf'?<>{previewError&&<p>{previewError}</p>}{pdf&&<iframe sandbox="" title="Private PDF preview" src={pdf} style={{width:'100%',height:'55vh'}}/>}</>:<p>Open the downloaded document in your device’s trusted document viewer.</p>)}<a href={url+(file.has_original?(url.includes('?')?'&':'?')+'original=1':'')} download={download||file.name}>Download original</a></div>
}
async function upload(path,file,requestId,progress,signal){
 const csrf=await readCsrfToken(await fetch(root+'/participant/auth/csrf/',{credentials:'include',cache:'no-store',signal}))
 const body=new FormData();body.append('action','upload');body.append('request_id',requestId);body.append('file',file)
 return new Promise((resolve,reject)=>{
 const xhr=new XMLHttpRequest();xhr.open('POST',root+'/participant'+path);xhr.withCredentials=true;xhr.setRequestHeader('X-CSRFToken',csrf);xhr.timeout=180000
 const stop=()=>xhr.abort();signal.addEventListener('abort',stop,{once:true})
 xhr.upload.onprogress=e=>{if(e.lengthComputable)progress(Math.round(e.loaded/e.total*100))}
 xhr.onload=()=>{signal.removeEventListener('abort',stop);try{const data=JSON.parse(xhr.responseText);if(xhr.status>=200&&xhr.status<300)resolve(data);else reject(Object.assign(new Error(data.detail||JSON.stringify(data)),{status:xhr.status}))}catch{reject(new Error('Upload could not be confirmed. Retry.'))}}
 xhr.onerror=xhr.ontimeout=()=>reject(new Error('Upload interrupted. Retry this file.'));xhr.onabort=()=>reject(new Error('Upload cancelled.'));xhr.send(body)
 })
}
export function CamperGratitude({item}){
 const [data,setData]=useState(null),[entry,setEntry]=useState(null),[title,setTitle]=useState(''),[kind,setKind]=useState('document'),[files,setFiles]=useState([]),[progress,setProgress]=useState(0),[error,setError]=useState(''),[busy,setBusy]=useState(false)
 const newRef=useRef(id()),controller=useRef(null)
 const qs='?item='+encodeURIComponent(item),path='/gratitude/'
 const refresh=async()=>{const result=await participantRequest(path+qs,undefined,{signal:controller.current.signal});setData(result);setEntry(current=>result.results.find(e=>e.id===current?.id)||result.results[0]||null);return result}
 useEffect(()=>{controller.current=new AbortController();refresh().catch(e=>{if(!controller.current.signal.aborted)setError(e.message)});return()=>controller.current.abort()},[item])
 const fileRef=useRef([]);fileRef.current=files
 useEffect(()=>()=>fileRef.current.forEach(f=>URL.revokeObjectURL(f.url)),[])
 const act=async(fn)=>{if(busy)return;setBusy(true);setError('');try{await fn()}catch(e){setError(e.message);if([401,403].includes(e.status)){setData(null);setEntry(null);fileRef.current.forEach(f=>URL.revokeObjectURL(f.url));setFiles([])}}finally{setBusy(false)}}
 const send=(action,more={})=>participantRequest(path+entry.id+'/'+qs,{action,...more},{signal:controller.current.signal}).then(setEntry)
 function choose(event){const selected=Array.from(event.target.files).map(file=>({file,request:id(),url:URL.createObjectURL(file)}));setFiles(old=>[...old,...selected]);event.target.value=''}
 const submit=()=>act(async()=>{
  let current=entry
  if(!current){current=await participantRequest(path+qs,{request_id:newRef.current,title,format:kind},{signal:controller.current.signal});setEntry(current)}
  for(const f of files){current=await upload(path+current.id+'/'+qs,f.file,f.request,setProgress,controller.current.signal);setEntry(current);URL.revokeObjectURL(f.url);setFiles(old=>old.filter(x=>x!==f))}
  current=await participantRequest(path+current.id+'/'+qs,{action:'submit'},{signal:controller.current.signal});setEntry(current);await refresh()
 })
 const fileUrl=(asset)=>root+'/participant'+path+entry.id+'/files/'+asset.id+'/'+qs
 return <section className="cp-card gratitude gratitude-camper"><header className="gratitude-camper-heading"><span className="cp-kicker">DIC ’26 COMPETITION</span><h1>Night of Gratitude</h1><p>Every blessing has a story.</p></header><p className="gratitude-privacy">Only the designated administrator can review your story. Share only what feels comfortable.</p>{error&&<p role="alert">{error}</p>}{!data?(!error&&<CamperPlaceholder label="Preparing gratitude competition"/>):<><div className="gratitude-deadline"><strong>{data.open ? "Submissions open" : "Submissions closed"}</strong>{data.settings.deadline&&<span>Deadline: {new Date(data.settings.deadline).toLocaleString("en-NG",{dateStyle:"medium",timeStyle:"short",timeZone:"Africa/Lagos"})} WAT</span>}</div>{data.settings.instructions&&<details className="gratitude-instructions"><summary><span>Competition instructions</span><DisclosureChevron/></summary><p>{data.settings.instructions}</p></details>}{data.results.length>1&&<label>Your entries<select value={entry?.id||''} onChange={e=>{files.forEach(f=>URL.revokeObjectURL(f.url));setFiles([]);setEntry(data.results.find(x=>x.id===e.target.value)||null)}}>{data.results.map(x=><option value={x.id} key={x.id}>{x.title}</option>)}</select></label>}{entry&&data.open&&data.results.length<data.settings.max_entries&&<button disabled={busy} onClick={()=>{setEntry(null);setTitle('');newRef.current=id();files.forEach(f=>URL.revokeObjectURL(f.url));setFiles([])}}>New story</button>}{entry&&<div><h2>{entry.title}</h2><p>Reference: {entry.id}</p><p>Status: {entry.status}</p>{entry.files?.map((f,index)=><div key={f.id}><FilePreview file={f} url={fileUrl(f)}/>{entry.status==='draft'&&<div><button disabled={busy} onClick={()=>act(()=>send('remove',{file_id:f.id}))}>Remove</button>{index>0&&<button disabled={busy} onClick={()=>act(()=>{const order=entry.files.map(x=>x.id);[order[index-1],order[index]]=[order[index],order[index-1]];return send('reorder',{order})})}>Move up</button>}</div>}</div>)}{entry.status==='submitted'&&data.open&&data.settings.replace&&<button disabled={busy} onClick={()=>act(()=>send('replace'))}>Replace submission</button>}<button disabled={busy} onClick={()=>act(async()=>{await send('withdraw');setEntry(null);await refresh();newRef.current=id()})}>Withdraw entry</button></div>}{data.open&&(!entry||entry.status==='draft')&&<><label>Story title<input maxLength={160} value={entry?.title||title} disabled={!!entry||busy} onChange={e=>setTitle(e.target.value)}/></label><label>Story format<select disabled={!!entry||busy} value={entry?.format||kind} onChange={e=>{files.forEach(f=>URL.revokeObjectURL(f.url));setFiles([]);setKind(e.target.value)}}>{(data.settings.formats||[]).map(k=><option key={k} value={k}>{labels[k]}</option>)}</select></label><label>Select {entry?.format==='handwritten'||kind==='handwritten'?'photographed pages':'your file'}<input type="file" accept={accept[entry?.format||kind]} multiple={(entry?.format||kind)==='handwritten'} disabled={busy} onChange={choose}/></label>{files.map((f,index)=><div className="gratitude-file" key={f.request}><span>{f.file.name}</span>{f.file.type.startsWith('image/')&&<img alt={'Page '+(index+1)} src={f.url}/>}{f.file.type.startsWith('audio/')&&<audio src={f.url} controls preload="none"/>}<button disabled={busy} onClick={()=>{URL.revokeObjectURL(f.url);setFiles(old=>old.filter(x=>x!==f))}}>Remove</button>{index>0&&<button disabled={busy} onClick={()=>setFiles(old=>{const result=[...old];[result[index-1],result[index]]=[result[index],result[index-1]];return result})}>Move up</button>}</div>)}{busy&&<progress value={progress} max="100"/>}<button className="gratitude-primary" disabled={busy||(!entry&&!title.trim())||(!files.length&&!entry?.files.length)} onClick={submit}>{busy?'Submitting…':'Submit story'}</button></>}</>}</section>
}
const reviewLabel = value => ({new:'New',under_review:'Under review',reviewed:'Reviewed',shortlisted:'Shortlisted',finalist:'Finalist',winner:'Winner'})[value] || value
const initialFilters = {search:'',house:'',class:'',format:'',status:'',date:'',page:1}
const limits = [
 ['max_mb','File limit (MB)'],['max_entry_mb','Story limit (MB)'],['max_edition_mb','Competition storage (MB)'],
 ['max_pages','Handwritten pages'],['max_audio_seconds','Audio duration (seconds)'],['max_entries','Entries per camper'],['retention_days','Retention (days)'],
]
const dateLabel = value => value ? new Intl.DateTimeFormat('en-NG',{dateStyle:'medium',timeStyle:'short',timeZone:'Africa/Lagos'}).format(new Date(value)) : '—'

export function GratitudeSummary({counts}){
 return <section className="gratitude-overview" aria-label="Submission overview">
  <dl className="gratitude-counts">
   {[['total','Total entries'],['unreviewed','To review'],['reviewed','Reviewed'],['shortlisted','Shortlisted'],['finalist','Finalists'],['winner','Winners']].map(([key,label])=><div key={key}><dt>{label}</dt><dd>{counts[key] ?? 0}</dd></div>)}
  </dl>
  <div className="gratitude-breakdown" aria-label="Submission formats"><span><b>{counts.document ?? 0}</b> documents</span><span><b>{counts.handwritten ?? 0}</b> handwritten</span><span><b>{counts.audio ?? 0}</b> audio</span><span><b>{counts.new ?? 0}</b> new</span><span><b>{counts.under_review ?? 0}</b> under review</span></div>
 </section>
}

export function GratitudeEmpty({filtered=false}){
 return <div className="gratitude-empty" role="status"><span className="gratitude-empty-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d="M13 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V10Zm0 0v7h7M8 15h8M8 18h5"/></svg></span><h2>{filtered ? 'No matching stories' : 'No stories yet'}</h2><p>{filtered ? 'Try a different search or clear the filters.' : 'Camper submissions will appear here.'}</p></div>
}

export function GratitudeOwner(){
 const [data,setData]=useState(null),[filters,setFilters]=useState(initialFilters),[draftFilters,setDraftFilters]=useState(initialFilters),[error,setError]=useState(''),[config,setConfig]=useState(null),[entry,setEntry]=useState(null),[busy,setBusy]=useState(false),[refresh,setRefresh]=useState(0)
 const reviewRef=useRef(null)
 const path='/gratitude/',query='?'+new URLSearchParams(filters)
 useEffect(()=>{if(entry?.id)reviewRef.current?.focus()},[entry?.id])
 const filtered=Object.entries(filters).some(([key,value])=>key!=='page'&&value)
 useEffect(()=>{
  const controller=new AbortController()
  getOperationsData(path+query,{signal:controller.signal,cache:'no-store'}).then(result=>{
   if(!controller.signal.aborted){setData(result);setConfig(result.settings);setError('')}
  }).catch(e=>{if(!controller.signal.aborted){setError(e.message);setData(null);setEntry(null)}})
  return()=>controller.abort()
 },[query,refresh])
 const save=async(p,b)=>{if(busy)return;setBusy(true);setError('');try{await postOperationsData(p,b);setEntry(null);setRefresh(n=>n+1)}catch(e){setError(e.message);if([401,403].includes(e.status)){setData(null);setEntry(null);setConfig(null)}}finally{setBusy(false)}}
 const set=(key,value)=>setConfig(c=>({...c,[key]:value}))
 const filter=(key,value)=>setDraftFilters(f=>({...f,[key]:value}))
 const apply=e=>{e.preventDefault();setEntry(null);setFilters({...draftFilters,page:1})}
 const clear=()=>{setEntry(null);setDraftFilters(initialFilters);setFilters(initialFilters)}
 const nextPage=offset=>{setEntry(null);setFilters(f=>({...f,page:f.page+offset}))}
 const open=Boolean(data?.settings.opened&&data.settings.deadline&&new Date(data.settings.deadline)>new Date())
 return <div className="gratitude gratitude-owner ops-panel">
  <header className="gratitude-owner-heading"><div><p className="gratitude-eyebrow">DIC ’26 · Private workspace</p><h1>Night of Gratitude</h1></div>{data&&<div className="gratitude-opening"><span className={'gratitude-state '+(open?'is-open':'')}>{open?'Open':'Closed'}</span>{data.settings.deadline&&<small>Closes {dateLabel(data.settings.deadline)} WAT</small>}</div>}</header>
  {error&&<div className="gratitude-error" role="alert"><span>{error}</span><button type="button" className="gratitude-secondary" onClick={()=>setRefresh(n=>n+1)}>Retry</button></div>}
  {!data&&!error&&<p role="status">Loading submissions…</p>}
  {data&&config&&<>
   <GratitudeSummary counts={data.counts}/>
   <details className="gratitude-settings"><summary><span>Competition settings</span><DisclosureChevron/></summary>
    <div className="gratitude-settings-body">
     <div className="gratitude-settings-grid">
      <label className="gratitude-check"><input type="checkbox" checked={config.opened} onChange={e=>set('opened',e.target.checked)}/> Open submissions</label>
      <label>Deadline<input type="datetime-local" value={config.deadline?localDateTime(config.deadline):''} onChange={e=>set('deadline',e.target.value?new Date(e.target.value).toISOString():null)}/></label>
      <label className="gratitude-span">Instructions<textarea rows={3} value={config.instructions||''} onChange={e=>set('instructions',e.target.value)}/></label>
      {limits.map(([key,label])=><label key={key}>{label}<input type="number" min="1" value={config[key]||''} onChange={e=>set(key,Number(e.target.value))}/></label>)}
      <label className="gratitude-check"><input type="checkbox" checked={config.replace||false} onChange={e=>set('replace',e.target.checked)}/> Permit replacement</label>
      <label className="gratitude-span">Scoring criteria (one per line)<textarea rows={4} value={(config.criteria||[]).join('\n')} onChange={e=>set('criteria',e.target.value.split('\n'))}/></label>
      <fieldset className="gratitude-span gratitude-formats"><legend>Accepted formats</legend>{Object.entries(labels).map(([k,v])=><label key={k} className="gratitude-check"><input type="checkbox" checked={config.formats?.includes(k)||false} onChange={e=>set('formats',e.target.checked?[...(config.formats||[]),k]:(config.formats||[]).filter(x=>x!==k))}/>{v}</label>)}</fieldset>
      <label className="gratitude-check"><input type="checkbox" checked={config.rankings_by_class||false} onChange={e=>set('rankings_by_class',e.target.checked)}/> Rank by academic class</label>
     </div>
     <button className="gratitude-primary" disabled={busy} onClick={()=>save(path,config)}>Save settings</button>
    </div>
   </details>
   <section className="gratitude-submissions" aria-labelledby="gratitude-submissions-title">
    <div className="gratitude-toolbar"><h2 id="gratitude-submissions-title">Submissions <span>{data.count}</span></h2>{data.count>0&&<div className="gratitude-actions"><a className="gratitude-secondary" href={root+'/operations'+path+query+'&export=csv'}>Download CSV</a><button type="button" className="gratitude-secondary" onClick={()=>window.print()}>Print</button></div>}</div>
    <form className="gratitude-filterform" onSubmit={apply}>
     <div className="gratitude-search"><label>Search stories<input type="search" placeholder="Name, number, title" maxLength={100} value={draftFilters.search} onChange={e=>filter('search',e.target.value)}/></label><button type="submit" className="gratitude-primary">Search</button></div>
     <details className="gratitude-filterdetails"><summary><span>More filters</span><DisclosureChevron/></summary><div className="gratitude-secondary-filters">
      <label>House<input value={draftFilters.house} onChange={e=>filter('house',e.target.value)}/></label>
      <label>Academic class<input value={draftFilters.class} onChange={e=>filter('class',e.target.value)}/></label>
      <label>Format<select aria-label="Format" value={draftFilters.format} onChange={e=>filter('format',e.target.value)}><option value="">All formats</option>{Object.entries(labels).map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></label>
      <label>Status<select aria-label="Status" value={draftFilters.status} onChange={e=>filter('status',e.target.value)}><option value="">All statuses</option>{reviews.map(value=><option key={value} value={value}>{reviewLabel(value)}</option>)}</select></label>
      <label>Date<input type="date" value={draftFilters.date} onChange={e=>filter('date',e.target.value)}/></label>
     </div><div className="gratitude-actions"><button type="submit" className="gratitude-primary">Apply filters</button><button type="button" className="gratitude-secondary" onClick={clear}>Clear</button></div></details>
     {filtered&&<button className="gratitude-secondary gratitude-clear" type="button" onClick={clear}>Clear active filters</button>}
    </form>
    {data.results.length===0?<GratitudeEmpty filtered={filtered}/>:<div className="gratitude-list">{data.results.map(e=><article className="gratitude-entry" key={e.id}><div><h3>{e.title}</h3><p>{e.name} · {e.house||'Unassigned'} · {e.academic_class||'Unassigned'}</p><small>{labels[e.format]} · {dateLabel(e.submitted_at)}</small></div><div className="gratitude-row-actions"><span className="gratitude-state">{reviewLabel(e.review_status)}</span><button className="gratitude-primary" onClick={()=>setEntry({...e})}>Review</button></div></article>)}</div>}
    {(data.page>1||data.page*25<data.count)&&<nav className="gratitude-pagination" aria-label="Submission pages"><button type="button" className="gratitude-secondary" disabled={data.page<=1} onClick={()=>nextPage(-1)}>Previous</button><span>Page {data.page}</span><button type="button" className="gratitude-secondary" disabled={data.page*25>=data.count} onClick={()=>nextPage(1)}>Next</button></nav>}
   </section>
   {entry&&<section ref={reviewRef} tabIndex={-1} className="gratitude-review" aria-label="Private story review"><div className="gratitude-toolbar"><h2>{entry.title}</h2><button type="button" className="gratitude-secondary" onClick={()=>setEntry(null)}>Close</button></div>
    {entry.files.map(f=><FilePreview key={f.id} file={f} url={root+'/operations'+path+entry.id+'/files/'+f.id+'/'}/>)}
    <label>Status<select value={entry.review_status} onChange={e=>setEntry(v=>({...v,review_status:e.target.value}))}>{reviews.map(v=><option key={v} value={v}>{reviewLabel(v)}</option>)}</select></label>
    <label>Private notes<textarea rows={3} value={entry.review_notes} onChange={e=>setEntry(v=>({...v,review_notes:e.target.value}))}/></label>
    <div className="gratitude-settings-grid">{(config.criteria||[]).map(k=><label key={k}>{k} / 20<input type="number" min="0" max="20" value={entry.scores[k]??''} onChange={e=>setEntry(v=>({...v,scores:{...v.scores,[k]:Number(e.target.value)}}))}/></label>)}</div>
    <button className="gratitude-primary" disabled={busy} onClick={()=>save(path+entry.id+'/',{review_status:entry.review_status,review_notes:entry.review_notes,scores:entry.scores})}>Save private review</button>
   </section>}
  </>}
 </div>
}
