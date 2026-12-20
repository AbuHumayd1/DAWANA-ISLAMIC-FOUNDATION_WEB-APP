import { useEffect, useState } from 'react'
import './recitation.css'

export function OpenRegistration({roster,create,busy}){
  const [panel,setPanel]=useState([])
  const [name,setName]=useState('Qur’an Competition')
  const [scheduled,setScheduled]=useState('')
  return <section className="cc-card">
    <h2>Open registration</h2>
    <p>Campers choose their ajzā’ in the Camper Portal. Registration closes when the first contestant is called.</p>
    <h3>Choose judges</h3>
    <p>The first judge selected follows the recitation and records corrections for the panel.</p>
    {!roster.judges.length&&<p>No judges available. Assign judging access first.</p>}
    <div className="qr-panel">{roster.judges.map(j=><label key={j.id}>
      <input type="checkbox" checked={panel.includes(j.id)} disabled={busy||(!panel.includes(j.id)&&panel.length>=10)}
        onChange={e=>setPanel(e.target.checked?[...panel,j.id]:panel.filter(x=>x!==j.id))}/>
      {j.name}{panel[0]===j.id?' · Lead judge':''}</label>)}</div>
    <details><summary>Competition details</summary>
      <label className="cc-field">Name<input value={name} onChange={e=>setName(e.target.value)}/></label>
      <label className="cc-field">Scheduled start (WAT)<input type="datetime-local" value={scheduled} onChange={e=>setScheduled(e.target.value)}/></label>
      <p>1 juz · 4 × 10 lines<br/>2 or 3 ajzā’ · 6 × 15 lines</p>
      <p>Memorisation 50 · Tajweed 30 · Fluency 10 · Voice 10</p>
    </details>
    <button className="cc-primary" disabled={busy||!panel.length||!name.trim()} onClick={()=>create({kind:'quran',guided:true,private_projection:true,name,scheduled_at:scheduled ? scheduled+':00+01:00' : null,judge_ids:panel})}>Open registration</button>
  </section>
}

export function Passage({game,follow}){
  const p=game.passage
  if(!p)return null
  const words=p.lines.map((row,n)=>{
    const offset=p.lines.slice(0,n).reduce((sum,prior)=>sum+prior.length,0)
    return row.map((text,j)=>({text,index:offset+j}))
  })
  const line=words.findIndex(row=>row.some(word=>word.index===game.cursor))
  const start=follow?0:Math.max(0,Math.min(line-2,words.length-5))
  return <section className={'qr-passage'+(follow?' qr-operate':'')}>
    <small>{game.current?.name} · Question {game.slot+1} · {p.start} – {p.end}</small>
    <div dir="rtl" lang="ar">{words.slice(start,follow?undefined:start+5).map((row,n)=><div key={start+n}>{row.map(({text,index})=>{
      const cls=(game.errors.includes(index)?'qr-error ':'')+(index===game.cursor?'qr-current':'')
      return follow?<button type="button" key={index} className={cls} onClick={()=>follow(index)}>{text}</button>:<span key={index} className={cls}>{text} </span>
    })}</div>)}</div>
    <small>{game.closed?'Question complete':game.errors.length?'Underlined words show confirmed corrections':'Ḥafṣ · Madinah layout'}</small>
  </section>
}

function ContestantSchedule({ entry, action, busy }) {
  return <details><summary>Schedule</summary>
    <form onSubmit={event=>{
      event.preventDefault()
      const date = new FormData(event.currentTarget).get('slot')
      action('schedule_contestant',{entry:entry.id,scheduled_at:date ? date+':00+01:00' : ''})
    }}>
      <label>Time (WAT) <input type="datetime-local" name="slot" defaultValue={
        entry.scheduled_at ? new Date(Date.parse(entry.scheduled_at)+3600000).toISOString().slice(0,16) : ''
      }/></label>
      <button className="cc-button" disabled={busy}>Save time</button>
    </form>
  </details>
}

