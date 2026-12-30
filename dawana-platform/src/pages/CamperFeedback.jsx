import { markRepliesRead } from '../services/welfareNotifications'
import CamperSelect from '../components/dic/CamperSelect'
import { PortalIcon } from '../components/dic/CamperExperience'
import CamperBrand from '../components/dic/CamperBrand'
import { useEffect,useRef,useState } from 'react'
import { Link } from 'react-router-dom'
import { CamperPlaceholder, CamperReadProvider, useCamperRead, useCamperStore } from '../components/dic/CamperReadContext'
import { participantRequest } from '../services/participantApi'
import { WelfareForm } from '../components/operations/FeedbackForms'
import ExperienceForm from '../components/dic/CamperExperienceForm'
import { FeedbackWelcome, FeedbackChannelNav } from '../components/dic/CamperFeedbackLayout'
import './Feedback.css'
import { useSearchParams } from 'react-router-dom'
import { subscribeParticipantSessionClosed } from '../services/participantSession'

export default function CamperFeedback(props = {}) {
  return props.embedded ? <FeedbackContent {...props}/> : <CamperReadProvider><FeedbackContent {...props}/></CamperReadProvider>
}
function FeedbackContent({ embedded = false, selectedItemId = null, replyCount = 0 } = {}) {
  const [params,setParams]=useSearchParams()
  const [theme] = useState(() => {
    try { return window.localStorage.getItem('dic-camper-appearance') === 'dark' ? 'dark' : 'light' } catch { return 'light' }
  })
  const store=useCamperStore()
  const state=useCamperRead('/feedback/options/',{poll:60000}), [chosen,setItemId]=useState('')
  const itemId=embedded?String(selectedItemId||''):state.data?.items?.length===1?String(state.data.items[0].id):chosen
  const channel = ['daily','final','welfare','history'].includes(params.get('channel')) ? params.get('channel') : 'daily'
  const chooseChannel = next => setParams(previous => { const updated = new URLSearchParams(previous); updated.set('channel',next); if (embedded) updated.set('view','feedback'); return updated })
  const transport = useRef(null)
  useEffect(()=>{const controller=new AbortController();transport.current=controller;const expire=()=>controller.abort();const unsubscribe=subscribeParticipantSessionClosed(expire);window.addEventListener('participant-session-expired',expire);return()=>{controller.abort();unsubscribe();window.removeEventListener('participant-session-expired',expire)}},[itemId])
  const data=state.data, item=data?.items.find(row=>String(row.id)===itemId)
  // The selected item is already verified by the parent. Start the scoped
  // complaint request alongside options, not after a second network round trip.
  const history=useCamperRead(channel==='history'&&itemId&&(embedded||item)?'/welfare/?item_id='+encodeURIComponent(itemId):null,{poll:30000})
  useEffect(()=>{if(data?.expires_at){const timer=setTimeout(()=>window.dispatchEvent(new Event('participant-session-expired')),Math.max(0,Date.parse(data.expires_at)-Date.now()));return()=>clearTimeout(timer)}},[data?.expires_at])
  return <div className="camper-feedback-shell cp-experience" data-theme={theme}><div className="cf-portal-bar"><Link to="/dic/participant?view=explore" className="cf-portal-brand" aria-label="Back to DIC Camper World"><CamperBrand /></Link><Link to="/dic/participant?view=explore" className="cf-portal-explore"><PortalIcon name="explore" /><span>Explore</span></Link></div><div className="camper-feedback cw-feedback-page"><Link className="cf-back-link" to="/dic/participant">← Back to Camper World</Link><FeedbackWelcome channel={channel} /><FeedbackChannelNav channel={channel} replyCount={String(itemId) === String(selectedItemId) ? replyCount : 0} onChange={chooseChannel} /><p className="cf-safety-note">For urgent health or safety concerns, contact an available camp official immediately.</p>
    {state.error?<div role="alert"><p>{state.error}</p><button className="cf-secondary-button" onClick={state.retry}>Try again</button></div>:!data?<CamperPlaceholder label="Preparing feedback form"/>:<>
      <details className="cf-privacy"><summary>Privacy & help with feedback</summary><p>{data.privacy}</p><p>A guardian may help a younger camper enter the camper’s own answers. Complaints are identified and confidential, separate from anonymous feedback.</p></details>
      <div className="feedback-controls">{!embedded && data.items.length > 1 ? <CamperSelect label="Select camper" value={itemId} onChange={setItemId} options={data.items.map(row => ({ value: String(row.id), label: row.name + (data.items.filter(other=>other.name===row.name).length>1?' — '+row.edition_name:'') }))} /> : null}</div>
      {!data.items.length&&<p>No participants are available in this verified booking session.</p>}
      {item&&(['daily','final'].includes(channel)?<>
        {channel==='daily'&&(data.today<item.start||data.today>item.end)?<section className="cf-before-camp"><span className="cf-preview-label">{data.today<item.start?'OPENS WHEN CAMP BEGINS':'DAILY FEEDBACK CLOSED'}</span><h2>How was your day?</h2><p>{data.today<item.start?'Your five-star ratings will be available from '+new Date(item.start+'T12:00:00+01:00').toLocaleDateString('en-NG',{day:'numeric',month:'long',timeZone:'Africa/Lagos'}):'Daily feedback has concluded for this camp.'}</p><div className="cf-preview-stars" aria-label="Five-star rating preview, not yet available">☆ ☆ ☆ ☆ ☆</div><small>Rate your programme, meals and camp experience during camp.</small></section>:channel==='final'&&data.today<item.end?<p>Final evaluation opens on the final camp date.</p>:<ExperienceForm key={channel+'-'+itemId} channel={channel} spec={item.questions[channel]} ratings={item.questions[channel].scale || data.ratings} today={data.today} start={item.start} end={item.end} onSave={payload=>participantRequest('/feedback/',{...payload,item_id:item.id},{signal:transport.current?.signal})}/>}
      </>:channel==='welfare'?(data.today<item.start||data.today>item.end?<p>Complaints can be submitted during camp. Contact camp officials for assistance.</p>:<WelfareForm key={itemId} categories={data.categories} urgent={data.urgent} reporterNotice="The selected camper is the affected person. This complaint is identified through your authorized booking." onSave={async payload=>{const result=await participantRequest('/welfare/',{...payload,item_id:item.id},{signal:transport.current?.signal});store?.invalidate('/welfare/?item_id='+item.id);return result}}/>):<ComplaintHistory key={itemId} itemId={item.id} state={history}/>)}

    </>}
  </div><nav className="cf-portal-bottom" aria-label="Camper navigation">
    {[['home','Home','/dic/participant'],['day','My Day','/dic/participant?view=day'],['arena','Arena','/dic/participant?view=arena'],['explore','Explore','/dic/participant?view=explore'],['me','Me','/dic/participant?view=me']].filter(([key]) => key !== 'arena' || item?.registration_basis !== 'tutor').map(([key,label,to]) => <Link key={key} to={to} aria-current={key === 'explore' ? 'page' : undefined}><PortalIcon name={key}/><span>{label}</span></Link>)}
  </nav></div>
}

