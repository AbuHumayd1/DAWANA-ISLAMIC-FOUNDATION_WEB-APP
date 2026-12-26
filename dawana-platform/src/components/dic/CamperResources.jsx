import { useEffect, useState } from 'react'
import { participantRequest } from '../../services/participantApi'
import { resolveMediaUrl } from '../../services/mediaUrl'
export default function CamperResources({ item, certificateOnly = false }) {
  const [state,setState]=useState({item:null,data:null,error:''}),[revision,setRevision]=useState(0)
  useEffect(()=>{ const controller=new AbortController();participantRequest(`/resources/?item_id=${item}`,undefined,{signal:controller.signal})
    .then(data=>{if(!controller.signal.aborted)setState({item,data,error:''})}).catch(error=>{if(!controller.signal.aborted)setState({item,data:null,error:error.message})});return()=>controller.abort()
  },[item,revision])
  const data=state.item===item?state.data:null
  if(state.item===item&&state.error)return <section className="cp-card" role="alert"><p>{state.error}</p><button className="cp-text-button" type="button" onClick={()=>setRevision(v=>v+1)}>Try again</button></section>
  if(!data)return <p role="status">{certificateOnly?'Loading camp resources…':'Loading recordings…'}</p>
  return <section className={certificateOnly?'cp-card':'cp-learning-recordings'} aria-label={certificateOnly?'Participation certificate':'Lecture recordings'}><h2>{certificateOnly?'Participation certificate':'Lecture recordings'}</h2>
    {!certificateOnly&&<>{!data.recordings.length&&<p className="cp-learning-empty">No recordings yet.</p>}{data.recordings.map(row=><article className="cp-recording" key={`${row.kind}-${row.id}`}><h3>{row.title}</h3>{(row.lecturer||row.session)&&<p className="cp-recording-meta">{[row.lecturer,row.session].filter(Boolean).join(' · ')}</p>}{row.description&&<p>{row.description}</p>}<audio crossOrigin="use-credentials" controls preload="none" src={resolveMediaUrl(row.url)} aria-label={'Play ' + row.title}/><a className="cp-learning-download" href={resolveMediaUrl(row.url+'&download=1')}>Download audio</a></article>)}</>}
    {certificateOnly&&(data.certificate.available
      ? <a className="button" href={resolveMediaUrl(data.certificate.url)}>Download my certificate (PDF)</a>
      : <p role="status">{data.certificate.state==='awaiting_check_in'
          ? 'A confirmed camp check-in is required before your participation certificate can be issued.'
          : data.certificate.state==='revoked'
            ? 'This certificate is unavailable. Please contact authorized camp officials.'
            : 'Your certificate will be available after the approved release.'}</p>)}
  </section>
}
