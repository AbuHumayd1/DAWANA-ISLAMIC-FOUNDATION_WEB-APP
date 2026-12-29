import { useEffect, useRef, useState } from 'react'
import './recitation.css'
import {EarnedDesk,GradingMode,ReadingControls} from './EarnedDesk'
import { findEligibleCampers, toggleMemorisedJuz, validMemorisedSelection } from '../../services/hifzRegistration.js'
import {AutomaticTracking,ParticipantMicPreflight} from './RecitationTracking'

export function OpenRegistration({roster,create,busy}){
  const [name,setName]=useState('Qur’an Competition')
  return <section className="cc-card">
    <h2>Camper sign-up</h2>
    <p>Campers choose their ajzā’ in the Camper Portal. Sign-up closes when you start the first recitation.</p>
    <p>No judges are needed to open registration. Configure one or more judges before starting the first recitation.</p>
    <details><summary>Competition details</summary>
      <label className="cc-field">Name<input value={name} onChange={e=>setName(e.target.value)}/></label>
      <p>1 juz · 4 × 10 lines<br/>2 or 3 ajzā’ · 6 × 15 lines</p>
      <p>Memorisation 60 · Accuracy 20 · Tajweed 10 · Fluency 10</p>
    </details>
    <button className="cc-primary" disabled={busy||!name.trim()} onClick={()=>create({kind:'quran',guided:true,live_hifz:true,earned:true,private_projection:true,name,judge_ids:[]})}>Open camper sign-up</button>
  </section>
}

export function Passage({game,follow,selectedIndex=game.cursor,publicView=false,containedTracking=false}){
  const p=game.passage
  const activeWord=useRef(null)
  const readingPane=useRef(null)
  const position=game.tracking?.position
  useEffect(()=>{
    if(game.tracking?.paused||position==null)return
    const word=activeWord.current
    if(containedTracking){
      // Live tracking should scroll the Mushaf, not the whole judging desk.
      // Moving the document could otherwise displace a deduction during a tap.
      const pane=readingPane.current
      if(!word||!pane)return
      const box=pane.getBoundingClientRect(), target=word.getBoundingClientRect()
      const margin=12
      if(target.top<box.top+margin) pane.scrollTop+=target.top-box.top-margin
      else if(target.bottom>box.bottom-margin) pane.scrollTop+=target.bottom-box.bottom+margin
    } else word?.scrollIntoView?.({block:'nearest',inline:'nearest'})
  },[game.id,game.current_id,game.slot,game.question_number,position,game.tracking?.paused,containedTracking])
  if(!p)return null
  const words=p.lines.map((row,n)=>{
    const offset=p.lines.slice(0,n).reduce((sum,prior)=>sum+prior.length,0)
    return row.map((text,j)=>({text,index:offset+j}))
  })
  const start=0
  const ayah=position==null?null:p.ayah_starts?.findLast(([offset])=>offset<=position)?.[1]
  return <section ref={readingPane} className={'qr-passage'+(follow?' qr-operate':'')+(containedTracking?' qr-contained-reading':'')}>
    <small>{game.current?.name}{publicView&&game.current?.category?' · '+game.current.category:''} · Question {game.question_number ?? game.slot+1}{(game.question_total??game.count)?' of '+(game.question_total??game.count):''}{!publicView&&' · '+p.start+' – '+p.end}{ayah&&' · Āyah '+ayah}</small>
    <div dir="rtl" lang="ar">{words.slice(start).map((row,n)=><div key={start+n}>{row.map(({text,index})=>{
      const cls=(!publicView&&game.errors?.includes(index)?'qr-error ':'')+(index===position?'qr-current ':'')+(!publicView&&follow&&index===selectedIndex?'qr-selected':'')
      return follow?<button ref={index===position?activeWord:undefined} type="button" key={index} data-word-index={index} className={cls} aria-pressed={index===selectedIndex} onClick={()=>follow(index)}>{text}</button>:<span ref={index===position?activeWord:undefined} key={index} data-word-index={index} className={cls}>{text} </span>
    })}</div>)}</div>
    <small>{game.closed?'Question complete':!publicView&&game.errors?.length?'Underlined words show confirmed corrections':'Ḥafṣ · Madinah layout'}</small>
  </section>
}

export function TrackingControls({game,action,busy,selectedWord,connected=true,onTrackingDiagnostic,getLocalTracking,allowVoice=game.rehearsal===true&&Boolean(getLocalTracking),manualStopRef}){
  const localManualStop=useRef(()=>{})
  const manualStop=manualStopRef||localManualStop
  if(!game.tracking||game.closed)return null
  const {position,paused,revision}=game.tracking
  const last=game.passage.lines.reduce((sum,row)=>sum+row.length,0)-1
  const send=(mode,next)=>{
    manualStop.current()
    return action('track_position',{entry:game.current_id,slot:game.slot,
      tracking_revision:revision,mode,...(next!=null?{position:next}:{})})
  }
  return <div className="qr-tracking-panel">
    <div className="qr-tracking cc-actions" aria-label="Manual recitation tracking">
      <small>Reading position · {paused?'Paused':game.tracking.mode==='automatic'?'Automatic':'Manual'}</small>
      <button className="cc-button" type="button" disabled={busy||paused||position===0} onClick={()=>send('move',position-1)}>Previous word</button>
      <button className="cc-button" type="button" disabled={busy||paused||position===last} onClick={()=>send('move',position+1)}>Next word</button>
      {selectedWord!=null&&<button className="cc-button" type="button" disabled={busy||paused} onClick={()=>send('move',selectedWord)}>Move reading position here</button>}
      <button className="cc-button" type="button" disabled={busy} onClick={()=>send(paused?'resume':'pause')}>{paused?'Resume tracking':'Pause tracking'}</button>
    </div>
    {allowVoice&&game.question_scoring&&game.automatic_tracking_enabled===true&&<AutomaticTracking game={game} action={action} busy={busy} connected={connected} manualStop={manualStop} onTrackingDiagnostic={onTrackingDiagnostic} getLocalTracking={getLocalTracking}/>}
  </div>
}