export function RecitationDesk({game:g,host,action,busy}){
  const [practiceParts,setPracticeParts] = useState([30])
  if(!g.guided||g.paused||g.phase==='finished')return null
  const id=g.current_id
  const scored=g.scored?.[id]||0
  const finished=scored===g.judges
  const send=(name,data={})=>action(name,{entry:id,...data})
  const pick=host&&id&&!finished&&!g.ready_to_mark&&(!g.passage||g.closed)
  const lead=(!host||g.rehearsal)&&g.is_lead&&g.passage&&!g.my_marks?.[id]
  return <section className="cc-card qr-desk">
    {host&&g.rehearsal&&g.phase==='ready'&&<form onSubmit={event=>{
      event.preventDefault()
      action('rehearsal_register',{parts:practiceParts})
    }}>
      <h3>Sample contestant’s memorised ajzā’</h3>
      <div className="cc-actions">{[1,2,30].map(part=><label key={part}>
        <input type="checkbox" checked={practiceParts.includes(part)}
          onChange={event=>setPracticeParts(previous=>event.target.checked ? [...previous,part] : previous.filter(p=>p!==part))}/> Juz {part}
      </label>)}</div>
      <button className="cc-button" disabled={busy||!practiceParts.length}>Update selection</button>
    </form>}
    {host&&!g.rehearsal&&!id&&g.phase==='ready'&&<div className="cc-actions"><strong>{g.entries.length} registered</strong>
      <button className="cc-button" disabled={busy} onClick={()=>action('registration',{open:!g.registration})}>{g.registration?'Close registration':'Reopen registration'}</button></div>}
    {host&&(!id||finished)&&g.categories.map(category=>{
      const entries=g.entries.filter(e=>e.category===category)
      if(!entries.length)return null
      return <details open key={category}><summary>{category} · {entries.length}</summary>
        {entries.map(e=><div key={e.id} className="qr-row"><span>{e.name} · Juz {e.parts.join(', ')}</span>
          {g.absent?.includes(e.id)?<button className="cc-button" disabled={busy} onClick={()=>action('restore',{entry:e.id})}>Absent · Restore</button>:g.scored[e.id]===g.judges?<strong>Scored</strong>:<button className="cc-primary" disabled={busy} onClick={()=>{
            if(!g.registration||window.confirm('Close registration and call '+e.name+'?'))action('call',{entry:e.id})
          }}>Call contestant</button>}{!g.rehearsal&&<ContestantSchedule key={e.scheduled_at||'unset'} entry={e} busy={busy} action={action}/>}</div>)}</details>
    })}
    {id&&!finished&&<><h2>{g.current?.name}</h2>
      {pick&&<><p>Ask the contestant to choose a number.</p><div className="cc-actions">{Array.from({length:g.count},(_,slot)=>
        <button className="cc-primary" key={slot} disabled={busy||g.used.includes(slot)} onClick={()=>send('pick',{slot})}>{slot+1}</button>)}</div></>}
      {pick&&!g.used.length&&<button className="cc-button" disabled={busy} onClick={()=>send('absent')}>Mark absent</button>}
      {lead&&<div className="qr-judging-workspace">
        <div className="qr-sticky"><strong>Question {g.slot+1} of {g.count}</strong><span>{g.interventions}/3 corrections · {g.question_marks} marks left</span>
          <div className="cc-actions">{!g.closed&&<>
            <button className="cc-button" disabled={busy} onClick={()=>send('self_correction')}>Self-correction (−1)</button>
            <button className="cc-button qr-judge-correction" disabled={busy} onClick={()=>send('judge_correction')}>Judge correction (−2)</button>
          </>}
          <button className="cc-button" disabled={busy||!g.can_undo} onClick={()=>send('undo')}>Undo</button>
          {!g.closed&&<button className="cc-primary" disabled={busy} onClick={()=>send('complete_question')}>Complete question</button>}</div>
        </div>
        {!g.closed&&<div className="qr-judging-passage">
          <p>Tap the word being recited.</p>
          <Passage key={g.slot} game={g} follow={i=>{if(!busy)send('follow',{cursor:i})}}/>
        </div>}
      </div>}
      {g.ready_to_mark?<p>Memorisation {g.memory}/50 · {scored}/{g.judges} judges scored</p>:!pick&&!lead&&<p>{!g.passage||g.closed?'Waiting for the next number.':'The lead judge is following the recitation.'}</p>}
    </>}
    <small>Ḥafṣ text and layout adapted from <a href="https://github.com/quran-ws/quran-text">quran-ws</a> · CC BY 4.0</small>
  </section>
}

export function MarkForm({game,action,busy=false}) {
  const entry=game.entries?.find(e=>e.id===game.current_id)
  const [marks,setMarks]=useState({})
  useEffect(()=>setMarks({}),[entry?.id])
  if((game.guided&&(!game.ready_to_mark||game.paused))||!entry||game.phase!=='reciting'||!game.can_judge)return null
  const existing=game.my_marks?.[entry.id]
  return <section className="cc-card"><h2>Marks for {entry.name}</h2>{game.guided?<p>Check stops and starts, iẓhār, idghām, iqlāb, ikhfā’, articulation and qalqalah. Memorisation is calculated separately.</p>:<p>{entry.prompt}</p>}
    {existing?<p>✓ Your marks are saved.</p>:<form onSubmit={e=>{e.preventDefault();action('judge',{entry:entry.id,marks:Object.fromEntries(Object.entries(marks).map(([key,value])=>[key,Number(value)]))})}}>
      {Object.entries(game.criteria).map(([k,v])=><label className="cc-field" key={k}>{k} / {v}<input required type="number" min={0} max={v} value={marks[k]??''} onChange={e=>setMarks(m=>({...m,[k]:e.target.value}))}/></label>)}
      <button type="submit" className="cc-primary" disabled={busy}>Save marks</button>
    </form>}</section>
}
