import {useState,useEffect,useCallback} from 'react'

export function RecitationClock({game:g}){
  const [now,set]=useState(Date.now)
  useEffect(()=>{
    if(!g.deadline)return
    const id=setInterval(()=>set(Date.now()),250)
    return ()=>clearInterval(id)
  },[g.deadline])
  if(!g.deadline&&!g.remaining)return null
  const seconds=Math.max(0,Math.ceil(g.remaining??(g.deadline-g.server_time-Math.max(0,now-(g.receivedAt??now))/1000)))
  return <strong role="timer">{Math.floor(seconds/60)}:{String(seconds%60).padStart(2,'0')} {g.paused?'Paused':!seconds?'Time up':seconds<=g.urgent?'Final seconds':seconds<=g.warning?'Time warning':''}</strong>
}

export function GradingMode({game:g,busy,action}){
  return <section className="qr-grading-mode">
    <strong>Grading mode</strong>
    <div className="cc-actions">{['manual','automatic'].map(mode=><button key={mode} type="button"
      className={(g.grading_mode||'automatic')===mode?'cc-primary':'cc-button'}
      aria-pressed={(g.grading_mode||'automatic')===mode}
      disabled={busy||!g.can_configure_grading} onClick={()=>action('configure_grading',{mode})}>
      {mode==='manual'?'Manual marks':'Automatic calculation'}</button>)}</div>
    <small>{g.can_configure_grading?'Applies to the next contestant.':'Change after this contestant finishes.'}</small>
  </section>
}

export function Timing({game:g,busy,action}){
  const [scope,target]=useState('session')
  const values=g.timers?.[scope]??{seconds:null,warning:30,urgent:10}
  return <details><summary>Recitation timing · {g.timing.seconds==null?'By length':g.timing.seconds?g.timing.seconds+' seconds':'Untimed'}</summary>
    <p>Applies to the next passage. A camper setting takes priority over category and session settings.</p>
    <label className="cc-field">Apply to<select value={scope} onChange={e=>target(e.target.value)}>
      <option value="session">Session</option>{g.categories.map(c=><option key={c}>{c}</option>)}
      {g.current_id&&<option value={g.current_id}>{g.current.name}</option>}
    </select></label>
    <form key={scope} onSubmit={e=>{
      e.preventDefault()
      const d=new FormData(e.currentTarget)
      action('set_recitation_time',{target:scope,seconds:d.get('seconds')===''?null:Number(d.get('seconds')),warning:Number(d.get('warning')),urgent:Number(d.get('urgent'))})
    }}>
      <p>Leave duration blank for 90 / 180 / 270 seconds by passage length. Enter 0 for untimed.</p>
      {['seconds','warning','urgent'].map(k=><label className="cc-field" key={k}>{({seconds:'Duration',warning:'First warning',urgent:'Final warning'})[k]} (seconds)
        <input name={k} type="number" min="0" max="7200" required={k!=='seconds'} defaultValue={values[k]??''}/></label>)}
      <button className="cc-primary" disabled={busy}>Save timing</button>
    </form>
  </details>
}

export function ReadingControls({game:g,host,action,busy}){
  if(!g.round_id||g.selected_slot!=null||g.early_finished)return null
  const send=name=>action(name,{entry:g.current_id,revision:g.round_id,control_version:g.control_version,confirmed:name==='restart_passage'})
  return <div className="cc-actions">
    <RecitationClock game={g}/>
    {(host||g.is_lead)&&<>
      {!g.closed&&<button className="cc-button" disabled={busy} onClick={()=>send('prompt_given')}>Judge intervened · {g.interventions}/3</button>}
      {g.interventions>0&&<button className="cc-button" disabled={busy} onClick={()=>send('undo_prompt')}>Undo intervention</button>}
      {!host&&!g.closed&&<button className="cc-button" disabled={busy} onClick={()=>send('end_reading')}>Finish passage</button>}
      {host&&g.closed&&<button className="cc-button" disabled={busy||g.interventions>=3} onClick={()=>send('reopen_passage')}>Reopen with marks</button>}
      {host&&!g.closed&&g.round_seconds>0&&<button className="cc-button" disabled={busy} onClick={()=>action('adjust_time',{seconds:g.round_seconds})}>Reset clock only</button>}
      {host&&<button className="cc-button" disabled={busy} onClick={()=>{
        if(window.confirm('Archive the current question marks and start this passage again from zero?'))send('restart_passage')
      }}>Restart passage</button>}
    </>}
  </div>
}

const MARK_LIMITS={Memorisation:60,Accuracy:20,Tajweed:10,Fluency:10}