export function VoiceTrackingPermission({game,action,busy=false}){
  if(!game.question_scoring||!['ready','reciting'].includes(game.phase))return null
  const enabled=game.automatic_tracking_enabled===true
  return <div className="qr-voice-permission">
    <small>{game.rehearsal?'Sample':'Official'} automatic tracking · {enabled?'Enabled':'Off (manual)'}</small>
    <button type="button" className="cc-button" disabled={busy} onClick={()=>action('configure_auto_tracking',{enabled:!enabled})}>
      {enabled?'Disable automatic tracking':'Enable automatic tracking'}
    </button>
    {game.phase==='ready'&&<ParticipantMicPreflight/>}
    <p>Enable only after a successful private microphone rehearsal. Disabling stops all automatic writers; private judging, the projector and manual tracking continue.</p>
  </div>
}


const CATEGORY_LABELS = ['One Juz’ — جزء واحد', 'Two Juz’ — جزآن', 'Three Juz’ — ثلاثة أجزاء']

function categoryExport(category, rows){
  // Prefix spreadsheet formula characters, including after leading whitespace.
  const cell = value => {
    const str = String(value ?? '')
    return '"' + (/^[\s]*[=+@-]/.test(str) || /^[\t\r\n]/.test(str) ? "'"+str : str).replaceAll('"','""') + '"'
  }
  const lines = [['Participant number','Full name','House','Camp Class','Category','Status'], ...rows.map(e=>[
    e.participant_number,e.name,e.house_name,e.class_name,category,e.status,
  ])].map(row=>row.map(cell).join(',')).join('\r\n')
  const url=URL.createObjectURL(new Blob(['\uFEFF',lines],{type:'text/csv;charset=utf-8'}))
  const link=document.createElement('a')
  link.href=url
  link.download='hifz-category-'+category.replace(/[^a-z0-9]+/gi,'-')+'.csv'
  link.click()
  setTimeout(()=>URL.revokeObjectURL(url),1000)
}

