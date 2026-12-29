import {useState} from 'react'

export function Review({review}) {
  const [all,setAll]=useState(false)
  const missed=review.rows.length-review.correct
  return <section className="cc-card" style={{textAlign:'left',maxHeight:'65vh',overflowY:'auto',overflowWrap:'anywhere'}}>
    <h3>Your review · Rank {review.rank} · {review.score} pts</h3>
    <p>{review.correct}/{review.rows.length} correct · {review.accuracy}% accuracy · {missed} missed</p>
    <button className="cc-button" onClick={()=>setAll(!all)}>{all?'Missed only':'All questions'}</button>
    {review.rows.map((q,i)=>!all&&q.selected===q.correct?null:<article key={i}>
      <h4>{i+1}. {q.prompt}</h4>
      {q.selected==null&&<p>Unanswered</p>}
      <ol type="A">{q.options.map((option,n)=><li key={n}>{option} {q.selected===n&&' · Your choice'} {q.correct===n&&<b> ✓ Correct</b>}</li>)}</ol>
      <p>{q.explanation||'No explanation supplied.'}</p>
    </article>)}
  </section>
}

export function GameTools({game:g,action,busy}){
  const quest=g.kind==='quest'
  const configure=quest?['board','between','reveal']:['lobby','leaderboard','reveal']
  function repair(mode,row,attempt){
    const reason=window.prompt('Reason for this correction (recorded in match history)')
    if(reason?.trim())action('repair_quest',{mode,row,attempt,reason})
  }
  const initialSetup=quest?g.can_configure_game:g.kind==='live'&&g.phase==='lobby'
  return <>
    {initialSetup&&<section aria-label="Game setup">
      <h3>Game setup</h3>
      <form key={[g.id,g.match,g.question_count,g.count,g.seconds,g.direct_seconds,g.steal_seconds].join(':')} onSubmit={e=>{
        e.preventDefault()
        action('configure_game',Object.fromEntries([...new FormData(e.currentTarget)].map(([key,value])=>[key,Number(value)])))
      }}>
        <div className="cc-fields">
          <label className="cc-field">Questions{quest?<select name="questions" defaultValue={g.question_count}>{[10,20,30].map(n=><option key={n} value={n}>{n}</option>)}</select>:<input name="questions" type="number" min="1" max="50" defaultValue={g.count} required/>}</label>
          {(quest?['direct_seconds','steal_seconds']:['seconds']).map(k=><label key={k} className="cc-field">{k==='direct_seconds'?'Answer time (sec)':k==='steal_seconds'?'Steal time (sec)':'Seconds per question'}
            <input name={k} defaultValue={g[k]} type="number" min="5" max="3600" required/></label>)}
        </div>
        <button className="cc-primary" disabled={busy}>Save game settings</button>
      </form>
    </section>}
    {g.kind!=='quran'&&configure.includes(g.phase)&&<details><summary>Question timing</summary>
      <form key={g.phase} onSubmit={e=>{
        e.preventDefault()
        const values=quest?{}:{schedule:{}}
        for(const [key,value] of new FormData(e.currentTarget)){
          if(key.startsWith('q-')){
            if(value!=='')values.schedule[key.slice(2)]=Number(value)
          }else values[key]=Number(value)
        }
        action('configure_timing',values)
      }}>
        {(quest?['direct_seconds','steal_seconds']:['seconds']).map(k=><label key={k} className="cc-field">{k.replace('_',' ')}
          <input name={k} defaultValue={g[k]} type="number" min="5" max="3600" required/></label>)}
        {['warning','urgent'].map(k=><label className="cc-field" key={k}>{k==='warning'?'First':'Final'} warning (seconds)
          <input name={k} type="number" min="0" max="3600" defaultValue={g[k]} required/></label>)}
        {!quest&&<details><summary>Individual question durations</summary>
          {Array.from({length:g.count},(_,i)=>i>g.index&&<label className="cc-field" key={i}>Q{i+1}
            <input name={'q-'+i} type="number" min="5" max="3600" placeholder="Use default" defaultValue={g.schedule?.[i]??''}/></label>)}
        </details>}
        <button className="cc-primary" disabled={busy}>Apply to upcoming questions</button>
      </form></details>}
    {(g.deadline!=null||g.paused&&g.remaining!=null)&&<form className="cc-actions" onSubmit={e=>{
      e.preventDefault()
      action('adjust_time',{seconds:Number(e.currentTarget.elements.duration.value),extend:e.nativeEvent.submitter?.value==='extend'})
    }}>
      <label>Seconds <input type="number" name="duration" defaultValue={g.round_seconds||g.seconds||(g.phase==='steal'?g.steal_seconds:g.direct_seconds)||30} min="1" max="7200" required/></label>
      <button className="cc-button" disabled={busy}>Set remaining</button>
      <button className="cc-button" disabled={busy} value="extend">Add time</button>
    </form>}
    {quest&&['steal','steal_answer'].includes(g.phase)&&<button className="cc-button" disabled={busy} onClick={()=>repair('cancel_steal')}>Cancel steal</button>}
    {quest&&['board','reveal'].includes(g.phase)&&g.history?.length>0&&<details><summary>Correct this fixture</summary>
      {g.history.map((r,i)=><div className="cc-actions" key={i}>Q{i+1} · {r.scores.join(' – ')}
        {r.void?'Voided':<>
          <button className="cc-button" disabled={busy} onClick={()=>repair('void',i)}>Void points</button>
          {r.attempts.map((a,n)=><button className="cc-button" disabled={busy||a.correct} key={n} onClick={()=>repair('award',i,n)}>Award {n?'steal':'direct'} · {g.teams[a.seat].name}</button>)}
          {i===g.history.length-1&&g.phase==='reveal'&&!g.paused&&<button className="cc-button" disabled={busy} onClick={()=>repair('retry',i)}>Undo and reopen</button>}
        </>}
      </div>)}
    </details>}
  </>
}