function ComplaintHistory({itemId,state}) {
  const rows=state.data?.results || []
  useEffect(()=>{const read=()=>{if(!document.hidden&&state.data)markRepliesRead(itemId,state.data.results.flatMap(row=>(row.responses||[]).map(reply=>reply.id)))};read();document.addEventListener('visibilitychange',read);return()=>document.removeEventListener('visibilitychange',read)},[itemId,state.data])
  return <section className="cf-complaint-history" aria-label="My complaints"><h2>My Complaints / Complaint Status</h2><button className="cf-secondary-button" onClick={state.retry} disabled={state.pending}>Refresh</button>{state.error?<p role="alert">{state.error}</p>:!state.data?<CamperPlaceholder label="Preparing complaint history"/>:!rows.length?<p>No complaints for this camper.</p>:rows.map(row=><article className="cf-complaint-record" key={row.id}><h3>{row.category} / {row.status_label}</h3><p>{row.urgency==='urgent'?'Urgent':'Normal'} / {row.time}</p><p className="welfare-private">{row.description}</p><section className="cf-official-replies" aria-label="Official responses"><h4>Responses from camp officials</h4>{row.responses?.length ? row.responses.map((reply,index)=><div key={index}><time dateTime={reply.time}>{new Date(reply.time).toLocaleString("en-NG",{timeZone:"Africa/Lagos"})}</time><p>{reply.message}</p></div>) : <p>No written response yet.</p>}</section></article>)}</section>
}
