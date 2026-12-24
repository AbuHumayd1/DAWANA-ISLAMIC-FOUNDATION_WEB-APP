import { useEffect, useState } from 'react'
import { readApiResponse, readCsrfToken } from '../../services/apiResponse'
import './PresentationLibrary.css'

const base = (import.meta.env.VITE_API_BASE_URL || '/api/v1').replace(/\/$/, '') + '/dic'
const empty = {title:'',speaker:'',session:'',description:'',date:'',edition:'',category:'',programme:'',visibility:'private',distribution_authorised:false}

export default function PresentationLibrary({scope='public'}) {
  const manage=scope==='manage'
  const [shared,setShared]=useState(()=>scope==='public'?new URLSearchParams(window.location.search).get('presentation'):'')
  const root=base+(scope==='camper'?'/participant/presentations/':'/presentations/'+scope+'/')
  const [data,setData]=useState(null),[error,setError]=useState(''),[q,setQ]=useState(''),[category,setCategory]=useState(''),[edition,setEdition]=useState(''),[date,setDate]=useState(''),[sort,setSort]=useState('newest'),[page,setPage]=useState(1),[revision,refresh]=useState(0)
  const [editing,setEditing]=useState(null),[fields,setFields]=useState(empty),[busy,setBusy]=useState(false),[progress,setProgress]=useState(0),[preview,setPreview]=useState(null),[previewUrl,setPreviewUrl]=useState('')
  useEffect(()=>{
    const controller=new AbortController()
    setData(null);setError('');setPreview(null)
    fetch(shared?root+encodeURIComponent(shared)+'/':root+'?'+new URLSearchParams({q,category,edition,date,sort,page}),{credentials:'include',cache:'no-store',signal:controller.signal}).then(readApiResponse).then(value=>setData(shared?{results:[value],categories:[],editions:[],page:1,next:false}:value)).catch(e=>{if(e.name!=='AbortError'){setData(null);setError(e.message)}})
    return ()=>controller.abort()
  },[scope,q,category,edition,date,sort,page,revision,shared])
  const link=(row,kind)=>(scope==='public'||scope==='camper'&&row.public)&&import.meta.env.PROD?'/presentation-files/'+row.id+'/'+kind:root+row.id+'/files/'+kind+'/'
  useEffect(()=>{
    if(!preview)return
    let url='',active=true;const controller=new AbortController()
    setPreviewUrl('')
    fetch(link(preview,'pdf'),{credentials:'include',cache:'no-store',signal:controller.signal}).then(async response=>{if(!response.ok)throw new Error('Presentation preview is unavailable.');return response.blob()}).then(blob=>{if(active){url=URL.createObjectURL(blob);setPreviewUrl(url)}}).catch(e=>{if(active&&e.name!=='AbortError'){setError(e.message);setPreview(null)}})
    return()=>{active=false;controller.abort();if(url)URL.revokeObjectURL(url);setPreviewUrl('')}
  },[preview,root])
  const change=(name,value)=>setFields(old=>({...old,[name]:value}))
  const start=(row)=>{setFields(row?{...empty,...row,category:row.category_id,programme:row.programme||''}:empty);setEditing(row||{});setError('')}
  const send=async (row,action,event)=>{
    event?.preventDefault()
    if(busy)return
    setBusy(true);setError('');setProgress(0)
    try {
      const csrf=await readCsrfToken(await fetch(base+'/studio/auth/csrf/',{credentials:'include',cache:'no-store'}))
      const url=base+'/presentations/manage/'+(row?.id?row.id+'/':'')
      if(action)await readApiResponse(await fetch(url,{method:'POST',credentials:'include',cache:'no-store',headers:{'Content-Type':'application/json','X-CSRFToken':csrf},body:JSON.stringify({action})}))
      else {
        const form=new FormData(event.target)
        for(const [key,value] of Object.entries(fields))if(Object.keys(empty).includes(key))form.set(key,typeof value==='boolean'?String(value):value)
        await new Promise((resolve,reject)=>{
          const xhr=new XMLHttpRequest();xhr.open(row?.id?'PATCH':'POST',url);xhr.withCredentials=true;xhr.setRequestHeader('X-CSRFToken',csrf)
          xhr.upload.onprogress=e=>{if(e.lengthComputable)setProgress(Math.round(e.loaded/e.total*100))}
          xhr.onerror=()=>reject(new Error('Upload interrupted. Check your connection and retry.'))
          xhr.onload=async()=>{try{resolve(await readApiResponse(new Response(xhr.responseText,{status:xhr.status})))}catch(e){reject(e)}}
          xhr.send(form)
        })
      }
      setEditing(null);refresh(n=>n+1)
    }catch(e){setError(e.message);if(e.status===403){setData(null);setEditing(null);setPreview(null)}}finally{setBusy(false)}
  }
  const filter=(setter,value)=>{setter(value);setPage(1)}
  return <section className="presentation-library"><header><span className="pl-kicker">DAARUL ISLAM CAMP</span><h1>{manage?'Camp Presentations':'DIC ’26 — Camp Presentations'}</h1><p>{manage?'Upload, review and publish authorised learning materials.':'Revisit the knowledge, insights and lessons shared during Daarul Islam Camp.'}</p></header>
    {error&&<p role="alert">{error}</p>}
    {shared&&<button type="button" onClick={()=>setShared('')}>Browse all presentations</button>}{data&&<><div className="pl-controls"><input aria-label="Search titles or speakers" placeholder="Search presentations" value={q} onChange={e=>filter(setQ,e.target.value)}/><select aria-label="Category" value={category} onChange={e=>filter(setCategory,e.target.value)}><option value="">All categories</option>{data.categories.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select><select aria-label="Camp edition" value={edition} onChange={e=>filter(setEdition,e.target.value)}><option value="">All camp editions</option>{data.editions.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select><input aria-label="Presentation date" type="date" value={date} onChange={e=>filter(setDate,e.target.value)}/><select aria-label="Sort presentations" value={sort} onChange={e=>filter(setSort,e.target.value)}><option value="newest">Newest first</option><option value="oldest">Oldest first</option></select></div>
      {manage&&data.permissions.edit&&!editing&&<button className="button" onClick={()=>start(null)}>＋ Upload presentation</button>}
      {editing&&<form className="pl-form" onSubmit={e=>send(editing,null,e)}><h2>{editing.id?'Edit draft':'New presentation'}</h2><label>Camp edition<select required value={fields.edition} onChange={e=>{change('edition',e.target.value);change('programme','')}}><option value="">Choose edition</option>{data.editions.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select></label><label>Programme (optional)<select value={fields.programme} onChange={e=>{const p=data.programmes.find(x=>String(x.id)===e.target.value);setFields(old=>({...old,programme:e.target.value,...(p?{session:p.title||p.description,speaker:p.lecturer,date:p.date}:{})}))}}><option value="">Enter details manually</option>{data.programmes.filter(p=>String(p.edition_id)===String(fields.edition)).map(p=><option key={p.id} value={p.id}>{p.title||p.description}</option>)}</select></label>
      {['title','speaker','session','description','date'].map(k=><label key={k}>{k[0].toUpperCase()+k.slice(1)}<input required={['title','speaker','date'].includes(k)} type={k==='date'?'date':'text'} value={fields[k]} onChange={e=>change(k,e.target.value)}/></label>)}<label>Category<select required value={fields.category} onChange={e=>change('category',e.target.value)}><option value="">Choose category</option>{data.categories.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
      <label>Original PowerPoint or PDF<input type="file" name="original" accept=".ppt,.pptx,.pdf" required={!editing.id}/></label><label>Optional PDF version<input type="file" name="pdf" accept=".pdf"/></label><label>Optional cover image<input type="file" name="cover" accept=".jpg,.jpeg,.png,.webp"/></label><label>Visibility<select value={fields.visibility} onChange={e=>change('visibility',e.target.value)}><option value="private">Private draft</option><option value="public">Public</option><option value="campers">Campers only</option></select></label><label><input type="checkbox" checked={fields.distribution_authorised} onChange={e=>change('distribution_authorised',e.target.checked)}/> Speaker has authorised distribution</label><small>Files up to 20 MiB each. PowerPoint files download in their original format.</small>{busy&&<progress value={progress} max="100"/>}<div><button className="button" disabled={busy}>Save draft</button> <button type="button" disabled={busy} onClick={()=>setEditing(null)}>Cancel</button></div></form>}
      {!data.results.length&&<p>No presentations match your search.</p>}
      <div className="pl-grid">{data.results.map(row=><article key={row.id}>{row.has_cover&&<img loading="lazy" src={link(row,'cover')} alt=""/>}<small>{row.category} · {row.date}</small><h2>{row.title}</h2><p>{row.speaker}{row.session&&' · '+row.session}</p><p>{row.description}</p>{manage&&<small>{row.status} · {row.visibility}</small>}<div className="pl-actions">{row.has_pdf&&<button onClick={()=>setPreview(row)}>View PDF</button>}<a href={link(row,'original')} download>Download {row.format}</a>{scope==='public'&&<a href={'/dic/presentations?presentation='+row.id}>Shareable page</a>}{manage&&row.status==='draft'&&data.permissions.edit&&<button onClick={()=>start(row)}>Edit / replace</button>}{manage&&data.permissions.publish&&row.status==='draft'&&row.distribution_authorised&&row.visibility!=='private'&&<button disabled={busy} onClick={()=>send(row,'publish')}>Publish</button>}{manage&&data.permissions.publish&&row.status==='published'&&<button disabled={busy} onClick={()=>send(row,'unpublish')}>Unpublish</button>}{manage&&data.permissions.archive&&row.status==='draft'&&<button disabled={busy} onClick={()=>send(row,'archive')}>Archive</button>}</div></article>)}</div>
      <div className="pl-actions"><button disabled={page===1} onClick={()=>setPage(n=>n-1)}>Previous</button><span>Page {page}</span><button disabled={!data.next} onClick={()=>setPage(n=>n+1)}>Next</button></div>
    </>}
    {preview&&<section className="pl-preview"><h2>{preview.title}</h2><button onClick={()=>setPreview(null)}>Close preview</button><a href={link(preview,'pdf')} target="_blank" rel="noopener noreferrer">Open PDF</a>{previewUrl?<iframe title="Presentation PDF" sandbox="" src={previewUrl}/>:<p role="status">Preparing PDF…</p>}</section>}
  </section>
}
