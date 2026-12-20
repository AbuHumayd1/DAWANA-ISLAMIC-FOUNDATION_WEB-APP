import { OpenRegistration, RecitationDesk, MarkForm } from './Recitation'
import { cloneElement, useEffect, useId, useState } from 'react'
import CompetitionStage, { Options } from './CompetitionStage'
import { eventPath, gameLink, getOfficial, joinLink, postOfficial } from './competitionApi'
import { headers, parseCompetitionImport, workbookRowsToCsv } from '../../services/competitionImport'
import './competition.css'

const number = v => Number(v)
const Fields = ({children}) => <div className="cc-fields">{children}</div>
function Field({label,children}) {const id=useId();return <label className="cc-field"><span id={id}>{label}</span>{cloneElement(children,{"aria-labelledby":id})}</label>}
function Btn({children,onClick,disabled=false,type='button',primary=false}) {return <button type={type} className={primary?'cc-primary':'cc-button'} onClick={onClick} disabled={disabled}>{children}</button>}
function Card({title,children,className=''}) {return <section className={'cc-card '+className}><h2>{title}</h2>{children}</section>}

function BankStudio({user, run}) {
  const [rows,setRows]=useState([])
  const [classes,setClasses]=useState([])
  const [readiness,setReadiness]=useState({})
  const [loadError,setLoadError]=useState('')
  const [bank,setBank]=useState('live')
  const [prompt,setPrompt]=useState('')
  const [options,setOptions]=useState(['','','',''])
  const [correct,setCorrect]=useState(0)
  const [reference,setReference]=useState('')
  const [camp,setCamp]=useState(false)
  const [subject,setSubject]=useState('')
  const [difficulty,setDifficulty]=useState('')
  const [editing,setEditing]=useState(null)
  const [paste,setPaste]=useState('')
  const [preview,setPreview]=useState([])
  const [filter,setFilter]=useState('all')
  const [query,setQuery]=useState('')
  const [status,setStatus]=useState('all')
  const [checked,setChecked]=useState([])
  const [writeManually,setWriteManually]=useState(false)
  const load=async()=>{const result=await getOfficial('/bank/');setRows(result.rows);setClasses(result.classes);setReadiness(result.readiness||{});setLoadError('')}
  useEffect(()=>{load().catch(e=>setLoadError(e.message))},[])
  const banks=[...classes.flatMap(c=>[c,'tie:'+c,'live:'+c]),'live']
  function edit(row){
    setWriteManually(true);setEditing(row.id);setBank(row.bank);setPrompt(row.prompt);setOptions(row.options);setCorrect(row.correct);setCamp(/^\[camp\] /i.test(row.reference));setReference(row.reference.replace(/^\[camp\] /i,''));setSubject(row.subject);setDifficulty(row.difficulty)
  }
  function reset(){setEditing(null);setPrompt('');setOptions(['','','','']);setCamp(false);setReference('');setSubject('');setDifficulty('');setCorrect(0)}
  return <div className="cc-columns">
    {user.permissions.competition_bank&&<Card title="Import questions">
      <p>Upload questions as drafts for review. Camp-material references start with [camp] followed by the textbook and lesson.</p>
      <a download="competition-question-template.csv" href={'data:text/csv;charset=utf-8,'+encodeURIComponent(headers.join(',')+'\n')}>Download spreadsheet template</a>
      <Field label="Excel or CSV file"><input type="file" accept=".xlsx,.csv,text/csv,.tsv" onChange={e=>{const f=e.target.files[0];if(f)run(async()=>{if(f.size>2*1024*1024)throw Error('Choose a spreadsheet smaller than 2 MB.');if(f.name.toLowerCase().endsWith('.xlsx')){const {readSheet}=await import('read-excel-file/browser');setPaste(workbookRowsToCsv(await readSheet(f)))}else setPaste(await f.text());setPreview([])})}}/></Field>
      <details open={Boolean(paste)}><summary>Paste spreadsheet rows</summary><Field label="Spreadsheet rows"><textarea rows={7} value={paste} onChange={e=>{setPaste(e.target.value);setPreview([])}}/></Field></details>
      <Btn disabled={!paste.trim()} onClick={()=>run(()=>setPreview(parseCompetitionImport(paste,banks,rows)))}>Preview import</Btn>
      {preview.length>0&&<><p>{preview.length} rows · {preview.filter(r=>r.errors.length).length} invalid</p><div className="cc-bank-list">{preview.map(r=><article key={r.line}><b>Row {r.line}: {r.question.prompt}</b><small>{r.errors.join(' · ')||'Ready to import'}</small>
        <small>{r.question.bank} · {r.question.reference}</small>
        {r.question.options?.map((option,i)=><span key={i}>{'ABCD'[i]} {option}{i===r.question.correct?' ✓':''} </span>)}</article>)}</div><Btn primary disabled={preview.length>200||preview.some(r=>r.errors.length)} onClick={()=>run(async()=>{await postOfficial('/bank/',{rows:preview.map(r=>r.question)});setPaste('');setPreview([]);await load()})}>Import {preview.length} drafts</Btn></>}
      <div className="cc-actions"><Btn onClick={()=>setWriteManually(value=>!value)}>{writeManually?'Hide question form':'Write one question'}</Btn></div>
      {writeManually&&<section><h3>{editing?'Edit draft question':'Draft a question'}</h3>
      <form onSubmit={e=>{e.preventDefault();run(async()=>{await postOfficial('/bank/',{rows:[{id:editing,bank,prompt,options,correct,reference:camp&&classes.includes(bank)?'[camp] '+reference.trim():reference,subject,difficulty}]});reset();await load()})}}>
        <Field label="Question bank"><select value={bank} onChange={e=>setBank(e.target.value)}>{banks.map(b=><option key={b} value={b}>{b==='live'?'DIC Kahoot · Open':b.startsWith('live:')?'DIC Kahoot · '+b.slice(5):b}</option>)}</select></Field>
        <Field label="Question"><textarea required value={prompt} onChange={e=>setPrompt(e.target.value)}/></Field>
        {options.map((op,i)=><Field label={'Option '+'ABCD'[i]} key={i}><input required value={op} onChange={e=>setOptions(o=>o.map((v,j)=>i===j?e.target.value:v))}/></Field>)}
        <Fields><Field label="Correct answer (private)"><select value={correct} onChange={e=>setCorrect(number(e.target.value))}>{options.map((_,i)=><option value={i} key={i}>{'ABCD'[i]}</option>)}</select></Field>
        {classes.includes(bank)&&<Field label="Question source"><select value={camp?'camp':'general'} onChange={e=>setCamp(e.target.value==='camp')}><option value="general">General Islamic knowledge</option><option value="camp">Camp materials</option></select></Field>}
        <Field label="Reference"><input required value={reference} onChange={e=>setReference(e.target.value)}/></Field>
        <Field label="Subject"><input value={subject} onChange={e=>setSubject(e.target.value)}/></Field>
        <Field label="Difficulty"><select value={difficulty} onChange={e=>setDifficulty(e.target.value)}><option value="">Choose</option><option>Easy</option><option>Medium</option><option>Challenging</option></select></Field></Fields>
        <Btn type="submit" primary>Save draft</Btn> {editing&&<Btn onClick={reset}>Cancel edit</Btn>}
      </form>
      </section>}
    </Card>}
    <Card title="Question library">
      {loadError&&<p className="cc-alert" role="alert">{loadError}</p>}
      <details><summary>Class question readiness</summary>{Object.entries(readiness).map(([name,r])=><p key={name}><b>{name}</b> · {!r.allocated&&<>{r.general}/{r.required*7/10} general · {r.camp}/{r.required*3/10} camp materials · </>}{r.primary}{r.required!=null?' / '+r.required:''} {r.allocated?'allocated':'unused approved'} questions · {r.ties} {r.allocated?'remaining':'approved'} tie-breakers{r.allocated?'': ' / '+(r.matches||7)}{r.required==null?' · Set tournament length to calculate requirement':''}</p>)}</details>
      <p>{rows.filter(r=>!r.approved_by_id).length} drafts · {rows.filter(r=>r.approved_by_id).length} approved</p><Fields><Field label="Bank"><select value={filter} onChange={e=>setFilter(e.target.value)}><option value="all">All banks</option>{banks.map(b=><option key={b} value={b}>{b==='live'?'DIC Kahoot · Open':b.startsWith('live:')?'DIC Kahoot · '+b.slice(5):b}</option>)}</select></Field><Field label="Status"><select value={status} onChange={e=>setStatus(e.target.value)}><option value="all">All</option><option value="draft">Draft</option><option value="approved">Approved</option></select></Field></Fields><Field label="Search question, subject or difficulty"><input value={query} onChange={e=>setQuery(e.target.value)}/></Field>
      {user.permissions.competition_review&&<Btn disabled={!checked.length||checked.length>200} onClick={()=>run(async()=>{if(window.confirm('Confirm you personally reviewed each selected answer and reference. Approve '+checked.length+' questions?')){await postOfficial('/bank/',{action:'approve_bulk',ids:checked,confirmed:true});setChecked([]);await load()}})}>Approve selected ({checked.length})</Btn>}
      <div className="cc-bank-list">{rows.filter(r=>(filter==='all'||r.bank===filter)&&(status==='all'||(status==='approved')===Boolean(r.approved_by_id))&&[r.prompt,r.subject,r.difficulty].join(' ').toLowerCase().includes(query.toLowerCase())).map(row=><article key={row.id}>{user.permissions.competition_review&&!row.approved_by_id&&<label><input type="checkbox" checked={checked.includes(row.id)} onChange={e=>setChecked(v=>e.target.checked?[...v,row.id]:v.filter(id=>id!==row.id))}/> Select for approval</label>}<small>{row.bank} · {row.approved_by_id?'Approved':'Draft'}</small><b>{row.prompt}</b><p>{row.reference}</p><div className="cc-actions">
        {!row.approved_by_id&&user.permissions.competition_bank&&<Btn onClick={()=>edit(row)}>Edit</Btn>}
        {!row.approved_by_id&&user.permissions.competition_review&&<Btn onClick={()=>run(async()=>{if(window.confirm('Verify the question, answer and reference before approval. Approve this question?')){await postOfficial('/bank/',{action:'approve',id:row.id});await load()}})}>Review & approve</Btn>}
      </div><details><summary>Review choices</summary><ol type="A">{row.options.map((o,i)=><li key={i}>{o} {i===row.correct?'✓':''}</li>)}</ol></details></article>)}
      {!rows.length&&<p>No questions yet. Add drafts, then approve them for competition use.</p>}</div>
    </Card>
  </div>
}