export function ContestantManagement({game:g,roster,action,busy}){
  const [search,setSearch]=useState('')
  const [house,setHouse]=useState('')
  const [campClass,setCampClass]=useState('')
  const [category,setCategory]=useState('')
  const [editing,setEditing]=useState(false)
  const [camper,setCamper]=useState('')
  const [parts,setParts]=useState([])
  const [partCount,setPartCount]=useState(1)
  const [eligibleSearch,setEligibleSearch]=useState('')
  const [saved,setSaved]=useState('')
  const categories=g.categories??[]
  const campers=roster?.campers??[]
  const entries=(g.entries??[]).map(entry=>{
    const info=campers.find(c=>c.id===entry.id)??{}
    const completed=g.judges>0&&(g.scored?.[entry.id]??0)>=g.judges
    const status=completed?'Completed':g.completed_turns?.includes(entry.id)?'Awaiting marks':g.absent?.includes(entry.id)?'Absent':g.current_id===entry.id?'Currently competing':g.phase==='ready'?'Registered':'Awaiting turn'
    return {...info,...entry,status}
  })
  const matchesText=(entry,value)=>[entry.name,entry.participant_number].some(field=>String(field??'').toLocaleLowerCase().includes(value.trim().toLocaleLowerCase()))
  const allGroups=[...categories,'Unassigned']
  const groups=allGroups.map((key,index)=>({key,label:CATEGORY_LABELS[index]&&index<categories.length?CATEGORY_LABELS[index]:key,
    rows:entries.filter(entry=>key==='Unassigned'?!categories.includes(entry.category):entry.category===key)}))
  const filtered=rows=>rows.filter(entry=>matchesText(entry,search)&&(!house||String(entry.house)===house)&&(!campClass||String(entry.academic_class)===campClass))
  const ready=g.phase==='ready'&&!g.paused&&!g.rehearsal
  const active=entries.some(entry=>entry.status==='Currently competing')
  const selectCamper=id=>{
    const existing=entries.find(entry=>entry.id===id)
    const assigned=(existing?.parts??[]).map(Number)
    setCamper(id);setParts(assigned);setPartCount(assigned.length||1);setEditing(true);setSaved('')
  }
  const registeredIds=new Set(entries.map(entry=>entry.id))
  const eligible=findEligibleCampers(campers,registeredIds,eligibleSearch)
  const selected=campers.find(c=>c.id===camper)
  const resetSelection=()=>{setCamper('');setParts([]);setPartCount(1);setEligibleSearch('')}
  const cancelRegistration=()=>{setEditing(false);resetSelection()}
  const chooseCount=count=>{setPartCount(count);setParts(previous=>previous.slice(0,count))}
  const togglePart=part=>setParts(previous=>toggleMemorisedJuz(previous,part,partCount))
  const beginRegistration=()=>{cancelRegistration();setSaved('');setEditing(true)}
  const houseOptions=[...new Map(campers.filter(c=>c.house!=null).map(c=>[c.house,c.house_name])).entries()]
  return <section className="qr-roster" aria-label="Contestant management">
    <div className="qr-roster-head"><h2>Registered contestants</h2>
      {ready&&g.guided&&!editing&&<button type="button" className="cc-primary" disabled={busy} onClick={beginRegistration}>Register camper</button>}
    </div>
    {saved&&<p role="status" className="qr-registration-status">{saved}</p>}
    <div className="qr-roster-totals"><div><strong>{entries.length}</strong><small>Total registered</small></div>
      {groups.filter(group=>group.key!=='Unassigned'||group.rows.length).map(group=><div key={group.key}><strong>{group.rows.length}</strong><small>{group.label}</small></div>)}
    </div>
    {ready&&g.guided&&editing&&<form className="qr-roster-form qr-registration-form" aria-label="Register camper" onSubmit={async event=>{
      event.preventDefault()
      const name=selected?.name
      if(!selected||!validMemorisedSelection(parts,partCount)||busy)return
      const alreadyRegistered=registeredIds.has(camper)
      if(await action('save_contestant',{entry:camper,parts})){
        setSaved(name+(alreadyRegistered?' · Category updated':' · Registered'))
        if(alreadyRegistered)cancelRegistration()
        else resetSelection()
      }
    }}>
      <div className="qr-roster-head"><h3>{registeredIds.has(camper)?'Edit category':'Register camper'}</h3>
        <button type="button" className="cc-button" disabled={busy} onClick={cancelRegistration}>Cancel</button>
      </div>
      {selected?<div className="qr-roster-head qr-registration-selection">
        <div className="qr-roster-identity"><strong>{selected.name}</strong>
          <small>{[selected.house_name,selected.class_name].filter(Boolean).join(' · ')}</small>
          <small className="qr-registrant-number">{selected.participant_number}</small></div>
        <button type="button" className="cc-button" disabled={busy} onClick={resetSelection}>Change camper</button>
      </div>:<>
        <label className="cc-field"><span>Find a camper</span><input autoFocus type="search" value={eligibleSearch} disabled={busy} onChange={event=>setEligibleSearch(event.target.value)} placeholder="Name or participant number"/></label>
        {eligibleSearch.trim()&&<div className="qr-registration-results" role="group" aria-label="Eligible campers">
          {!eligible.length&&<p role="status">No matching unregistered campers.</p>}
          {eligible.slice(0,8).map(candidate=><button key={candidate.id} type="button" className="cc-button qr-registration-candidate" disabled={busy}
            onClick={()=>selectCamper(candidate.id)}><span className="qr-candidate-details">
            <strong>{candidate.name}</strong>
            <small>{[candidate.house_name,candidate.class_name].filter(Boolean).join(' · ')}</small>
            <small className="qr-registrant-number">{candidate.participant_number}</small></span>
            <span className="qr-candidate-arrow" aria-hidden="true">›</span></button>)}
          {eligible.length>8&&<small>{eligible.length} matches · refine your search.</small>}
        </div>}
      </>}
      {selected&&<fieldset disabled={busy} className="qr-registration-parts">
        <legend>Category</legend>
        <div className="qr-registration-categories" role="group" aria-label="Memorisation category">
          {[1,2,3].map(count=><button type="button" key={count} className="cc-button qr-registration-choice" aria-pressed={partCount===count} onClick={()=>chooseCount(count)}>{count===1?'One Juz’':count===2?'Two Ajzā’':'Three Ajzā’'}</button>)}
        </div>
        <div className="qr-roster-head qr-juz-label"><strong>Memorised ajzā’</strong><small>{parts.length} of {partCount} selected</small></div>
        <div className="qr-registration-juz" role="group" aria-label="Memorised Juz numbers">
          {Array.from({length:30},(_,n)=>n+1).map(value=><button type="button" key={value} className="cc-button qr-registration-choice" aria-label={'Juz '+value}
            aria-pressed={parts.includes(value)} disabled={busy||(partCount>1&&!parts.includes(value)&&parts.length>=partCount)} onClick={()=>togglePart(value)}>{value}</button>)}
        </div>
        <button className="cc-primary qr-registration-save" disabled={busy||!validMemorisedSelection(parts,partCount)}>{busy?'Saving…':registeredIds.has(camper)?'Save category':'Register camper'}</button>
      </fieldset>}
    </form>}
    <div className="cc-fields qr-roster-filters">
      <label className="cc-field">Search contestants<input type="search" value={search} onChange={event=>setSearch(event.target.value)} placeholder="Name or participant number"/></label>
      <label className="cc-field">Category<select value={category} onChange={event=>setCategory(event.target.value)}><option value="">All categories</option>{groups.map(group=><option key={group.key} value={group.key}>{group.label}</option>)}</select></label>
      <label className="cc-field">House<select value={house} onChange={event=>setHouse(event.target.value)}><option value="">All houses</option>{houseOptions.map(([id,name])=><option key={id} value={id}>{name}</option>)}</select></label>
      <label className="cc-field">Camp Class<select value={campClass} onChange={event=>setCampClass(event.target.value)}><option value="">All classes</option>{(roster?.classes??[]).map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
    </div>
    {groups.filter(group=>!category||category===group.key).map(group=><details open key={group.key}>
      <summary>{group.label} · {group.rows.length}</summary>
      {group.rows.length>0&&<button type="button" className="cc-button" onClick={()=>categoryExport(group.key,group.rows)}>Export category CSV</button>}
      {!filtered(group.rows).length&&<p>No matching contestants.</p>}
      {filtered(group.rows).map(entry=><div key={entry.id} className="qr-row">
        <div className="qr-roster-identity"><strong>{entry.name}</strong><small>{entry.participant_number||'Participant number not issued'} · {entry.house_name||'House not assigned'} · {entry.class_name||'Class not assigned'}</small>
        <small>{entry.status}{entry.parts?.length?' · Juz '+entry.parts.join(', '):''}</small></div>
        <div className="cc-actions">
          {ready&&g.guided&&<button type="button" className="cc-button" disabled={busy||!campers.some(c=>c.id===entry.id)} onClick={()=>selectCamper(entry.id)}>Edit category</button>}
          {entry.status==='Absent'?<button className="cc-button" disabled={busy||g.paused||g.phase==='finished'} onClick={()=>action('restore',{entry:entry.id})}>Restore</button>:
            ['Registered','Awaiting turn'].includes(entry.status)&&group.key!=='Unassigned'&&<button className="cc-primary" disabled={busy||active||g.paused||g.phase==='finished'||(!g.rehearsal&&g.question_scoring&&!g.judges)} onClick={()=>{
              if(!g.registration||window.confirm('Close camper sign-up and start '+entry.name+'’s recitation?'))action('call',{entry:entry.id})
            }}>Start recitation</button>}
        </div>
      </div>)}
    </details>)}
  </section>
}

export function RecitationDesk({game:g,host,action,busy,roster,connected=true,markFeedback}){
  const [practiceParts,setPracticeParts] = useState(()=>g.entries?.[0]?.parts||[30])
  const [selectedWord,setSelectedWord] = useState(null)
  const manualStop=useRef(()=>{})
  if(!g.guided)return null
  if(g.paused||g.phase==='finished')return host&&!g.rehearsal?<section className="cc-card qr-desk"><VoiceTrackingPermission game={g} action={action} busy={busy}/><ContestantManagement game={g} roster={roster} action={action} busy={busy}/></section>:null
  const id=g.current_id
  const scored=g.scored?.[id]||0
  const finished=g.judges>0&&scored===g.judges
  const send=(name,data={})=>{if(name==='track_position'&&data.mode==='move')manualStop.current();return action(name,{entry:id,...data})}
  const pick=host&&id&&!finished&&!g.ready_to_mark&&(!g.passage||g.closed)&&!g.question_scoring
  const legacyMarking=!g.question_scoring&&!host&&g.can_judge&&g.passage&&!g.my_marks?.[id]
  const passageKey = JSON.stringify([g.id,id,g.slot,g.passage?.start,g.passage?.end])
  const cursor = selectedWord?.passageKey === passageKey ? selectedWord.index : g.cursor
  return <section className="cc-card qr-desk">
    {host&&<VoiceTrackingPermission game={g} action={action} busy={busy}/>}
    {host&&g.rehearsal&&g.phase==='ready'&&<details><summary>Change sample contestant’s ajzā’</summary><form onSubmit={event=>{
      event.preventDefault()
      action('rehearsal_register',{parts:practiceParts})
    }}>
      <p>Select one, two or three ajzā’.</p>
      <div className="cc-actions">{(g.live_practice?Array.from({length:30},(_,i)=>i+1):[1,2,30]).map(part=><button type="button" className={practiceParts.includes(part)?"cc-primary":"cc-button"} key={part} aria-pressed={practiceParts.includes(part)} disabled={busy||(!practiceParts.includes(part)&&practiceParts.length===3)} onClick={()=>setPracticeParts(previous=>toggleMemorisedJuz(previous,part,3))}>{part}</button>)}</div>
      <button className="cc-button" disabled={busy||!validMemorisedSelection(practiceParts,practiceParts.length)}>Update selection</button>
    </form></details>}
    {host&&!g.rehearsal&&!id&&g.phase==='ready'&&<div className="cc-actions"><strong>{g.entries.length} registered</strong>
      <button className="cc-button" disabled={busy} onClick={()=>action('registration',{open:!g.registration})}>{g.registration?'Close registration':'Reopen registration'}</button></div>}
    {host&&!g.rehearsal&&g.phase==='ready'&&g.question_scoring&&!g.judges&&<p role="status">Assign one or more judges before starting recitation.</p>}
    {host&&!g.rehearsal&&(id&&!finished?<details><summary>Contestant queue</summary><ContestantManagement game={g} roster={roster} action={action} busy={busy}/></details>:<ContestantManagement game={g} roster={roster} action={action} busy={busy}/>)}
    {host&&g.rehearsal&&(!id||finished)&&g.entries.map(e=><div className="qr-row" key={e.id}><span>{e.name} · Juz {e.parts.join(', ')}</span>
      {g.absent?.includes(e.id)?<button className="cc-button" disabled={busy} onClick={()=>action('restore',{entry:e.id})}>Absent · Restore</button>:g.judges>0&&g.scored[e.id]===g.judges?<strong>Scored</strong>:<button className="cc-primary" disabled={busy} onClick={()=>action('call',{entry:e.id})}>Start recitation</button>}</div>)}
    {g.earned&&<>
      {host&&g.phase!=='finished'&&<GradingMode game={g} busy={busy} action={action}/>}
      <ReadingControls game={g} host={host} busy={busy} action={action}/>
      {!host&&<>
        {g.passage&&<Passage game={g} selectedIndex={null} containedTracking/>}
        <EarnedDesk game={g} busy={busy} connected={connected} action={action}/>
      </>}
    </>}
    {id&&!finished&&<><h2>{g.current?.name}</h2>
      {host&&g.question_scoring&&<>
        <QuestionProgress game={g} roster={roster} busy={busy} send={send}/>
        {g.passage&&<><TrackingControls game={g} action={action} busy={busy} connected={connected} allowVoice={host} manualStopRef={manualStop}/><Passage game={g}
          follow={!g.closed&&!g.tracking?.paused&&g.tracking&&!busy?position=>send('track_position',{slot:g.slot,mode:'move',position,tracking_revision:g.tracking.revision}):undefined}
          selectedIndex={null}/></>}

      </>}
      {!host&&!g.earned&&g.question_scoring&&g.passage&&<QuestionMarking game={g} action={action} busy={busy} connected={connected} feedback={markFeedback}/>}
      {!host&&g.question_scoring&&!g.passage&&<p role="status">Waiting for the host to open the first question.</p>}
      {!host&&g.my_assessment&&<AssessmentReview game={g} action={action} busy={busy}/>}
      {host&&!g.question_scoring&&g.passage&&!g.closed&&<>
        <TrackingControls game={g} action={action} busy={busy} connected={connected}/>
        <Passage game={g} selectedIndex={null} follow={g.tracking&&!g.tracking.paused&&!busy?position=>send('track_position',{slot:g.slot,mode:'move',position,tracking_revision:g.tracking.revision}):undefined}/>
      </>}
      {pick&&<><p>Ask the contestant to choose a number.</p><div className="cc-actions">{Array.from({length:g.count},(_,slot)=>
        <button className="cc-primary" key={slot} disabled={busy||g.used.includes(slot)} onClick={()=>send('pick',{slot})}>{slot+1}</button>)}</div></>}
      {(pick||host&&g.question_scoring&&!g.passage&&g.selected_slot==null)&&!g.early_finished&&!g.used?.length&&<button className="cc-button" disabled={busy} onClick={()=>send('absent')}>Mark absent</button>}
      {legacyMarking&&<div className="qr-judging-workspace">
        <div className="qr-sticky"><strong>Question {g.slot+1} of {g.count}</strong><div className="qr-counts">
          <span><b>{g.interventions}/3</b> judge interventions</span>
          <span><b>{g.self_corrections || 0}</b> self-corrections</span>
          <span><b>{g.question_marks}</b> marks left</span>
        </div>
          <div className="cc-actions">{!g.closed&&<>
            <button className="cc-button" disabled={busy} onClick={()=>send('self_correction',{cursor})}>Self-correction (−1)</button>
            <button className="cc-button qr-judge-correction" disabled={busy} onClick={()=>send('judge_correction',{cursor})}>Judge correction (−2)</button>
          </>}
          <button className="cc-button" disabled={busy||!g.can_undo} onClick={()=>send('undo')}>Undo</button>
          {!g.closed&&<button className="cc-primary" disabled={busy} onClick={()=>send('complete_question')}>Complete question</button>}</div>
        </div>
        {!g.closed&&<div className="qr-judging-passage">
          <p>Tap a word once to select it, then choose the correction.</p>
          {g.is_lead&&<TrackingControls game={g} busy={busy} action={action} connected={connected} selectedWord={selectedWord?.passageKey===passageKey?cursor:null}/>}
          <Passage key={passageKey} game={{...g,cursor}} follow={index=>setSelectedWord({passageKey,index})}/>
        </div>}
      </div>}
      {!g.question_scoring&&(g.ready_to_mark?<p>Memorisation {g.memory}/50 · {scored}/{g.judges} judges scored</p>:!pick&&!legacyMarking&&<p>{!g.passage||g.closed?'Waiting for the next number.':'The judges are following the recitation.'}</p>)}
    </>}
    <small>Ḥafṣ text and layout adapted from <a href="https://github.com/quran-ws/quran-text">quran-ws</a> · CC BY 4.0</small>
  </section>
}

// Host and participant selection are gated by the same authoritative fields.
// The roster is host-only; absence of names falls back to assigned seat labels.
export function QuestionProgress({game:g,roster,busy,send}) {
  const [bellSounded,setBellSounded]=useState(false)
  const ids=g.judge_ids||[]
  const used=g.used||[]
  const [seconds,setSeconds]=useState('')
  const selected=g.selected_slot
  const active=Boolean(g.passage&&!g.closed&&!g.early_finished)
  const final=Boolean(g.early_finished||g.closed&&used.length===g.count&&g.count>0&&(g.earned||(g.question_submissions??0)===g.judges))
  const available=!g.early_finished&&!active&&selected==null&&g.can_select!==false
  const saved=final?(g.assessment_submissions||[]):(g.judge_submissions||[])
  const waiting=ids.map((id,index)=>({
    name:g.judge_slots?.[id]||roster?.judges?.find(judge=>String(judge.id)===String(id))?.name||'Judge '+(index+1),
    done:saved.some(judge=>String(judge)===String(id)),
    id,
  }))
  return <section className="qr-question-progress" aria-label="Question progress">
    <div className="qr-progress-heading"><strong>{g.early_finished?'Recitation ended early':active?'Recitation in progress':selected!=null?'Question selected':final?'Recitation complete':'Question selection'}</strong>
      <small>{g.answered_count??(used.length-Number(active))} / {g.count} answered</small></div>
    <div className="qr-question-grid" aria-label="Question numbers">{Array.from({length:g.count},(_,slot)=>{
      const status=selected===slot?'selected':used.includes(slot)?active&&g.slot===slot?'open':'completed':g.early_finished?'skipped':'available'
      return <button type="button" className="cc-button" key={slot} aria-label={'Question '+(slot+1)+', '+status} data-status={status}
        disabled={busy||!available||status!=='available'} onClick={()=>send('select_question',{slot})}>{slot+1}<small>{status==='available'?'Available':status==='completed'?'Done':status==='open'?'Open':status==='skipped'?'Not used':'Selected'}</small></button>
    })}</div>
    {active?<div className="cc-actions">
      <button type="button" className="cc-button" onClick={()=>{ringBell();setBellSounded(true)}}>Signal bell</button>
      <button type="button" className="cc-primary" disabled={busy} onClick={()=>send('finish_passage',{slot:g.slot,revision:g.round_id})}>Finish passage</button>
      {bellSounded&&<span className="cc-sr-only" role="status">Signal bell sounded.</span>}
    </div>:selected!=null&&!g.early_finished?<form onSubmit={e=>{
        e.preventDefault()
        send('open_selected',{slot:selected,...(seconds!==''?{seconds:Number(seconds)}:{})})
        setSeconds('')
      }}>
        {g.earned&&<label className="cc-field">This passage only · seconds (0 for untimed)
          <input type="number" min="0" max="7200" value={seconds} placeholder={String(g.timing.seconds??'By length')} onChange={e=>setSeconds(e.target.value)}/></label>}
        <button type="submit" className="cc-primary" disabled={busy}>Open question {selected+1}</button></form>:
      !final&&available?<p role="status">Contestant may choose an available number.</p>:null}
    {!active&&g.passage&&selected==null&&(!available||final)&&<p role="status">{final?'Waiting for final assessments.':'Waiting for judges to save this question.'}</p>}
    {g.passage&&waiting.length>0&&<div className="qr-judge-progress" aria-label={final?'Final assessment status':'Question save status'}>
      {waiting.map(judge=><span key={judge.id}><b>{judge.name}</b><small data-saved={judge.done}>{judge.done?'Saved':final?'Final pending':'Save pending'}</small></span>)}
    </div>}
    {g.can_finish_early===true&&!g.early_finished&&<button type="button" className="cc-button" disabled={busy} onClick={()=>{
      if(window.confirm('End after '+g.answered_count+' of '+g.count+' questions? Only answered questions count. Judges must submit their final assessments.'))send('finish_contestant_early')
    }}>Finish contestant early</button>}
  </section>
}

export function AssessmentReview({game,action,busy}) {
  return <section className="cc-card qr-assessment-review">
    <h2>Final assessment</h2>
    {game.early_finished&&<p>Based on {game.answered_count} answered questions. Memorisation converted to /50.</p>}
    <div className="qr-scores">{Object.entries(game.my_assessment).map(([name,points])=><div key={name}><span>{name}</span><strong>{Number(points.toFixed(2))}</strong></div>)}</div>
    <p>Total: {Number(Object.values(game.my_assessment).reduce((a,b)=>a+b,0).toFixed(2))} / 100</p>
    <details><summary>Review saved questions ({game.my_review?.length||0})</summary>
      {(game.my_review||[]).map(({number,...marks})=><p key={number}>Question {number} · {Object.entries(marks).map(([name,value])=>name+' '+Number(value.toFixed(2))).join(' · ')}</p>)}
    </details>
    {game.my_assessment_submitted?<p role="status">✓ Assessment submitted privately to the host.</p>:
      <button className="cc-primary" disabled={busy} onClick={()=>action('submit_assessment',{entry:game.current_id})}>Submit Assessment to Host</button>}
  </section>
}

export function MarkForm({game,action,busy=false}) {
  const entry=game.entries?.find(e=>e.id===game.current_id)
  const [marks,setMarks]=useState({})
  useEffect(()=>setMarks({}),[entry?.id])
  if(game.question_scoring||(game.guided&&(!game.ready_to_mark||game.paused))||!entry||game.phase!=='reciting'||!game.can_judge)return null
  const existing=game.my_marks?.[entry.id]
  return <section className="cc-card"><h2>Marks for {entry.name}</h2>{game.guided?<p>Check stops and starts, iẓhār, idghām, iqlāb, ikhfā’, articulation and qalqalah. Memorisation is calculated separately.</p>:<p>{entry.prompt}</p>}
    {existing?<p>✓ Your marks are saved.</p>:<form onSubmit={e=>{e.preventDefault();action('judge',{entry:entry.id,marks:Object.fromEntries(Object.entries(marks).map(([key,value])=>[key,Number(value)]))})}}>
      {Object.entries(game.criteria).map(([k,v])=><label className="cc-field" key={k}>{k} / {v}<input required type="number" min={0} max={v} value={marks[k]??''} onChange={e=>setMarks(m=>({...m,[k]:e.target.value}))}/></label>)}
      <button type="submit" className="cc-primary" disabled={busy}>Save marks</button>
    </form>}</section>
}

const questionMarks = [
  ['hesitation','Hesitation',0.5], ['self_correction','Self-correction',1], ['judge_correction','Judge correction',2],
  ['minor_tajweed','Minor Tajweed error',1], ['major_tajweed','Major Tajweed error',2],
]
function ringBell() {
  const AudioContext = window.AudioContext || window.webkitAudioContext
  if (!AudioContext) return
  const audio = new AudioContext()
  const tone = audio.createOscillator(), volume = audio.createGain()
  tone.frequency.value=900; volume.gain.value=.08
  volume.gain.exponentialRampToValueAtTime(.001,audio.currentTime+.25)
  tone.connect(volume); volume.connect(audio.destination)
  tone.onended=()=>audio.close()
  tone.start(); tone.stop(audio.currentTime+.26)
}
// The judge always initiates the action. A confirmed manual selection takes
// precedence over the shared reading position; the initial/unmoved or paused
// tracker is deliberately not treated as evidence of a word.
export function judgingWord(game, selected = null) {
  const words = game.passage?.lines?.flat() ?? []
  const valid = n => Number.isInteger(n) && n >= 0 && n < words.length
  if (valid(selected)) return { index:selected, text:words[selected], selected:true }
  const position = game.tracking?.position
  if (!game.tracking?.paused && game.tracking?.revision > 0 && valid(position))
    return { index:position, text:words[position], selected:false }
  return null
}
function QuestionMarking({game,action,busy,connected,feedback}) {
  const [selection,setSelection] = useState(null)
  const [voice,setVoice] = useState(null)
  const [sounded,setSounded] = useState(false)
  const [repeat,setRepeat] = useState(null)
  const key = game.current_id+':'+game.slot
  const mark = game.my_question || {}
  const details = {entry:game.current_id,slot:game.slot}
  const selected = selection?.key===key ? selection.cursor : null
  const target = judgingWord(game, selected)
  const word = target?.index ?? null
  const sameWord = repeat?.key===key && repeat?.cursor===word
  const undoId = mark.undo_action_id
  const independent=game.private_scoring===true
  const lead=independent&&game.is_lead
  const occurrence=sameWord?Number(repeat.number):1
  const validOccurrence=Number.isInteger(occurrence)&&occurrence>=(sameWord?2:1)&&occurrence<=20
  const memoryKinds=['self_correction','judge_correction']
  const maxima={Memorisation:50/(game.count||1),Tajweed:30,Fluency:10,Voice:10}
  function record(kind,official=false) {
    const wordCorrection=memoryKinds.includes(kind)
    if (busy||game.closed||mark.submitted||wordCorrection&&(word==null||!validOccurrence)) return
    action(official?'official_intervention':'mark_question',{...details,kind,cursor:wordCorrection?word:selected??undefined,
      ...(wordCorrection?{occurrence,generation:mark.generation??0}:{}),action_id:crypto.randomUUID()})
    setSelection(null);setRepeat(null)
  }
  function deduction([kind,label,value],official=false) {
    const wordCorrection=memoryKinds.includes(kind)
    return <button type="button" className="cc-button qr-deduct" disabled={busy||wordCorrection&&(word==null||!validOccurrence)}
      key={kind} onClick={()=>record(kind,official)}>{official?'Official '+label.toLowerCase():label} (−{game.deductions?.[kind]??value})</button>
  }
  function bell() {ringBell();setSounded(true)}
  const voiceValue=voice?.key===key?voice.value:''
  return <div className="qr-judging-workspace qr-simple-judging">
    <div className="qr-sticky">
      <div className="qr-marking-heading"><strong>Question {game.slot+1} of {game.count}</strong><small>{game.question_submissions??0}/{game.judges} saved</small></div>
      <p className="qr-interventions">{independent?'Official interventions':'Judge-corrected mistakes'} {game.interventions??0} of 3</p>
      <h3>{independent?'Private assessment':'Your marks'}</h3>
      <div className="qr-scores">{Object.entries({...mark.scores,...(mark.voice==null?{}:{Voice:mark.voice})}).map(([name,points])=><div key={name}><span>{name}</span><strong>{Number(points.toFixed(2))}<small> / {Number(maxima[name]?.toFixed(2))}</small></strong></div>)}</div>
      {feedback&&<p role="status" className="qr-save-feedback">{feedback}</p>}
      <small className="qr-save-feedback">{(mark.actions?.length||0)+(lead?mark.official_actions?.length||0:0)} deductions saved</small>
      {mark.submitted ? <p className="qr-mark-saved" role="status">✓ Your question marks are saved. {game.my_assessment?'Review your final assessment below.':game.early_finished?'Awaiting final assessment.':'Waiting for the next question.'}</p> : <>
        {!game.closed&&<>
          <div className="qr-deduction-guide" aria-label="Deduction guide">
            <strong>Deductions save with each tap.</strong>
            <dl>{questionMarks.map(([kind,label,value])=><div key={kind}><dt>{label}</dt><dd>−{game.deductions?.[kind]??value}</dd></div>)}</dl>
            {lead&&<small>Three official judge corrections end the passage.</small>}
          </div>
          <div className="qr-word-target" aria-label="Word to mark">
            {target?<><small>{target.selected?'Selected word':'Highlighted word'}</small><b lang="ar" dir="rtl">{target.text}</b>
              {target.selected&&<button className="cc-button" type="button" disabled={busy} onClick={()=>{setSelection(null);setRepeat(null)}}>Clear</button>}</>:<small>Tap the word to mark a correction.</small>}
          </div>
          {lead ? <section className="qr-official-controls" aria-label="Official intervention">
            <h3>Official corrections</h3>
            <div className="qr-mark-buttons">{questionMarks.filter(([kind])=>memoryKinds.includes(kind)).map(mark=>deduction(mark,true))}</div>
          </section> : <div className="qr-mark-buttons" aria-label="Memorisation corrections">{questionMarks.filter(([kind])=>memoryKinds.includes(kind)).map(mark=>deduction(mark))}</div>}
          <h3>Personal deductions</h3>
          <div className="qr-mark-buttons">{questionMarks.filter(([kind])=>!memoryKinds.includes(kind)).map(mark=>deduction(mark))}</div>
          {lead&&<details className="qr-mark-extra"><summary>Private memorisation correction</summary>
            <small>Only your marks change.</small>
            <div className="qr-mark-buttons">{questionMarks.filter(([kind])=>memoryKinds.includes(kind)).map(mark=>deduction(mark))}</div>
          </details>}
          {selected!=null&&<details className="qr-mark-extra" key={key+':'+word}><summary>Separate mistake on this word</summary>
            <label className="cc-field">Occurrence (2–20)<input type="number" min="2" max="20" step="1"
              value={sameWord?repeat.number:''} onChange={e=>setRepeat(e.target.value?{key,cursor:word,number:e.target.value}:null)}/></label>
            <small>Use only for a new mistake on the same word.</small>
          </details>}
          {(!independent||lead)&&<button type="button" className="cc-button qr-signal-button" onClick={bell}>Signal bell</button>}
          {sounded&&<span className="cc-sr-only" role="status">Signal bell sounded.</span>}
        </>}
        <div className="qr-mark-buttons qr-mark-undo">
          <button type="button" className="cc-button" disabled={busy||!undoId} onClick={()=>action('undo_question',{...details,action_id:undoId})}>{independent?'Undo private deduction':'Undo'}</button>
          {lead&&<button type="button" className="cc-button" disabled={busy||!mark.official_undo_action_id} onClick={()=>action('official_undo',{...details,action_id:mark.official_undo_action_id})}>Undo official intervention</button>}
        </div>
        {!game.closed&&(!independent||lead)&&<button type="button" className="cc-primary qr-mark-finish" disabled={busy} onClick={()=>action('complete_question',details)}>Finish passage</button>}
        {game.closed&&<form className="qr-voice-submit" onSubmit={e=>{e.preventDefault();if(voiceValue!=='')action('submit_question',{...details,voice:Number(voiceValue)})}}>
          <p><strong>Passage complete.</strong> Rate the contestant’s voice to save this question.</p>
          <label className="cc-field">Voice (0–10)<input value={voiceValue} onChange={e=>setVoice({key,value:e.target.value})} required type="number" min="0" max="10" step=".5" inputMode="decimal"/></label>
          <div className="qr-voice-choices" aria-label="Quick voice scores">{Array.from({length:11},(_,score)=><button type="button" className="cc-button" key={score} disabled={busy} aria-pressed={voiceValue!==''&&Number(voiceValue)===score} onClick={()=>setVoice({key,value:String(score)})}>{score}</button>)}</div>
          <button type="submit" disabled={busy||voiceValue===''} className="cc-primary">Save question marks</button>
        </form>}
        {!independent&&!game.closed&&<small>This passage uses shared memorisation marks.</small>}
        {independent&&!!mark.actions?.length&&<details className="qr-mark-extra"><summary>Your deduction history ({mark.actions.length})</summary><ul>{mark.actions.map((item,index)=><li key={item.id||index}>{String(item.kind||'deduction').replaceAll('_',' ')}{item.cursor!=null?' · word '+(item.cursor+1):''}</li>)}</ul></details>}
      </>}
    </div>
    <div className="qr-judging-passage">
      {game.is_lead&&game.tracking&&!game.closed&&<details className="qr-mark-extra"><summary>Reading position controls</summary><TrackingControls game={game} action={action} busy={busy} connected={connected} selectedWord={selected}/></details>}
      <Passage game={game} containedTracking selectedIndex={selected} follow={!game.closed&&!mark.submitted?index=>{setSelection({key,cursor:index});setRepeat(null)}:undefined}/>
    </div>
  </div>
}
