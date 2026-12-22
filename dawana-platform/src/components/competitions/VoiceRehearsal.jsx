import {useEffect,useLayoutEffect,useRef,useState} from 'react'
import {Passage,TrackingControls} from './Recitation'
import {getOfficial} from './competitionApi'
import {REHEARSAL_ENTRY,applyRehearsalTracking,expireRehearsalTracking,initialRehearsalTracking,publicRehearsalTracking} from '../../services/voiceRehearsal'

export function VoiceRehearsal({onClose,initialPassage=null,onTrackingChange,onTrackingDiagnostic}){
  const [passage,setPassage]=useState(initialPassage)
  const [failure,setFailure]=useState('')
  const [tracking,setTracking]=useState(initialRehearsalTracking)
  const [rehearsalGeneration,setRehearsalGeneration]=useState(0)
  const latest=useRef(tracking)
  const available=useRef(true)
  useEffect(()=>{
    const controller=new AbortController()
    available.current=true
    // Preview-only standalone entry supplies the same verified text at build time.
    // It makes no backend request and contains no event IDs or private data.
    if(!initialPassage)getOfficial('/voice-rehearsal/',{signal:controller.signal})
      .then(data=>{if(!controller.signal.aborted)setPassage(data.passage)})
      .catch(()=>{if(!controller.signal.aborted)setFailure('The verified rehearsal passage could not be opened. Return to the competition list and try again.')})
    return()=>{available.current=false;controller.abort()}
  },[initialPassage])
  useEffect(()=>{
    if(tracking.mode!=='automatic')return
    const timer=setInterval(()=>{
      const next=expireRehearsalTracking(latest.current)
      if(next!==latest.current){latest.current=next;setTracking(next)}
    },1000)
    return()=>clearInterval(timer)
  },[tracking.mode])
  useLayoutEffect(()=>{
    if(passage&&onTrackingChange)onTrackingChange(publicRehearsalTracking(tracking))
  },[passage,tracking,onTrackingChange])
  function reset(){
    const next={...initialRehearsalTracking(),revision:latest.current.revision+1}
    latest.current=next;setTracking(next);setRehearsalGeneration(value=>value+1)
  }
  // Deliberately do not call postOfficial or accept an event ID. All control
  // actions are local, and a late recognition callback cannot write anywhere.
  async function act(name,detail){
    if(name!=='track_position'||!available.current||!passage)return false
    const count=passage.lines.reduce((sum,row)=>sum+row.length,0)
    const next=applyRehearsalTracking(latest.current,detail,count)
    latest.current=next.state;setTracking(next.state)
    return next.ok
  }
  const game=passage&&{
    id:'voice-rehearsal-'+rehearsalGeneration,current_id:REHEARSAL_ENTRY,slot:0,
    current:{name:passage.start+' – '+passage.end+' · Private rehearsal'},phase:'reciting',question_scoring:true,
    automatic_tracking_enabled:true,rehearsal:true,question_number:1,question_total:1,
    passage,tracking:publicRehearsalTracking(tracking)
  }
  return <section className="cc-card qr-desk" aria-label="Private microphone rehearsal">
    <div className="qr-rehearsal-heading"><div><h2>Microphone rehearsal</h2>
      <p>Private practice on this device. No contestants, official competition sessions, scores or official projector are connected.</p></div>
      <button type="button" className="cc-button" onClick={onClose}>Close rehearsal</button></div>
    {failure&&<p role="alert">{failure}</p>}
    {!game&&!failure&&<p role="status">Opening verified rehearsal passage…</p>}
    {game&&<>
      <TrackingControls key={game.id} game={game} action={act} busy={false} connected={true} onTrackingDiagnostic={onTrackingDiagnostic} getLocalTracking={()=>publicRehearsalTracking(latest.current)}/>
      <Passage game={game} selectedIndex={null} follow={!game.tracking.paused?position=>act('track_position',{
        entry:REHEARSAL_ENTRY,slot:0,tracking_revision:game.tracking.revision,mode:'move',position
      }):undefined}/>
      <button type="button" className="cc-button" onClick={reset}>Reset rehearsal position</button>
      <p>Compare the highlighted word and āyah with what you recite. Pause, repeat or switch to manual when recognition is uncertain. Closing or resetting stops the microphone.</p>
    </>}
  </section>
}