function QuestClass({ item, counts, event, busy, open, create }) {
  const [preliminaries,setPreliminaries]=useState(false)
  const matches=event?.matches||(preliminaries?11:7)
  const [size,setSize]=useState(10)
  const [rules,setRules]=useState({direct:10,steal:5,direct_seconds:30,steal_seconds:15})
  const [date,setDate]=useState('')
  const questions=event?.questions||size
  const draft=!event||event.phase==='draft'
  const submit=e=>{
    e.preventDefault()
    create({kind:'quest',name:'DIC Quest',class_id:item.id,reps:{},draft:true,instant:true,
      scheduled_at:date?date+':00+01:00':null,questions:size,preliminaries,...rules})
  }
  const enough = counts && counts.general>=matches*7*questions/10 && counts.camp>=matches*3*questions/10 && counts.ties>=matches
  return <details className="cc-card cc-class-setup" >
    <summary><strong>{item.name}</strong><span>{!draft ? 'Tournament created' : !counts ? 'Checking questions…' : enough ? 'Questions ready' : 'Needs questions'}</span></summary>
    {draft&&<>
      <p>{counts?.general??'—'}/{matches*7*questions/10} general · {counts?.camp??'—'}/{matches*3*questions/10} camp materials · {counts?.ties??'—'}/{matches} tie-breakers</p>
      <p>{event?.saved??0}/8 representatives selected</p>
    </>}
    {event?<><p>{event.phase.replaceAll('_',' ')}{event.scheduled_at?' · '+new Date(event.scheduled_at).toLocaleString('en-NG',{timeZone:'Africa/Lagos'}):''}</p>
      <Btn primary disabled={busy} onClick={()=>open(event.id)}>{draft?'Continue setup':event.phase==='finished'?'View results':'Open match'}</Btn></>:
      <form onSubmit={submit}>
        <label><input type="checkbox" checked={preliminaries} onChange={e=>setPreliminaries(e.target.checked)}/> Include preliminary round</label>
        <p>{preliminaries?'11 matches. All eight houses advance. Each winner faces another match’s runner-up.':'7 matches starting with the quarter-finals.'}</p>
        <details><summary>Match settings · {size} questions</summary>
          <Field label="Scheduled start (WAT)"><input type="datetime-local" value={date} onChange={e=>setDate(e.target.value)}/></Field>
          <Field label="Questions per match"><select value={size} onChange={e=>setSize(Number(e.target.value))}>{[10,20,30].map(n=><option key={n}>{n}</option>)}</select></Field>
          <Fields>{[['direct','Direct points',1,100],['steal','Steal points',1,100],['direct_seconds','Direct seconds',5,120],['steal_seconds','Steal seconds',5,120]].map(([key,label,min,max])=>
            <Field key={key} label={label}><input type="number" min={min} max={max} required value={rules[key]} onChange={e=>setRules({...rules,[key]:e.target.value===''?'':Number(e.target.value)})}/></Field>)}</Fields>
        </details>
        <Btn primary type="submit" disabled={busy}>Choose representatives</Btn>
      </form>}
  </details>
}

