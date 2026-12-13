import { markRepliesRead } from '../services/welfareNotifications'
import CamperSelect from '../components/dic/CamperSelect'
import { PortalIcon } from '../components/dic/CamperExperience'
import CamperBrand from '../components/dic/CamperBrand'
import { useEffect,useRef,useState } from 'react'
import { Link } from 'react-router-dom'
import { participantRequest } from '../services/participantApi'
import { WelfareForm } from '../components/operations/FeedbackForms'
import ExperienceForm from '../components/dic/CamperExperienceForm'
import { FeedbackWelcome, FeedbackChannelNav } from '../components/dic/CamperFeedbackLayout'
import './Feedback.css'
import { useSearchParams } from 'react-router-dom'
import { participantSessionClosed,subscribeParticipantSessionClosed } from '../services/participantSession'

export default function CamperFeedback({ embedded = false, selectedItemId = null, replyCount = 0 } = {}) {
  const [params,setParams]=useSearchParams()
  const [theme] = useState(() => {
    try { return window.localStorage.getItem('dic-camper-appearance') === 'dark' ? 'dark' : 'light' } catch { return 'light' }
  })
  const [state,setState]=useState({data:null,error:''}), [itemId,setItemId]=useState('')
  const channel = ['daily','final','welfare','history'].includes(params.get('channel')) ? params.get('channel') : 'daily'
  const chooseChannel = next => setParams(previous => { const updated = new URLSearchParams(previous); updated.set('channel',next); if (embedded) updated.set('view','feedback'); return updated })
  const transport = useRef(null)
  useEffect(()=>{const controller=new AbortController();transport.current=controller;let timer;const expire=()=>{controller.abort();setState({data:null,error:'Participant access has closed or expired. Verify again.'});setItemId('')};const unsubscribe=subscribeParticipantSessionClosed(expire);window.addEventListener('participant-session-expired',expire);if(participantSessionClosed()){Promise.resolve().then(expire)}else participantRequest('/feedback/options/',undefined,{signal:controller.signal}).then(data=>{if(controller.signal.aborted)return;setState({data,error:''});timer=setTimeout(expire,Math.max(0,new Date(data.expires_at).getTime()-Date.now()))}).catch(error=>{if(!controller.signal.aborted)setState({data:null,error:error.message})});return()=>{controller.abort();clearTimeout(timer);unsubscribe();window.removeEventListener('participant-session-expired',expire)}},[])
  useEffect(() => { if (state.data?.items?.length === 1) setItemId(String(state.data.items[0].id)); else if (selectedItemId && state.data?.items?.some(row => String(row.id) === String(selectedItemId))) setItemId(String(selectedItemId)) }, [state.data, selectedItemId])
  const data=state.data, item=data?.items.find(row=>String(row.id)===itemId)
  return <div className="camper-feedback-shell cp-experience" data-theme={theme}><div className="cf-portal-bar"><Link to="/dic/participant?view=explore" className="cf-portal-brand" aria-label="Back to DIC Camper World"><CamperBrand /></Link><Link to="/dic/participant?view=explore" className="cf-portal-explore"><PortalIcon name="explore" /><span>Explore</span></Link></div><div className="camper-feedback cw-feedback-page"><Link className="cf-back-link" to="/dic/participant">← Back to Camper World</Link><FeedbackWelcome channel={channel} /><FeedbackChannelNav channel={channel} replyCount={String(itemId) === String(selectedItemId) ? replyCount : 0} onChange={chooseChannel} /><p className="cf-safety-note">For urgent health or safety concerns, contact an available camp official immediately.</p>
    {state.error?<p role="alert">{state.error}</p>:!data?<p role="status">Loading your verified booking…</p>:<>
      <details className="cf-privacy"><summary>Privacy & help with feedback</summary><p>{data.privacy}</p><p>A guardian may help a younger camper enter the camper’s own answers. Complaints are identified and confidential, separate from anonymous feedback.</p></details>
      <div className="feedback-controls">{!embedded && data.items.length > 1 ? <CamperSelect label="Select camper" value={itemId} onChange={setItemId} options={data.items.map(row => ({ value: String(row.id), label: row.name + (data.items.filter(other=>other.name===row.name).length>1?' — '+row.edition_name:'') }))} /> : null}</div>
      {!data.items.length&&<p>No participants are available in this verified booking session.</p>}
      {item&&(['daily','final'].includes(channel)?<>
        {channel==='daily'&&(data.today<item.start||data.today>item.end)?<section className="cf-before-camp"><span className="cf-preview-label">{data.today<item.start?'OPENS WHEN CAMP BEGINS':'DAILY FEEDBACK CLOSED'}</span><h2>How was your day?</h2><p>{data.today<item.start?'Your five-star ratings will be available from '+new Date(item.start+'T12:00:00+01:00').toLocaleDateString('en-NG',{day:'numeric',month:'long',timeZone:'Africa/Lagos'}):'Daily feedback has concluded for this camp.'}</p><div className="cf-preview-stars" aria-label="Five-star rating preview, not yet available">☆ ☆ ☆ ☆ ☆</div><small>Rate your programme, meals and camp experience during camp.</small></section>:channel==='final'&&data.today<item.end?<p>Final evaluation opens on the final camp date.</p>:<ExperienceForm key={channel+'-'+itemId} channel={channel} spec={item.questions[channel]} ratings={item.questions[channel].scale || data.ratings} today={data.today} start={item.start} end={item.end} onSave={payload=>participantRequest('/feedback/',{...payload,item_id:item.id},{signal:transport.current?.signal})}/>}
      </>:channel==='welfare'?(data.today<item.start||data.today>item.end?<p>Complaints can be submitted during camp. Contact camp officials for assistance.</p>:<WelfareForm key={itemId} categories={data.categories} urgent={data.urgent} reporterNotice="The selected camper is the affected person. This complaint is identified through your authorized booking." onSave={payload=>participantRequest('/welfare/',{...payload,item_id:item.id},{signal:transport.current?.signal})}/>):<ComplaintHistory key={itemId} itemId={item.id}/>)}

    </>}
  </div><nav className="cf-portal-bottom" aria-label="Camper navigation">
    {[['home','Home','/dic/participant'],['day','My Day','/dic/participant?view=day'],['arena','Arena','/dic/participant?view=arena'],['explore','Explore','/dic/participant?view=explore'],['me','Me','/dic/participant?view=me']].filter(([key]) => key !== 'arena' || item?.registration_basis !== 'tutor').map(([key,label,to]) => <Link key={key} to={to} aria-current={key === 'explore' ? 'page' : undefined}><PortalIcon name={key}/><span>{label}</span></Link>)}
  </nav></div>
}