function ManualSheet({row,entry,busy,action,onDirty}){
  const [values,setValues]=useState(()=>Object.fromEntries(Object.keys(MARK_LIMITS).map(k=>[k,row.sheet.manual_marks?.[k]??''])))
  const valid=Object.entries(MARK_LIMITS).every(([k,max])=>values[k]!==''&&Number.isFinite(Number(values[k]))&&
    Number(values[k])>=0&&Number(values[k])<=max&&Number(values[k])*2%1===0)
  const saved=Object.keys(MARK_LIMITS).every(k=>values[k]!==''&&Number(values[k])===row.sheet.manual_marks?.[k])
  useEffect(()=>{
    onDirty(row.revision,!saved)
    return ()=>onDirty(row.revision,false)
  },[onDirty,row.revision,saved])
  return <section className="cc-card">
    <h3>Question {row.slot+1} · Manual marks</h3>
    <form onSubmit={e=>{
      e.preventDefault()
      if(valid&&!saved)action('grade_sheet',{entry,revision:row.revision,sheet_version:row.sheet.version,
        field:'manual_marks',value:Object.fromEntries(Object.keys(MARK_LIMITS).map(k=>[k,Number(values[k])]))})
    }}>
      <div className="qr-manual-marks">{Object.entries(MARK_LIMITS).map(([k,max])=><label className="cc-field" key={k}>{k} / {max}
        <input type="number" inputMode="decimal" min="0" max={max} step=".5" required value={values[k]}
          onChange={e=>setValues(v=>({...v,[k]:e.target.value}))}/></label>)}</div>
      <div className="cc-actions">
        <strong>{valid?Object.values(values).reduce((a,b)=>a+Number(b),0):'—'} / 100</strong>
        <button className="cc-primary" disabled={busy||!valid||saved}>{saved?'Saved':'Save marks'}</button>
      </div>
    </form>
  </section>
}

function Sheet({row,entry,busy,action}){
  const {sheet,maximum,scores}=row
  const set=(field,value)=>action('grade_sheet',{entry,revision:row.revision,sheet_version:sheet.version,field,value})
  const lines=sheet.lines??0
  const button=(label,field,value,disabled=false)=><button type="button" key={label} className="cc-button" disabled={busy||disabled}
    aria-pressed={sheet[field]===value&&value!=null} onClick={()=>set(field,value)}>{label}</button>
  return <section className="cc-card">
    <h3>Question {row.slot+1} · {sheet.lines??'—'} / {maximum} independent lines</h3>
    <p>Exclude anything repeated after the judge. Three verbal interventions end the passage.</p>
    <div className="cc-actions">
      {button('No independent recitation','lines',0)}
      {button('−½','lines',lines-.5,lines===0)}
      {button('+½','lines',lines+.5,lines>=maximum)}
      {button('+1 line','lines',lines+1,lines>=maximum)}
      {button('Full passage','lines',maximum)}
    </div>
    <p>Accuracy · {sheet.errors.length} incidents. Group related words or a gap as one phrase.</p>
    <div className="cc-actions">{Object.entries({self:'Self −0.5',word:'Word −1',phrase:'Phrase −2',major:'Major −3'}).map(([k,label])=>button(label,'error',k))}</div>
    <small>{sheet.errors.join(' · ')}</small>
    <p>10 Excellent · 8 Minor slips · 6 Occasional slips · 4 Frequent slips · 2 Considerable difficulty · 0 No assessable recitation</p>
    {['fluency','tajweed'].map(k=><div key={k}><strong>{k==='fluency'?'Fluency':'Tajweed'} · {sheet[k]??'—'}/10</strong>
      <div className="cc-actions">{[0,2,4,6,8,10].map(n=>button(String(n),k,n,sheet.lines===0))}</div></div>)}
    <div className="cc-actions">{button('Undo','undo',null,!sheet.canUndo)}
      {scores?<strong>{Object.values(scores).reduce((a,b)=>a+b,0).toFixed(2)} / 100</strong>:<strong>Incomplete</strong>}
    </div>
    {scores&&<p>{Object.entries(scores).map(([k,v])=>k+' '+v.toFixed(2)).join(' · ')}</p>}
  </section>
}

export function EarnedDesk({game:g,busy,connected,action}){
  const work=g.work||[]
  const [dirty,setDirty]=useState({})
  const markDirty=useCallback((id,unsaved)=>setDirty(previous=>{
    if(Boolean(previous[id])===unsaved)return previous
    const next={...previous}
    if(unsaved)next[id]=true
    else delete next[id]
    return next
  }),[])
  return <>
    <p role="status">{!connected?'Disconnected · check saved marks before continuing':busy?'Saving…':'Showing saved marks'}</p>
    {!work.length&&g.my_marks?.[g.current_id]&&<p>Assessment submitted to the host.</p>}
    {work.map(w=><section key={w.entry}>
      <h2>{w.name}</h2>
      {w.questions.map((q,i)=>{
        const sheet=q.grading_mode==='manual'?<ManualSheet key={q.revision+':'+q.sheet.version} row={q} entry={w.entry} action={action} busy={busy||!connected} onDirty={markDirty}/>:
          <Sheet row={q} entry={w.entry} action={action} busy={busy||!connected}/>
        return w.entry===g.current_id&&i===w.questions.length-1?<div key={q.revision}>{sheet}</div>:
          <details key={q.revision}><summary>Q{q.slot+1} · {q.scores?Object.values(q.scores).reduce((a,b)=>a+b,0).toFixed(2):'Missing marks'}</summary>{sheet}</details>
      })}
      {w.ready&&<button className="cc-primary" disabled={busy||!connected||w.questions.some(q=>!q.scores||dirty[q.revision])}
        onClick={()=>action('confirm_sheet',{entry:w.entry,versions:w.versions})}>Submit assessment to host</button>}
    </section>)}
  </>
}