function CreateEvent({ initialParent, kind, roster, events, create, editingGame, openBank, busy }) {
  const [name,setName]=useState(editingGame?.name|| (kind==='live'?'DIC Kahoot':'Qur’an competition'))
  const [date,setDate]=useState('')
  const [parent,setParent]=useState(initialParent||'')
  const [mode,setMode]=useState(initialParent?'intermission':'standalone')
  const [classId,setClassId]=useState('')
  const [ranked,setRanked] = useState(false)
  const [format,setFormat]=useState('classic')
  function chooseFormat(choice) {
    setFormat(choice)
    setSeconds(choice==='sprint' ? 10 : 20)
  }
  const [count,setCount]=useState(15)
  const [seconds,setSeconds]=useState(20)
  const [accuracyPoints,setAccuracyPoints]=useState(500)
  const [speedPoints,setSpeedPoints]=useState(500)
  const [cats,setCats]=useState(()=>editingGame?editingGame.categories.map(name=>({name,portion:editingGame.portions?.[name]||''})):[{name:'',portion:''}])
  const [criteria,setCriteria]=useState(()=>editingGame?Object.entries(editingGame.criteria).map(([name,marks])=>({name,marks})):[{name:'',marks:''}])
  const [judgeIds,setJudgeIds]=useState(editingGame?.judge_ids||[])
  const [judges,setJudges]=useState(editingGame?.judges||2)
  const [entries,setEntries]=useState(()=>editingGame?editingGame.entries.map(({id,category,prompt})=>({id,category,prompt})):[])
  const [camper,setCamper]=useState('')
  const [category,setCategory]=useState('')
  const [prompt,setPrompt]=useState('')
  const categories=cats.map(t=>t.name.trim()).filter(Boolean)
  const total=criteria.reduce((sum,c)=>sum+number(c.marks),0)
  const quranValid=categories.length===cats.length&&new Set(categories).size===categories.length&&criteria.every(c=>c.name.trim()&&number(c.marks)>0)&&new Set(criteria.map(c=>c.name.trim())).size===criteria.length&&total===100&&entries.every(e=>categories.includes(e.category))&&entries.length>0&&judgeIds.length>=number(judges)
  const selectedClass = roster.classes.find(item=>String(item.id)===String(classId))
  const bankKey = mode==='classroom' ? selectedClass && 'live:'+selectedClass.name : 'live'
  const availability = ranked ? roster.ranked_kahoot_availability : roster.kahoot_availability
  const available = bankKey && availability ? (availability[bankKey] ?? 0) : null
  const shortOnQuestions = kind==='live' && available!==null && available!==undefined && available<Number(count)
  const submit=e=>{
    e.preventDefault()
    let data={kind,name,scheduled_at:date?date+':00+01:00':null}
    if(kind==='live')data={...data,format,counts_toward_leaderboard:ranked,mode,parent:mode==='intermission'?parent:null,class_id:mode==='classroom'?number(classId):null,questions:number(count),seconds:number(seconds),accuracy_points:number(accuracyPoints),speed_points:number(speedPoints)}
    if(kind==='quran')data={...data,categories,criteria:Object.fromEntries(criteria.map(c=>[c.name.trim(),number(c.marks)])),portions:Object.fromEntries(cats.map(c=>[c.name.trim(),c.portion])),judge_ids:judgeIds,judges:number(judges),entries}
    create(data)
  }
  if (kind==='live') {
    const validSettings = name.trim() && count>=1 && count<=20 && seconds>=5 && seconds<=60 &&
      accuracyPoints>=1 && accuracyPoints<=1000 && speedPoints!=='' && speedPoints>=0 && speedPoints<=1000
    const needsTarget = (mode==='classroom'&&!classId) || (mode==='intermission'&&!parent)
    return <Card title="New game" className="cc-kahoot-setup">
      <form onSubmit={submit}>
        <fieldset className="cc-mode-set">
          <legend>Game format</legend>
          <div className="cc-format-options">
            <label><input type="radio" name="game-format" checked={format==='classic'} onChange={()=>chooseFormat('classic')}/><span>Classic</span></label>
            <label><input type="radio" name="game-format" checked={format==='sprint'} onChange={()=>chooseFormat('sprint')}/><span>Sprint</span></label>
          </div>
        </fieldset>
        <div className="cc-kahoot-defaults">
          <p><strong>{count || '—'}</strong> questions <span aria-hidden="true">·</span> <strong>{seconds || '—'}</strong> sec each</p>
          <p>{mode==='classroom'?selectedClass?.name||'Classroom':mode==='intermission'?'Intermission':'Anyone with the PIN'} <span aria-hidden="true">·</span> {ranked?'Counts toward camper leaderboard':'Unranked'}</p>
        </div>
        {shortOnQuestions&&<div className="cc-bank-availability" role="status">
          <p>{available} approved questions available. Choose fewer questions in Game options or approve more in Question Studio.</p>
          {openBank&&<Btn onClick={openBank}>Open Question Studio</Btn>}
        </div>}
        <details className="cc-kahoot-options">
          <summary>Game options</summary>
          <div className="cc-kahoot-option-fields">
            <label className="cc-ranked-option"><input type="checkbox" checked={ranked} onChange={e=>setRanked(e.target.checked)}/>
              <span><strong>Count toward camper leaderboard</strong><small>Signed-in campers can earn up to 10 points after the podium reveal.</small></span>
            </label>
            <Field label="Who can join"><select value={mode} onChange={e=>setMode(e.target.value)}>
              <option value="standalone">Anyone with the PIN</option>
              <option value="classroom">One camp class</option>
              <option value="intermission">During a paused competition</option>
            </select></Field>
            {mode==='classroom'&&<Field label="Camp class"><select required value={classId} onChange={e=>setClassId(e.target.value)}>
              <option value="">Select class</option>{roster.classes.map(x=><option key={x.id} value={x.id}>{x.name}</option>)}
            </select></Field>}
            {mode==='intermission'&&<Field label="Paused competition"><select required value={parent} onChange={e=>setParent(e.target.value)}>
              <option value="">Choose a paused competition</option>{events.filter(e=>['quest','quran'].includes(e.kind)&&e.paused&&e.phase!=='finished').map(e=><option value={e.id} key={e.id}>{e.name}{e.class_label?' · '+e.class_label:''}</option>)}
            </select></Field>}
            <Fields>
              <Field label="Questions"><input required type="number" min={1} max={20} value={count} onChange={e=>setCount(e.target.value)}/></Field>
              <Field label="Seconds per question"><input required type="number" min={5} max={60} value={seconds} onChange={e=>setSeconds(e.target.value)}/></Field>
              <Field label="Game name"><input required value={name} onChange={e=>setName(e.target.value)}/></Field>
              <Field label="Scheduled start (WAT)"><input type="datetime-local" value={date} onChange={e=>setDate(e.target.value)}/></Field>
              <Field label="Correct answer points"><input required type="number" min={1} max={1000} value={accuracyPoints} onChange={e=>setAccuracyPoints(e.target.value)}/></Field>
              <Field label="Maximum speed bonus"><input required type="number" min={0} max={1000} value={speedPoints} onChange={e=>setSpeedPoints(e.target.value)}/></Field>
            </Fields>
          </div>
        </details>
        <Btn type="submit" primary disabled={busy||shortOnQuestions||needsTarget||!validSettings}>{busy?'Opening lobby…':'Open lobby'}</Btn>
      </form>
    </Card>
  }
  return <Card title="Edit competition setup">
    <form onSubmit={submit}>
      {kind==='quran'&&<><h3>Recitation categories</h3>{cats.map((c,i)=><div className="cc-repeat" key={i}><Fields><Field label="Category name"><input required value={c.name} onChange={e=>setCats(v=>v.map((x,j)=>i===j?{...x,name:e.target.value}:x))}/></Field><Field label="Memorisation portion"><input value={c.portion} onChange={e=>setCats(v=>v.map((x,j)=>i===j?{...x,portion:e.target.value}:x))}/></Field></Fields><Btn disabled={cats.length===1} onClick={()=>setCats(v=>v.filter((_,j)=>i!==j))}>Remove category</Btn></div>)}<Btn disabled={cats.length>=20} onClick={()=>setCats(v=>[...v,{name:'',portion:''}])}>Add category</Btn>
        <h3>Judging criteria</h3>{criteria.map((c,i)=><div className="cc-repeat" key={i}><Fields><Field label="Criterion"><input required value={c.name} onChange={e=>setCriteria(v=>v.map((x,j)=>i===j?{...x,name:e.target.value}:x))}/></Field><Field label="Maximum marks"><input required type="number" min={1} max={100} value={c.marks} onChange={e=>setCriteria(v=>v.map((x,j)=>i===j?{...x,marks:e.target.value}:x))}/></Field></Fields><Btn disabled={criteria.length===1} onClick={()=>setCriteria(v=>v.filter((_,j)=>i!==j))}>Remove criterion</Btn></div>)}<Btn disabled={criteria.length>=12} onClick={()=>setCriteria(v=>[...v,{name:'',marks:''}])}>Add criterion</Btn><p role="status">Total maximum marks: {total}/100</p>
        <Field label="Required judges"><input type="number" min={1} max={10} value={judges} onChange={e=>setJudges(e.target.value)}/></Field><h3>Authorised judges</h3>{(roster.judges||[]).map(j=><label key={j.id}><input type="checkbox" checked={judgeIds.includes(j.id)} onChange={e=>setJudgeIds(ids=>e.target.checked?[...ids,j.id]:ids.filter(id=>id!==j.id))}/>{j.name}</label>)}{!roster.judges?.length&&<p>No active officials have judging permission.</p>}
        <h3>Individual contestants</h3><Fields>
          <Field label="Camper"><select value={camper} onChange={e=>setCamper(e.target.value)}><option value="">Choose camper</option>{roster.campers.filter(c=>!entries.some(x=>x.id===c.id)).map(c=><option value={c.id} key={c.id}>{c.name}</option>)}</select></Field>
          <Field label="Category"><select value={category} onChange={e=>setCategory(e.target.value)}><option value="">Choose category</option>{categories.map(c=><option key={c}>{c}</option>)}</select></Field>
        </Fields><Field label="Private recitation prompt"><textarea value={prompt} onChange={e=>setPrompt(e.target.value)}/></Field>
        <Btn disabled={!camper||!category||!prompt.trim()} onClick={()=>{setEntries(x=>[...x,{id:camper,category,prompt}]);setCamper('');setPrompt('')}}>Add contestant</Btn>
        <ul>{entries.map(entry=><li key={entry.id}>{roster.campers.find(c=>c.id===entry.id)?.name} · {entry.category} <Btn onClick={()=>setEntries(x=>x.filter(y=>y.id!==entry.id))}>Remove</Btn></li>)}</ul></>}
      <Btn type="submit" primary disabled={busy||!quranValid}>Save competition setup</Btn>
    </form>
  </Card>
}