function ComplaintHistory({itemId}) {
  const [state,setState]=useState({loading:true,rows:[],error:''}),[revision,setRevision]=useState(0)
  useEffect(()=>{const controller=new AbortController();participantRequest('/welfare/?item_id='+itemId,undefined,{signal:controller.signal}).then(data=>{if(!controller.signal.aborted){setState({loading:false,rows:data.results,error:''}); if (!document.hidden) markRepliesRead(itemId,data.results.flatMap(row=>(row.responses||[]).map(reply=>reply.id)))}}).catch(error=>{if(!controller.signal.aborted)setState({loading:false,rows:[],error:error.message})});return()=>controller.abort()},[itemId,revision])
  useEffect(()=>{const read=()=>{if(!document.hidden)markRepliesRead(itemId,state.rows.flatMap(row=>(row.responses||[]).map(reply=>reply.id)))};document.addEventListener('visibilitychange',read);return()=>document.removeEventListener('visibilitychange',read)},[itemId,state.rows])
  useEffect(()=>{const timer=setInterval(()=>{if(!document.hidden)setRevision(value=>value+1)},30000);return()=>clearInterval(timer)},[])
  return <section className="cf-complaint-history" aria-label="My complaints"><h2>My Complaints / Complaint Status</h2><button className="cf-secondary-button" onClick={()=>setRevision(value=>value+1)}>Refresh</button>{state.loading?<p role="status">Loading complaints...</p>:state.error?<p role="alert">{state.error}</p>:!state.rows.length?<p>No complaints for this camper.</p>:state.rows.map(row=><article className="cf-complaint-record" key={row.id}><h3>{row.category} / {row.status_label}</h3><p>{row.urgency==='urgent'?'Urgent':'Normal'} / {row.time}</p><p className="welfare-private">{row.description}</p><section className="cf-official-replies" aria-label="Official responses"><h4>Responses from camp officials</h4>{row.responses?.length ? row.responses.map((reply,index)=><div key={index}><time dateTime={reply.time}>{new Date(reply.time).toLocaleString("en-NG",{timeZone:"Africa/Lagos"})}</time><p>{reply.message}</p></div>) : <p>No written response yet.</p>}</section></article>)}</section>
}
