import {CamperPlaceholder} from './CamperReadContext'
import { useEffect, useState } from 'react'
import { readApiResponse, readCsrfToken } from '../../services/apiResponse'
import { emptyPresentation, presentationFields, presentationListState } from '../../services/presentationLibrary'
import { campDate } from '../../services/dicPresentation'
import './PresentationLibrary.css'

const base = (import.meta.env.VITE_API_BASE_URL || '/api/v1').replace(/\/$/, '') + '/dic'

function SlideIcon({small=false}) {
  return <svg width={small?22:42} height={small?22:42} viewBox="0 0 48 48" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="7" y="8" width="34" height="26" rx="4"/><path d="M18 40h12m-6-6v6M13 15h22m-22 7h11m-11 6h18"/></svg>
}

export default function PresentationLibrary({scope='public',embedded=false,learning=false}) {
  const LibraryHeading=learning?'h2':embedded?'h3':'h1'
  const ItemHeading=learning?'h3':embedded?'h4':'h2'
  const manage=scope==='manage'
  const [shared,setShared]=useState(()=>scope==='public'&&!embedded?(new URLSearchParams(window.location.search).get('presentation')||''):'')
  const root=base+(scope==='camper'?'/participant/presentations/':'/presentations/'+scope+'/')
  const [response,setResponse]=useState(null),[error,setError]=useState(''),[loading,setLoading]=useState(true)
  const [q,setQ]=useState(''),[query,setQuery]=useState(''),[category,setCategory]=useState(''),[edition,setEdition]=useState(''),[date,setDate]=useState(''),[sort,setSort]=useState('newest'),[page,setPage]=useState(1),[revision,refresh]=useState(0),[filtersOpen,setFiltersOpen]=useState(false)
  const [editing,setEditing]=useState(null),[fields,setFields]=useState(emptyPresentation),[busy,setBusy]=useState(false),[progress,setProgress]=useState(0),[preview,setPreview]=useState(null),[previewUrl,setPreviewUrl]=useState('')
  const data=response?.scope===scope?response.data:null
  const {filtered,emptyLibrary,paginated}=presentationListState({data,q,category,edition,date,sort,page,shared})
  const filterCount=Number(Boolean(category))+Number(Boolean(edition))+Number(Boolean(date))+Number(sort!=='newest')
  useEffect(()=>{
    const id=setTimeout(()=>setQuery(q),200)
    return ()=>clearTimeout(id)
  },[q])
  useEffect(()=>{
    const controller=new AbortController()
    setLoading(true);setError('');setPreview(null)
    fetch(shared?root+encodeURIComponent(shared)+'/':root+'?'+new URLSearchParams({q:query,category,edition,date,sort,page}),{credentials:'include',cache:'no-store',signal:controller.signal}).then(readApiResponse).then(value=>{
      if(!controller.signal.aborted){setResponse({scope,data:shared?{results:[value],categories:[],editions:[],page:1,next:false}:value});setLoading(false)}
    }).catch(e=>{if(!controller.signal.aborted){setResponse(null);setError(e.message);setLoading(false)}})
    return ()=>controller.abort()
  },[root,scope,query,category,edition,date,sort,page,revision,shared])
  const link=(row,kind)=>(scope==='public'||scope==='camper'&&row.public)&&import.meta.env.PROD?'/presentation-files/'+row.id+'/'+kind:root+row.id+'/files/'+kind+'/'
  useEffect(()=>{
    if(!preview)return
    let url='',active=true;const controller=new AbortController()
    setPreviewUrl('')
    fetch(link(preview,'pdf'),{credentials:'include',cache:'no-store',signal:controller.signal}).then(async response=>{if(!response.ok)throw new Error('Presentation preview is unavailable.');return response.blob()}).then(blob=>{if(active){url=URL.createObjectURL(blob);setPreviewUrl(url)}}).catch(e=>{if(active&&e.name!=='AbortError'){setError(e.message);setPreview(null)}})
    return()=>{active=false;controller.abort();if(url)URL.revokeObjectURL(url);setPreviewUrl('')}
  },[preview,root])
  const change=(name,value)=>setFields(old=>({...old,[name]:value}))
  const start=(row,opening=false)=>{setFields(presentationFields(row,data,opening));setEditing(row||{});setError('')}
  const send=async (row,action,event)=>{
    event?.preventDefault()
    if(busy)return
    const form=action?null:new FormData(event.target)
    setBusy(true);setError('');setProgress(0)
    try {
      const csrf=await readCsrfToken(await fetch(base+'/studio/auth/csrf/',{credentials:'include',cache:'no-store'}))
      const url=base+'/presentations/manage/'+(row?.id?row.id+'/':'')
      if(action)await readApiResponse(await fetch(url,{method:'POST',credentials:'include',cache:'no-store',headers:{'Content-Type':'application/json','X-CSRFToken':csrf},body:JSON.stringify({action})}))
      else {
        for(const [key,value] of Object.entries(fields))if(Object.keys(emptyPresentation).includes(key))form.set(key,typeof value==='boolean'?String(value):value)
        await new Promise((resolve,reject)=>{
          const xhr=new XMLHttpRequest();xhr.open(row?.id?'PATCH':'POST',url);xhr.withCredentials=true;xhr.setRequestHeader('X-CSRFToken',csrf)
          xhr.upload.onprogress=e=>{if(e.lengthComputable)setProgress(Math.round(e.loaded/e.total*100))}
          xhr.onerror=()=>reject(new Error('Upload interrupted. Check your connection and retry.'))
          xhr.onload=async()=>{try{resolve(await readApiResponse(new Response(xhr.responseText,{status:xhr.status})))}catch(e){reject(e)}}
          xhr.send(form)
        })
      }
      setEditing(null);refresh(n=>n+1)
    }catch(e){setError(e.message);if(e.status===403){setResponse(null);setEditing(null);setPreview(null)}}finally{setBusy(false)}
  }
  const filter=(setter,value)=>{setter(value);setPage(1)}
  const clearFilters=()=>{setQ('');setQuery('');setCategory('');setEdition('');setDate('');setSort('newest');setPage(1)}
  const editable=manage&&data?.permissions?.edit
  return <section className={embedded?"presentation-library pl-embedded":"presentation-library"} data-scope={scope} aria-label="Camp Presentations">
    <header className="pl-heading"><div>{!embedded&&<span className="pl-kicker">DIC ’26</span>}<LibraryHeading>Camp Presentations</LibraryHeading></div>
      {editable&&!editing&&!emptyLibrary&&<button className="pl-primary" type="button" onClick={()=>start(null)}>＋ Upload presentation</button>}
    </header>
    {error&&<div className="pl-error" role="alert"><p>{error}</p>{learning&&<button className="pl-secondary" type="button" onClick={()=>refresh(n=>n+1)}>Try again</button>}</div>}
    {shared&&<button className="pl-secondary" type="button" onClick={()=>setShared('')}>← Browse all presentations</button>}
    {data&&!editing&&!shared&&!emptyLibrary&&<><div className="pl-controls">
      <div className="pl-search"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true"><circle cx="10" cy="10" r="6.5"/><path d="m15 15 5 5"/></svg><input aria-label="Search titles or speakers" placeholder={learning?'Search slides':'Search presentations'} value={q} onChange={e=>filter(setQ,e.target.value)}/>{q&&<button type="button" aria-label="Clear search" onClick={()=>{filter(setQ,'');setQuery('')}}>×</button>}</div>
      <button className="pl-secondary" type="button" aria-expanded={filtersOpen} aria-controls="pl-filters" onClick={()=>setFiltersOpen(open=>!open)}>Filters{filterCount>0&&' · '+filterCount}<span aria-hidden="true">{filtersOpen?'−':'+'}</span></button>
    </div>
      <div id="pl-filters" className="pl-filters" hidden={!filtersOpen}><label>Category<select aria-label="Category" value={category} onChange={e=>filter(setCategory,e.target.value)}><option value="">All categories</option>{data.categories.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select></label><label>Camp edition<select aria-label="Camp edition" value={edition} onChange={e=>filter(setEdition,e.target.value)}><option value="">All editions</option>{data.editions.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select></label><label>Presentation date<input aria-label="Presentation date" type="date" value={date} onChange={e=>filter(setDate,e.target.value)}/></label><label>Sort presentations<select aria-label="Sort presentations" value={sort} onChange={e=>filter(setSort,e.target.value)}><option value="newest">Newest first</option><option value="oldest">Oldest first</option></select></label>{filtered&&<button className="pl-secondary" type="button" onClick={clearFilters}>Clear filters</button>}</div>
    </>}
    {data&&editing&&<form className="pl-form" onSubmit={e=>send(editing,null,e)}>
      <header className="pl-form-heading"><h2>{editing.id?'Edit draft':'New presentation'}</h2><button className="pl-secondary" type="button" disabled={busy} onClick={()=>setEditing(null)}>Cancel</button></header>
      <fieldset disabled={busy}><label className="pl-upload"><span className="pl-upload-icon"><SlideIcon small/></span><strong>Original PowerPoint or PDF</strong><input type="file" name="original" accept=".ppt,.pptx,.pdf" required={!editing.id}/><small>Up to 20 MiB per file</small></label>
      <div className="pl-field-grid"><label className="pl-wide">Title<input required value={fields.title} onChange={e=>change('title',e.target.value)}/></label><label>Camp edition<select aria-label="Camp edition" required value={fields.edition} onChange={e=>{change('edition',e.target.value);change('programme','')}}><option value="">Choose edition</option>{data.editions.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
      <label>Programme (optional)<select aria-label="Programme (optional)" value={fields.programme} onChange={e=>{const p=data.programmes.find(x=>String(x.id)===e.target.value);setFields(old=>({...old,programme:e.target.value,...(p?{session:p.title||p.description,speaker:p.lecturer,date:p.date}:{})}))}}><option value="">Enter details manually</option>{data.programmes.filter(p=>String(p.edition_id)===String(fields.edition)).map(p=><option key={p.id} value={p.id}>{p.title||p.description}</option>)}</select></label>
      <label>Speaker<input required value={fields.speaker} onChange={e=>change('speaker',e.target.value)}/></label><label>Date<input required type="date" value={fields.date} onChange={e=>change('date',e.target.value)}/></label><label>Category<select aria-label="Category" required value={fields.category} onChange={e=>change('category',e.target.value)}><option value="">Choose category</option>{data.categories.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select></label><label>Visibility<select aria-label="Visibility" value={fields.visibility} onChange={e=>change('visibility',e.target.value)}><option value="private">Private draft</option><option value="public">Public</option><option value="campers">Campers only</option></select></label></div>
      <details className="pl-optional"><summary>More details & files</summary><div className="pl-field-grid"><label>Session<input value={fields.session} onChange={e=>change('session',e.target.value)}/></label><label>Optional PDF version<input type="file" name="pdf" accept=".pdf"/></label><label>Optional thumbnail<input type="file" name="cover" accept=".jpg,.jpeg,.png,.webp"/></label><label className="pl-wide">Description<textarea rows="2" value={fields.description} onChange={e=>change('description',e.target.value)}/></label></div></details>
      <label className="pl-consent"><input type="checkbox" checked={fields.distribution_authorised} onChange={e=>change('distribution_authorised',e.target.checked)}/> Speaker has authorised distribution</label></fieldset>
      {busy&&<div className="pl-progress"><progress aria-label="Upload progress" value={progress} max="100"/><span>{progress}%</span></div>}
      <button className="pl-primary" type="submit" disabled={busy}>{busy?'Saving…':'Save draft'}</button>
    </form>}
    {loading&&!editing&&(scope==='camper'?<CamperPlaceholder label="Preparing presentations"/>:<p className="pl-loading" role="status">Loading presentations…</p>)}
    {data&&!editing&&!loading&&<>
      {!data.results.length&&<div className="pl-empty">
        {emptyLibrary&&editable?<><div className="pl-empty-mark"><SlideIcon/></div><div><span className="pl-kicker">First upload</span><h2>Opening Session Slides</h2><p>Add your slides to the library.</p><div className="pl-actions"><button className="pl-primary" type="button" onClick={()=>start(null,true)}>Upload opening session slides</button><button className="pl-secondary" type="button" onClick={()=>start(null)}>Upload another presentation</button></div></div></>:<><div className="pl-empty-mark"><SlideIcon/></div><div><ItemHeading>{filtered?'No matching presentations':'No presentations yet'}</ItemHeading>{filtered&&<button className="pl-secondary" type="button" onClick={clearFilters}>Clear filters</button>}</div></>}
      </div>}
      {data.results.length>0&&<div className="pl-list">{data.results.map(row=><article className="pl-document" key={row.id}>
        <div className="pl-document-type"><div className="pl-document-icon" aria-hidden="true"><SlideIcon small/>{row.has_cover&&<img loading="lazy" src={link(row,'cover')} alt="" onError={e=>{e.currentTarget.hidden=true}}/>}</div><span className="pl-file-type">{row.format}</span></div>
        <div className="pl-card-body"><ItemHeading>{row.title}</ItemHeading><p>{row.speaker}{row.session&&' · '+row.session}</p>
        <div className="pl-card-meta"><span>{row.category} · {campDate(row.date)}</span>{manage&&<span className="pl-status" data-status={row.status}>{row.status} · {row.visibility}</span>}</div>{row.description&&<p className="pl-description">{row.description}</p>}</div>
        <div className="pl-actions">{row.has_pdf&&<button className="pl-primary" type="button" onClick={()=>setPreview(row)}>View PDF</button>}<a className={row.has_pdf?'pl-secondary':'pl-primary'} href={link(row,'original')} download aria-label={'Download '+row.format}>Download</a>{scope==='public'&&!shared&&<a className="pl-secondary pl-share" href={'/dic/presentations?presentation='+row.id}>Share page</a>}{manage&&row.status==='draft'&&data.permissions.edit&&<button className="pl-secondary" onClick={()=>start(row)}>Edit / replace</button>}{manage&&data.permissions.publish&&row.status==='draft'&&row.distribution_authorised&&row.visibility!=='private'&&<button className="pl-primary" disabled={busy} onClick={()=>send(row,'publish')}>Publish</button>}{manage&&data.permissions.publish&&row.status==='published'&&<button className="pl-secondary" disabled={busy} onClick={()=>send(row,'unpublish')}>Unpublish</button>}{manage&&data.permissions.archive&&row.status==='draft'&&<button className="pl-secondary" disabled={busy} onClick={()=>send(row,'archive')}>Archive</button>}</div></article>)}</div>}
      {paginated&&<nav className="pl-pagination" aria-label="Presentation pages"><button className="pl-secondary" disabled={page===1} onClick={()=>setPage(n=>n-1)}>Previous</button><span>Page {page}</span><button className="pl-secondary" disabled={!data.next} onClick={()=>setPage(n=>n+1)}>Next</button></nav>}
    </>}
    {data&&preview&&<section className="pl-preview"><ItemHeading>{preview.title}</ItemHeading><div className="pl-actions"><button className="pl-secondary" onClick={()=>setPreview(null)}>Close preview</button><a className="pl-secondary" href={link(preview,'pdf')} target="_blank" rel="noopener noreferrer">Open PDF</a></div>{previewUrl?<iframe title="Presentation PDF" sandbox="" src={previewUrl}/>:<p role="status">Preparing PDF…</p>}</section>}
  </section>
}