function QuestDraft({game,roster,action}){
  const [reps,setReps]=useState(()=>Object.fromEntries(game.teams.map(t=>[t.id,t.representative||''])))
  const saved=game.teams.filter(t=>t.representative).length
  const ready=saved===8&&game.readiness.general>=game.readiness.required*7/10&&game.readiness.camp>=game.readiness.required*3/10&&game.readiness.ties>=(game.readiness.matches||7)
  const changed=game.teams.some(t=>(t.representative||'')!==(reps[t.id]||''))
  return <div className="cc-columns"><Card title={game.class_label+" · House representatives"}><Fields>{game.teams.map(t=><Field key={t.id} label={t.name}><select value={reps[t.id]} onChange={e=>setReps(r=>({...r,[t.id]:e.target.value}))}><option value="">Not selected</option>{roster?.campers.filter(c=>c.house===t.id&&roster.classes.find(x=>x.id===c.academic_class)?.name===game.class_label).map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>)}</Fields><div className="cc-actions"><Btn primary disabled={!changed} onClick={()=>action('save_reps',{reps})}>Save representatives</Btn></div></Card><Card title="Tournament readiness"><p>{saved}/8 representatives saved</p><p>{game.readiness.general}/{game.readiness.required*7/10} general · {game.readiness.camp}/{game.readiness.required*3/10} camp materials</p><p>{game.readiness.ties}/{game.readiness.matches||7} approved tie-breakers</p><p>{game.config.questions} questions per match · {game.config.direct} direct points · {game.config.steal} steal points</p><Btn primary disabled={!ready||changed} onClick={()=>{if(window.confirm('Start this tournament and lock the question allocation?'))action('start_tournament')}}>Confirm and start tournament</Btn></Card></div>
}

function HostControls({game,action,issue,links,roster,run,onNewLive,launchProjector,projectorOnline,busy}){
  const [audio,setAudio]=useState('')
  const [correction,setCorrection]=useState({seat:0,score:0,reason:''})
  const [judgeEdit,setJudgeEdit]=useState(null)
  const [assigned,setAssigned]=useState(null)
  useEffect(()=>()=>{if(audio)URL.revokeObjectURL(audio)},[audio])
  const phase=game.phase
  const click=(a,label,disabled=false)=> <Btn onClick={()=>action(a)} disabled={disabled||busy} primary={['reveal_question','resolve','next','start_match','start','publish'].includes(a)}>{label}</Btn>
  const ended=game.deadline!=null && game.server_time>=game.deadline
  const judgeDeskUrl = '/dic/competition/judges/'+game.id
  const nextPlace = game.podium_size - (game.podium?.length || 0)
  return <div className="cc-control-grid">
    <Card title="Session access" className="cc-session-access">
      <div className="cc-actions"><Btn primary onClick={launchProjector}>Launch projector</Btn>
      <span className="cc-projector-status" role="status">{projectorOnline ? 'Projector connected' : 'Projector disconnected'}</span>
      {game.kind==='quran'&&<>
        <a className="cc-button" href={judgeDeskUrl} target="_blank" rel="noreferrer">Open Judges’ Desk</a>
        <Btn onClick={()=>run(()=>navigator.clipboard.writeText(new URL(judgeDeskUrl,window.location.origin).href))}>Copy judge link</Btn>
      </>}
      </div>
      {game.kind==='live'&&game.mode==='classroom'&&<p>Camper Portal · My Day · PIN {game.pin}</p>}
      {game.kind==='live'&&game.mode!=='classroom'&&game.pin&&<div className="cc-actions cc-kahoot-invite">
        <a href={joinLink(game.pin)} target="_blank" rel="noreferrer">Join Kahoot · PIN {game.pin}</a>
        <Btn onClick={()=>run(()=>navigator.clipboard.writeText(joinLink(game.pin)))}>Copy invite link</Btn>
      </div>}
      <details><summary>More options</summary><div className="cc-actions">
      {game.kind==='quest'&&phase!=='finished'&&[0,1].map(i=><Btn key={i} onClick={()=>issue('seat',i)}>{game.teams[i].name} laptop link</Btn>)}
      {links.map(l=><div className="cc-link" key={l.label}><b>{l.label}</b><input readOnly value={l.url} onFocus={e=>e.target.select()}/><Btn onClick={()=>run(()=>navigator.clipboard.writeText(l.url))}>Copy</Btn><a href={l.url} target="_blank" rel="noreferrer">Open</a></div>)}
      {game.kind==='quest'&&<><h3>Optional voice-only audio</h3><p>Choose an approved vocals-only nasheed. No audio is included or played automatically.</p><input type="file" accept="audio/*" onChange={e=>setAudio(e.target.files[0]?URL.createObjectURL(e.target.files[0]):'')}/>{audio&&<audio controls src={audio}/>}</>}
      </div></details>
    </Card>
    <Card title="Games master" className="cc-command-card">
      {game.kind==='quest'&&<>
        <p><strong>{game.scores?.join(' – ')}</strong> · {game.teams?.[game.active]?.name} to {phase==='steal'?'steal':'play'}</p>
        <p>{game.teams.map(t=>roster?.campers.find(c=>c.id===t.representative)?.name||t.name).join(' vs ')}</p>
        <div className="cc-actions">{phase!=='finished'&&(game.paused?click('resume','Resume main match'):click('pause','Pause main match'))}
          {game.paused&&!game.rehearsal&&<Btn onClick={onNewLive}>Start a Kahoot break</Btn>}
          {!game.paused&&phase==='board'&&Array.from({length:game.tiles},(_,i)=><Btn key={i} disabled={busy||game.used.includes(i)} onClick={()=>action('select',{tile:i})}>{i+1}</Btn>)}
          {!game.paused&&phase==='selection'&&<>{click('reveal_question','Show question & start timer')}{click('reject_selection','Return to board')}</>}
          {!game.paused&&['answer','steal_answer'].includes(phase)&&click('resolve','Confirm locked answer')}
          {!game.paused&&['question','steal'].includes(phase)&&<>{click('resolve','Close expired opportunity',!ended)}<Options game={game} select={i=>action('submit',{option:i})} disabled={busy} selected={null}/></>}
          {!game.paused&&phase==='reveal'&&(!game.instant||game.used.length===game.tiles)&&click('next',game.instant?'Complete round':'Continue')}
          {!game.paused&&phase==='between'&&click('start_match','Start next match')}

        </div>
        {game.answer!=null&&<p>Selected answer: {'ABCD'[game.answer]}</p>}
        {game.question&&<p className="cc-private-key">Private answer key: {'ABCD'[game.question.correct]} · {game.question.options[game.question.correct]}</p>}
        <details><summary>More match options</summary>{phase!=='finished'&&click('add_ties','Refresh approved tie-breaker reserve')}<h3>Audited score correction</h3><Fields><Field label="House"><select value={correction.seat} onChange={e=>setCorrection(x=>({...x,seat:number(e.target.value)}))}>{game.teams.map((t,i)=><option value={i} key={t.id}>{t.name}</option>)}</select></Field>
          <Field label="Corrected score"><input type="number" min={0} value={correction.score} onChange={e=>setCorrection(x=>({...x,score:number(e.target.value)}))}/></Field></Fields>
          <Field label="Reason"><input value={correction.reason} onChange={e=>setCorrection(x=>({...x,reason:e.target.value}))}/></Field><Btn disabled={!correction.reason} onClick={()=>action('correct',correction)}>Record correction</Btn></details>
      </>}
      {game.kind==='live'&&<div className="cc-actions">{(phase==='lobby'||phase==='leaderboard'||phase==='reveal'&&(!game.format||game.index+1===game.count))&&click('start',phase==='lobby'?'Start game':game.index+1===game.count?(game.format?'Prepare podium':'Finish game'):'Next question',!!game.format&&phase==='lobby'&&!game.players)}
        {phase==='question'&&game.format!=='sprint'&&(game.paused?click('resume','Resume timer'):<>{click('pause','Pause timer',ended)}{click('resolve','Reveal results',!ended)}</>)}
        {game.format&&phase==='reveal'&&game.index+1<game.count&&click('leaderboard','Show leaderboard')}
        {phase==='finale'&&nextPlace>0&&click('reveal_place',['Reveal champion','Reveal second place','Reveal third place'][nextPlace-1])}
        {!game.counts_toward_leaderboard&&!game.rehearsal&&<Btn disabled={busy||(phase==='lobby'&&!game.players)} onClick={()=>{
          if (window.confirm('Start a fresh lobby? This clears the scores, draws questions and gives everyone a new PIN.')) action('reset')
        }}>{phase==='finished'?'Play again':'Reset game'}</Btn>}
        {['lobby','reveal'].includes(phase)&&<Btn onClick={()=>{if(window.confirm('Close this Kahoot session now?'))action('end')}}>End session</Btn>}<p>{phase==='lobby'?(game.players?game.players+' joined':'Waiting for players to join with the PIN.'):((game.answered||0)+' / '+game.players+' answers saved')}{game.counts_toward_leaderboard ? ' · Ranked' : ''}</p></div>}
      {game.kind==='quran'&&phase!=='finished'&&<div className="cc-actions">{game.paused?<>{!game.rehearsal&&<Btn onClick={onNewLive}>Start a Kahoot break</Btn>}{click('resume','Resume competition')}</>:click('pause','Pause for intermission',phase==='reciting'&&!!game.current_id&&Object.keys(game.marks?.[game.current_id]||{}).length<game.judges)}</div>}
      {game.kind==='quran'&&!game.paused&&<>{phase==='ready'&&<details><summary>Manage judges</summary>{(roster?.judges||[]).map(j=><label key={j.id}><input type="checkbox" checked={(assigned??game.judge_ids??[]).includes(j.id)} onChange={e=>setAssigned(ids=>{const current=ids??game.judge_ids??[];return e.target.checked?[...current,j.id]:current.filter(id=>id!==j.id)})}/>{j.name}</label>)}<Btn disabled={!assigned||assigned.length<game.judges} onClick={()=>action('assign_judges',{judge_ids:assigned})}>Save judge assignments</Btn></details>}{!game.guided&&<div className="cc-bank-list">{game.entries?.map(e=><article key={e.id}><b>{e.name}</b><small>{e.category} · {Object.keys(game.marks?.[e.id]||{}).length}/{game.judges} marks</small><p>{e.prompt}</p><Btn disabled={phase==='finished'} onClick={()=>action('call',{entry:e.id})}>Call contestant</Btn></article>)}</div>}<p>Private provisional results</p>{game.results?.map(r=><p key={r.id}>{r.name} · {r.category} · {r.score}/100</p>)}
        {phase!=='finished'&&<details><summary>Audited judging correction</summary>{Object.entries(game.marks||{}).flatMap(([entry,marks])=>Object.entries(marks).map(([judge,values])=><p key={entry+judge}>{game.entries.find(e=>e.id===entry)?.name} · Judge {judge} <Btn onClick={()=>setJudgeEdit({entry,judge,marks:values,reason:''})}>Correct</Btn></p>))}
        {judgeEdit&&<><Fields>{Object.entries(game.criteria).map(([key,max])=><Field label={key+' / '+max} key={key}><input type="number" min={0} max={max} value={judgeEdit.marks[key]} onChange={e=>setJudgeEdit(x=>({...x,marks:{...x.marks,[key]:number(e.target.value)}}))}/></Field>)}</Fields><Field label="Reason"><input value={judgeEdit.reason} onChange={e=>setJudgeEdit(x=>({...x,reason:e.target.value}))}/></Field><Btn disabled={!judgeEdit.reason} onClick={()=>action('correct_mark',judgeEdit)}>Save correction</Btn></>}</details>}<Btn disabled={phase==='finished'||(game.guided&&(!game.results.length||game.results.length+(game.absent?.length||0)!==game.entries.length))} onClick={()=>{if(window.confirm('Publish the reviewed competition results?'))action('publish')}}>Publish results</Btn></>}
      {game.corrections?.length>0&&<details><summary>Correction audit history</summary>{game.corrections.map((c,i)=><p key={i}>{c.created_at} · Official {c.actor_id}: {c.details.reason}</p>)}</details>}
    </Card>
  </div>
}

export default function CompetitionCentre({user}){
  const [tab,setTab]=useState('quest')
  const [initialParent,setInitialParent]=useState('')
  const [creating,setCreating]=useState(false)
  const [editingSetup,setEditingSetup]=useState(false)
  const [roster,setRoster]=useState(null)
  const [events,setEvents]=useState([])
  const [id,setId]=useState('')
  const [game,setGame]=useState(null)
  const [links,setLinks]=useState([])
  const [error,setError]=useState('')
  const [busy,setBusy]=useState(false)
  const host=user.permissions.competition_host
  const canBank=user.permissions.competition_bank||user.permissions.competition_review
  const judge=user.permissions.competition_judge
  const load=async()=>{if(host)setRoster(await getOfficial('/roster/'));if(host||judge)setEvents((await getOfficial('/events/')).events)}
  useEffect(()=>{if(!host)setTab(judge?'quran':'bank');load().catch(e=>setError(e.message))},[host,judge])
  useEffect(()=>{
    setGame(null); setLinks([]);setEditingSetup(false)
    if(!id)return
    let stopped=false,timer
    const controller=new AbortController()
    async function poll(){
      try{const result=await getOfficial(eventPath(id),{signal:controller.signal});if(!stopped)setGame(g=>!g||result.version>=g.version?{...result,receivedAt:Date.now()}:g)}
      catch(e){if(!stopped)setError(e.message)}
      if(!stopped)timer=setTimeout(poll,1500)
    }
    poll()
    return()=>{stopped=true;clearTimeout(timer);controller.abort()}
  },[id])
  const [projectorOnline,setProjectorOnline] = useState(false)
  useEffect(()=>{
    if (!id || !('BroadcastChannel' in window)) return
    const channel = new BroadcastChannel('dic-projector:' + id)
    let expiry
    channel.onmessage = ({ data }) => {
      if (!data?.connected) return
      setProjectorOnline(true)
      clearTimeout(expiry)
      expiry = setTimeout(() => setProjectorOnline(false), 5000)
    }
    return () => { channel.close(); clearTimeout(expiry); setProjectorOnline(false) }
  },[id])
  async function run(fn){setError('');setBusy(true);try{await fn();return true}catch(e){setError(e.message);return false}finally{setBusy(false)}}
  function action(action,extra={}){return run(async()=>{const next=await postOfficial(eventPath(id),{action,version:game.version,phase:game.phase,index:game.index,generation:game.generation,...extra});if(next.id)setGame(g=>g&&g.id===next.id&&g.version<=next.version?{...next,receivedAt:Date.now()}:g);if(action==='reset_open_play')setLinks(list=>list.filter(link=>link.label==='Projector'));if(action==='judge')setGame(g=>!g||g.id!==id?g:({...g,version:Math.max(g.version,next.version??g.version),my_marks:{...g.my_marks,[extra.entry]:extra.marks}}));if(['publish','pause','resume','start_tournament','save_reps','end','reset'].includes(action))await load()})}
  function issue(role,seat){run(async()=>{const result=await postOfficial(eventPath(id),{action:'issue',role,seat});const label=role==='display'?'Projector':game.teams[seat].name;setLinks(l=>[...l.filter(x=>x.label!==label),{label,url:gameLink(id,result.token)}])})}
  function launchProjector() {
    const view = window.open('', 'dic-projector-' + id, 'popup,width=1280,height=720')
    if (!view) {
      setError('Allow pop-ups for this site, then launch the projector again.')
      return
    }
    const previous = links.find(link => link.label === 'Projector')
    if (previous) {
      view.location.replace(previous.url)
      return
    }
    run(async () => {
      try {
        const result = await postOfficial(eventPath(id), { action:'issue', role:'display' })
        const url = gameLink(id,result.token,true)
        setLinks(list => [...list.filter(link => link.label !== 'Projector'), {label:'Projector',url}])
        view.location.replace(url)
      } catch (error) {
        view.close()
        throw error
      }
    })
  }
  function change(t){setInitialParent('');if(t==='quest'&&host)load().catch(e=>setError(e.message));setTab(t);setId('');setCreating(false);setError('')}
  const sectionEvents = events.filter(event=>!event.rehearsal&&
    (tab==='results'?event.phase==='finished':event.scheduled_at))
    .sort((a,b)=>tab==='schedule'?a.scheduled_at.localeCompare(b.scheduled_at):0)
  const names = {quest:'DIC Quest',live:'DIC Kahoot',quran:'Qur’an Competition'}
  const playNow = () => run(async()=>{
    const next = await postOfficial('/events/',{kind:tab,name:names[tab],open_play:true})
    setId(next.id)
  })
  return <div className="cc-centre">
    <header className="cc-centre-title"><div><span>DAWANA · DIC ’26</span><h1>Competition Centre</h1><p>Host, judge and manage live competitions.</p></div><img src="/dawana-official-logo.png" alt="Dawana"/></header>
    <nav className="cc-tabs">{[['quest',names.quest,host],['live',names.live,host],['quran',names.quran,host||judge],['bank','Question Studio',canBank],['schedule','Schedule',host],['results','Results',host||judge]].filter(x=>x[2]).map(([t,l])=><button key={t} className={tab===t?'cc-tab-active':''} onClick={()=>change(t)}>{l}</button>)}</nav>
    {error&&<p className="cc-alert" role="alert">{error}</p>}{busy&&<p role="status">Saving…</p>}
    {tab==='bank'?<BankStudio user={user} run={run}/>:!id&&['schedule','results'].includes(tab)?<section className="cc-card">
      <h2>{tab==='schedule'?'Competition schedule':'Published results'}</h2>
      {!sectionEvents.length&&<p>{tab==='results'?
        'No results have been published yet. Completed official competitions will appear here.':
        'No competitions are scheduled yet. Set a start time when preparing an official competition.'}</p>}
      {sectionEvents        .map(event=><div className="cc-summary" key={event.id}><strong>{event.name}</strong>
          <span>{event.scheduled_at?new Date(event.scheduled_at).toLocaleString('en-NG',{timeZone:'Africa/Lagos'}):event.phase}</span>
          <Btn onClick={()=>{setTab(event.kind);setId(event.id)}}>{event.phase==='finished'?'View results':'Open session'}</Btn></div>)}
    </section>:<>
      <div className="cc-workspace-head">
        <div>
          <h2>{names[tab]}</h2>
          <p>{game?.open_play?'Open play · Sample entries and separate results.':
            ({quest:'70% general knowledge · 30% camp materials.',live:'Play anytime with a PIN or QR code.',quran:'Individual recitation and private judging.'})[tab]}</p>
        </div>
        <div className="cc-actions">
          {host&&!id&&!creating&&(tab==='quest'||(tab==='quran'&&judge))&&
            <Btn primary disabled={busy} onClick={playNow}>Play now</Btn>}
          {host&&!id&&['live','quran'].includes(tab)&&
            !(tab==='quran'&&events.some(e=>!e.rehearsal&&e.guided&&e.phase!=='finished'))&&
            <Btn primary={tab==='live'} onClick={()=>{setId('');setCreating(!creating)}}>{creating?'Cancel':tab==='quran'?'Open official registration':'New game'}</Btn>}
          {id&&game?.open_play&&host&&<Btn disabled={busy} onClick={()=>{
            if(window.confirm('Start over and clear this game’s scores and progress?'))action('reset_open_play')
          }}>Start over</Btn>}
          {id&&<Btn onClick={()=>change(tab)}>Back to competitions</Btn>}
        </div>
      </div>
      {!id&&tab==='quest'&&host&&<>
        {canBank&&<Btn onClick={()=>change('bank')}>Upload or review questions</Btn>}
        {!roster?<p>Loading classes…</p>:!roster.classes.length?<p>No active camp classes found.</p>:
          <div className="cc-quest-classes">{roster.classes.map(item=><QuestClass key={item.id} item={item}
            counts={roster.readiness?.[item.name]} busy={busy} open={setId}
            event={roster.quests?.[item.id]||events.find(e=>!e.rehearsal&&e.kind==='quest'&&e.class_label===item.name)}
            create={data=>run(async()=>{const next=await postOfficial('/events/',data);setId(next.id);await load()})}/>)}</div>}
      </>}
      {!id&&!creating&&tab!=='quest'&&<div className="cc-event-list">{events.filter(e=>!e.rehearsal&&e.kind===tab).map(e=><article className="cc-card cc-event" key={e.id}><div><small className="cc-event-status">{e.phase.replaceAll('_',' ')}</small><h3>{e.name}</h3><p>{e.class_label||(e.kind==='live'?'Audience game':'Individual competition')}{e.scheduled_at?' · '+new Date(e.scheduled_at).toLocaleString('en-NG',{timeZone:'Africa/Lagos'}):' · Not scheduled'}</p></div><Btn onClick={()=>setId(e.id)}>{e.phase==='finished'?'View results':['lobby','ready'].includes(e.phase)?'Open session':'Resume session'}</Btn></article>)}{!events.some(e=>!e.rehearsal&&e.kind===tab)&&<Card title={tab==='live'?'No games yet':'No competitions yet'}><p>{tab==='live'?'Choose New game to open a lobby.':host?'Create a competition when its details are ready.':'Your assigned competitions will appear here.'}</p></Card>}</div>}
      {id&&game?.kind==='live'&&game.phase==='finished'&&game.parent&&<Btn primary onClick={()=>{change(events.find(e=>e.id===game.parent)?.kind||'quest');setId(game.parent)}}>Return to paused competition</Btn>}
      {id&&game?.kind==='quran'&&!game.guided&&game.phase==='ready'&&!game.paused&&host&&<div className="cc-actions"><Btn onClick={()=>setEditingSetup(v=>!v)}>{editingSetup?'Cancel edit':'Edit categories, contestants and criteria'}</Btn></div>}
      {id&&game?.kind==='quran'&&!game.guided&&game.phase==='ready'&&editingSetup?<CreateEvent key={game.id+'-edit'} kind="quran" editingGame={game} roster={roster} events={events} create={async data=>{if(await action('update_setup',data))setEditingSetup(false)}}/>:id&&game?.phase==='draft'?<QuestDraft key={game.id} game={game} roster={roster} action={action}/>:id&&game?<><RecitationDesk game={game} action={action} busy={busy} host={host}/><div className={host?'cc-match-workspace':''}>{host&&<HostControls key={game.id} game={game} action={action} issue={issue} links={links} roster={roster} run={run} launchProjector={launchProjector} projectorOnline={projectorOnline} busy={busy} onNewLive={()=>{change('live');setInitialParent(game.id);setCreating(true)}}/>}{game.kind!=='quran'&&<CompetitionStage game={game} role="host"/>}</div>{(game.rehearsal||!host)&&<MarkForm game={game} action={action} busy={busy}/>}</>:id?<p>Loading competition…</p>:host&&roster&&creating&&tab==='quran'?<OpenRegistration roster={roster} busy={busy} create={data=>run(async()=>{const next=await postOfficial('/events/',data);setCreating(false);setId(next.id);await load()})}/>:host&&roster&&creating?<CreateEvent initialParent={initialParent} key={tab} kind={tab} roster={roster} events={events} busy={busy} openBank={canBank?()=>change('bank'):undefined} create={data=>run(async()=>{const next=await postOfficial('/events/',data);await load();setCreating(false);setId(next.id)})}/>:null}
    </>}
  </div>
}
