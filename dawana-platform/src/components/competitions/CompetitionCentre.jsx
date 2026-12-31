import { Link, useNavigate, useParams } from 'react-router-dom'
import { OpenRegistration, RecitationDesk, MarkForm } from './Recitation'
import {VoiceRehearsal} from './VoiceRehearsal'
import { cloneElement, useEffect, useId, useRef, useState } from 'react'
import CompetitionStage from './CompetitionStage'
import { createRefreshLoop, openCompetitionWakeup, competitionRefreshDelay } from './questSync'
import { primeCompetitionCsrf } from '../../services/operationsApi'
import { createStatePoll, competitionPollDelay, eventPath, gameLink, getOfficial, hifzParticipantLink, judgeInviteLink, sharedJudgeLink, hifzReportUrl, joinLink, postOfficial } from './competitionApi'
import { headers, parseCompetitionImport, workbookRowsToCsv } from '../../services/competitionImport'
import {KahootTiles, KahootPapers} from './KahootPapers'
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
      <details><summary>Class question readiness</summary>{Object.entries(readiness).map(([name,r])=><p key={name}><b>{name}</b> · {r.eligible!=null&&<>{r.eligible} approved in pool ({r.eligible_general} general, {r.eligible_camp} camp materials) · {r.eligible_ties} approved tie-breakers · </>}{r.allocated?<>{r.primary} allocated · {r.ties} remaining tie-breakers</>:<>{r.general}/{r.required*7/10} general · {r.camp}/{r.required*3/10} camp materials · {r.primary}{r.required!=null?' / '+r.required:''} available for allocation · {r.ties} / {r.matches||7} eligible tie-breakers</>}{r.required==null?' · Set tournament length to calculate requirement':''}</p>)}</details>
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

function QuestBracket({pairs, matches=[]}) {
  if (!pairs.length) return null
  return <div className="cc-bracket">
    {['Quarter-finals', 'Semi-finals', 'Final'].map((round, index)=>{
      const start = [0, 4, 6][index]
      const size = [4, 2, 1][index]
      return <section key={round}>
        <h3>{round}</h3>
        {Array.from({length:size},(_,slot)=>{
          const match = start + slot
          const pair = pairs[match]
          const result = matches.find((item, index) => (item.fixture ?? index) === match)
          return <div className="cc-fixture" key={match} aria-label={round+' match '+(slot+1)}>
            {(pair||Array.from({length:2},()=>null)).map((team,side)=><div key={team?.id??side}
              className={result?.winner.id===team?.id&&result?'cc-fixture-winner':undefined}>
              <span>{team?.name||'Winner of match '+(index===1?slot*2+side+1:side+5)}</span>
              {result&&<strong>{result.scores[side]}</strong>}
            </div>)}
          </div>
        })}
      </section>
    })}
  </div>
}

export function QuestFixturePicker({game,busy,action}) {
  const ready = game.available_fixtures?.filter(slot=>slot!==game.match) || []
  if (game.single_match || game.phase==='finished' || !ready.length) return null
  return <section aria-label="Choose ready fixture">
    <h3>Play another fixture</h3><p>Only unplayed matches can be switched. Existing results and question allocations are preserved.</p>
    <div className="cc-actions">{ready.map(slot=><Btn key={slot} disabled={busy} onClick={()=>action('switch_fixture',{fixture:slot})}>{game.pairings[slot].map(team=>team.name).join(' vs ')}</Btn>)}</div>
  </section>
}

function QuestClasses({roster, busy, open, create}) {
  const [settings,setSettings]=useState({})
  const order = ["Ta'lim",'Tahdheeb Lower','Tahdheeb Upper',"Da'wah"]
  const classes = order.map(name=>roster.classes.find(item=>item.name===name)).filter(Boolean)
  const houses = roster.houses || []
  const available = houses.length===8&&houses.filter(h=>h.gender==='female').length===4&&houses.filter(h=>h.gender==='male').length===4
  const pairings = available ? [0,2,4,6].map(start=>houses.slice(start,start+2)) : []
  return <>
    <div className="cc-quest-classes">
      {classes.map(item=>{
        const event = roster.quests?.[item.id]
        const counts = roster.readiness?.[item.name]
        const senior = /upper|da.wah/i.test(item.name)
        const options = settings[item.id] || {questions:roster.quest_questions||20,direct_seconds:senior?60:30,steal_seconds:senior?30:15}
        const update = (key,value)=>setSettings(current=>({...current,[item.id]:{...options,[key]:Number(value)}}))
        const perMatch = options.questions
        const validTiming = [options.direct_seconds,options.steal_seconds].every(v=>Number.isInteger(v)&&v>=5&&v<=3600)
        const shortfalls = counts && [
          [perMatch * 49 / 10 - counts.general, 'general'],
          [perMatch * 21 / 10 - counts.camp, 'camp'],
          [7 - counts.ties, 'tie-breaker'],
        ].filter(([remaining]) => remaining > 0).map(([remaining, source]) => remaining + ' ' + source)
        const ready = shortfalls?.length === 0
        const bankStatus = counts ? ready ? 'Ready to play' : 'Questions needed · ' + shortfalls.join(', ') : 'Question bank unavailable'
        const existing = event && event.phase!=='draft'
        return <article className="cc-card cc-quest-class" key={item.id}>
          <h3>{item.name}</h3>
          <p>{existing ? (event.phase==='finished'?'Tournament complete':event.paused?'Match paused':'Tournament in progress') : bankStatus}</p>
          <Fields>
            <Field label="Questions per match"><select value={options.questions} onChange={e=>update('questions',e.target.value)}>{[10,20,30].map(n=><option key={n} value={n}>{n}</option>)}</select></Field>
            <Field label="Answer time (sec)"><input type="number" min={5} max={3600} value={options.direct_seconds||''} onChange={e=>update('direct_seconds',e.target.value)}/></Field>
            <Field label="Steal time (sec)"><input type="number" min={5} max={3600} value={options.steal_seconds||''} onChange={e=>update('steal_seconds',e.target.value)}/></Field>
          </Fields>
          <div className="cc-actions">
            <Btn primary disabled={busy||(!existing&&(!available||!ready||!validTiming))}
              onClick={()=>existing?open(event.id):create(item,false,options)}>
              {existing?(event.phase==='finished'?'View results':event.paused?'Return to paused match':'Open official match'):'Start tournament'}
            </Btn>
            <Btn disabled={busy||!available||!validTiming} onClick={()=>create(item,true,options)}>Play separate match</Btn>
          </div>
        </article>
      })}
    </div>
    <details className="cc-card cc-quest-draw" open={!available || undefined}>
      <summary>Opening draw</summary>
      <p>The same house pairings apply to each class. Match winners advance automatically.</p>
      {available ? <QuestBracket pairs={pairings}/> : <p role="status">The draw needs four active boys’ houses and four active girls’ houses.</p>}
    </details>
  </>
}

function CreateEvent({ initialParent, kind, roster, events, create, editingGame, openBank, busy, canUpload, canApprove, onUploaded }) {
  const [name,setName]=useState(editingGame?.name|| (kind==='live'?'DIC Kahoot':'Qur’an competition'))
  const [date,setDate]=useState('')
  const [parent,setParent]=useState(initialParent||'')
  const [mode,setMode]=useState(initialParent?'intermission':'standalone')
  const [classId,setClassId]=useState('')
  const [ranked,setRanked] = useState(false)
  const [format,setFormat]=useState('classic')
  const [presentation,setPresentation]=useState('standard')
  function chooseFormat(choice) {
    setFormat(choice)
    setCount(choice==='sprint'?12:15)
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
  const [gameTopic,setGameTopic]=useState(initialParent?'':null)
  const [liveDifficulty,setLiveDifficulty]=useState('')
  const [allowQuestionReuse,setAllowQuestionReuse]=useState(false)
  const selectedClass = roster.classes.find(item=>String(item.id)===String(classId))
  const bankBase = mode==='classroom' ? selectedClass && 'live:'+selectedClass.name : 'live'
  const bankKey = bankBase && (gameTopic ? bankBase+'|'+gameTopic : bankBase)
  const availability = (allowQuestionReuse || !ranked) ? roster.kahoot_availability : roster.ranked_kahoot_availability
  const byDifficulty = bankKey && roster.kahoot_pool_stats?.[bankKey]
  const pool = byDifficulty?.[liveDifficulty]
  const available = byDifficulty ? (pool?.[(allowQuestionReuse || !ranked) ? 'available' : 'unused'] ?? 0) : bankKey && availability ? (availability[bankKey] ?? 0) : null
  const shortOnQuestions = kind==='live' && available!==null && available!==undefined && available<Number(count)
  const submit=e=>{
    e.preventDefault()
    let data={kind,name,scheduled_at:date?date+':00+01:00':null}
    if(kind==='live')data={...data,format,counts_toward_leaderboard:ranked,difficulty:liveDifficulty,allow_question_reuse:allowQuestionReuse,mode,parent:mode==='intermission'?parent:null,class_id:mode==='classroom'?number(classId):null,questions:number(count),seconds:number(seconds),accuracy_points:number(accuracyPoints),speed_points:number(speedPoints)}
    if(kind==='live'&&gameTopic)data.question_topic=gameTopic
    if(kind==='live')data.presentation=presentation
    if(kind==='quran')data={...data,categories,criteria:Object.fromEntries(criteria.map(c=>[c.name.trim(),number(c.marks)])),portions:Object.fromEntries(cats.map(c=>[c.name.trim(),c.portion])),judge_ids:judgeIds,judges:number(judges),entries}
    create(data)
  }
  if (kind==='live') {
    const validSettings = name.trim() && Number.isInteger(Number(count)) && count>=1 && count<=50 && seconds>=5 && seconds<=3600 &&
      accuracyPoints>=1 && accuracyPoints<=1000 && speedPoints!=='' && speedPoints>=0 && speedPoints<=1000
    const needsTarget = (mode==='classroom'&&!classId) || (mode==='intermission'&&!parent)
    if(gameTopic===null)return <section className="cc-kahoot-picker" aria-labelledby="cc-kahoot-picker-title"><h2 id="cc-kahoot-picker-title">Choose a game</h2><KahootTiles choose={(topic,title)=>{setGameTopic(topic);setName(title)}}/></section>
    const withUpload=Boolean(canUpload&&bankBase&&gameTopic&&gameTopic!=='mixed')
    return <div className={'cc-kahoot-create-workspace'+(withUpload?' cc-kahoot-create-with-upload':'')}><Card title={name||'New game'} className="cc-kahoot-setup">
      <Btn onClick={()=>{setGameTopic(null);setLiveDifficulty('')}}>Choose another game</Btn>
      <form onSubmit={submit}>
        <fieldset className="cc-mode-set">
          <legend>Game format</legend>
          <div className="cc-format-options">
            <label><input type="radio" name="game-format" checked={format==='classic'} onChange={()=>chooseFormat('classic')}/><span>Classic</span></label>
            <label><input type="radio" name="game-format" checked={format==='sprint'} onChange={()=>chooseFormat('sprint')}/><span>Sprint</span></label>
          </div>
        </fieldset>
        <Fields>
          <Field label="Questions"><input required type="number" min={1} max={50} value={count} onChange={e=>setCount(e.target.value)}/></Field>
          <Field label="Seconds per question"><input required type="number" min={5} max={3600} value={seconds} onChange={e=>setSeconds(e.target.value)}/></Field>
        </Fields>
        <div className="cc-kahoot-defaults">
          <p>{mode==='classroom'?selectedClass?.name||'Classroom':mode==='intermission'?'Intermission':'Public audience · anyone with the PIN'} <span aria-hidden="true">·</span> {ranked?'Counts toward camper leaderboard':'No camper points'}</p>
        </div>
        {pool&&<p className="cc-bank-availability">{pool.approved} approved · {pool.unused} unused · {pool.available} available now</p>}
        {shortOnQuestions&&<div className="cc-bank-availability" role="status">
          <p>{available} approved questions available{pool ? ' ('+pool.approved+' in this pool)' : ''}. Choose fewer questions, explicitly allow reuse in Game options, or approve more in Question Studio.</p>
          {openBank&&<Btn onClick={openBank}>Open Question Studio</Btn>}
        </div>}
        <details className="cc-kahoot-options">
          <summary>Game options</summary>
          <div className="cc-kahoot-option-fields">
            <label className="cc-ranked-option"><input type="checkbox" checked={presentation==='grand_finale'} onChange={e=>setPresentation(e.target.checked?'grand_finale':'standard')}/><span><strong>Grand Finale</strong><small>Celebratory stage, rankings and podium.</small></span></label>
            <label className="cc-ranked-option"><input type="checkbox" checked={ranked} onChange={e=>setRanked(e.target.checked)}/>
              <span><strong>Count toward camper leaderboard</strong><small>Signed-in campers can earn up to 10 points after the podium reveal.</small></span>
            </label>
            <Field label="Question difficulty"><select value={liveDifficulty} onChange={e=>setLiveDifficulty(e.target.value)}><option value="">Any difficulty</option>{Object.keys(byDifficulty||{}).filter(Boolean).sort().map(x=><option key={x} value={x}>{x}</option>)}</select></Field>
            {ranked&&<label className="cc-ranked-option"><input type="checkbox" checked={allowQuestionReuse} onChange={e=>setAllowQuestionReuse(e.target.checked)}/><span><strong>Allow previously used questions if needed</strong><small>New questions come first. Questions reserved for a live game stay excluded.</small></span></label>}
            <Field label="Who can join"><select value={mode} onChange={e=>{setMode(e.target.value);setLiveDifficulty('')}}>
              <option value="standalone">Public audience (anyone with the PIN)</option>
              <option value="classroom">One camp class</option>
              <option value="intermission">During a paused competition</option>
            </select></Field>
            {mode==='classroom'&&<Field label="Camp class"><select required value={classId} onChange={e=>{setClassId(e.target.value);setLiveDifficulty('')}}>
              <option value="">Select class</option>{roster.classes.map(x=><option key={x.id} value={x.id}>{x.name}</option>)}
            </select></Field>}
            {mode==='intermission'&&<Field label="Paused competition"><select required value={parent} onChange={e=>setParent(e.target.value)}>
              <option value="">Choose a paused competition</option>{events.filter(e=>['quest','quran'].includes(e.kind)&&e.paused&&e.phase!=='finished').map(e=><option value={e.id} key={e.id}>{e.name}{e.class_label?' · '+e.class_label:''}</option>)}
            </select></Field>}
            <Fields>
              <Field label="Game name"><input required value={name} onChange={e=>setName(e.target.value)}/></Field>

              <Field label="Correct answer points"><input required type="number" min={1} max={1000} value={accuracyPoints} onChange={e=>setAccuracyPoints(e.target.value)}/></Field>
              <Field label="Maximum speed bonus"><input required type="number" min={0} max={1000} value={speedPoints} onChange={e=>setSpeedPoints(e.target.value)}/></Field>
            </Fields>
          </div>
        </details>
        <Btn type="submit" primary disabled={busy||shortOnQuestions||needsTarget||!validSettings}>{busy?'Opening lobby…':'Open lobby'}</Btn>
      </form>
    </Card>{canUpload&&<KahootPapers key={bankBase+'|'+gameTopic} topic={gameTopic} bank={bankBase} canApprove={canApprove} onSaved={onUploaded}/>}</div>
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

export function JudgeInvitations({game,roster,run,busy,acceptGame}) {
  const storageKey = 'dic-host-judge-invites:' + game.id
  const [links,setLinks] = useState(()=>{
    try { return JSON.parse(sessionStorage.getItem(storageKey)) || {} } catch { return {} }
  })
  const sharedKey='dic-host-shared-judge:'+game.id
  const [shared,setShared] = useState(()=>{try{return JSON.parse(sessionStorage.getItem(sharedKey))}catch{return null}})
  const [copied,setCopied] = useState('')
  const [fallback,setFallback] = useState('')
  const [draft,setDraft] = useState(null)
  const [draftLead,setDraftLead] = useState(null)
  const [staffDraft,setStaffDraft]=useState(null)
  const ids=game.judge_ids||[]
  const labelFor=(id,index)=>game.judge_slots?.[id] || roster?.judges?.find(judge=>String(judge.id)===String(id))?.name || 'Judge '+(index+1)
  const currentRows=ids.map((id,index)=>({id,name:labelFor(id,index)}))
  const editable=game.question_scoring&&game.phase==='ready'&&!Object.keys(game.marks||{}).length
  const rows=draft??[...currentRows,...Array.from({length:Math.max(0,1-ids.length)},()=>({name:''}))]
  const lead=draftLead??Math.max(0,ids.findIndex(id=>String(id)===String(game.lead_id)))
  const filled=rows.every(row=>row.name.trim())
  const distinct=new Set(rows.map(row=>row.name.trim().toLowerCase())).size===rows.length
  const panelValid=rows.length>0&&rows.length<=10&&filled&&distinct
  const accessSignature=ids.map(id=>String(game.judge_access?.[id]?.id??'')).join(':')
  useEffect(()=>{setFallback('')},[accessSignature])
  const assignedStaff=staffDraft??ids.filter(id=>id>0)
  const namedCount=ids.filter(id=>id<0).length
  const canCopyAll=ids.length>0&&ids.every(id=>activeLink(id))
  // Capability values stay in this host tab only; active metadata never discloses
  // a passwordless link to another tab. Explicit regeneration is always possible.
  function save(next) {
    setLinks(next)
    try { sessionStorage.setItem(storageKey,JSON.stringify(next)) } catch { /* Keep valid invitations in memory. */ }
  }
  function activeLink(id) {
    const local=links[id], current=game.judge_access?.[id]
    return current?.id===local?.id ? local : null
  }
  async function copy(value,label) {
    try { await navigator.clipboard.writeText(value);setCopied(label);setFallback('') }
    catch {setFallback(value);setCopied('Select the invitation text below.')}
  }
  function savePanel(event) {
    event.preventDefault()
    if(!panelValid)return
    run(async()=>{
      const response=await postOfficial(eventPath(game.id),{
        action:'save_judge_panel',judges:rows.map(row=>({...(row.id!=null?{id:row.id}:{}),name:row.name.trim()})),lead_index:lead,
      })
      const next={...links}
      for(const [id,invite] of Object.entries(response.judge_invites||{})){
        next[id]={id:invite.judge_access_id,url:judgeInviteLink(game.id,invite.token)}
      }
      save(next);const {judge_invites,...state}=response;if(state.id)acceptGame?.(state);setDraft(null);setDraftLead(null);setCopied('Judges saved. Create the common judges’ link below.');setFallback('')
    })
  }
  function refreshInvitation(id,current) {
    run(async()=>{
      if(current){
        await postOfficial(eventPath(game.id),{action:'close_judge_invite',judge_id:id,access_id:current.id})
        const next={...links};delete next[id];save(next)
      }
      const issued=await postOfficial(eventPath(game.id),{action:'issue',role:'judge',judge_id:id})
      save({...links,[id]:{id:issued.judge_access_id,url:judgeInviteLink(game.id,issued.token)}})
      setCopied('Invitation ready.');setFallback('')
    })
  }
  function createShared() {
    run(async()=>{
      const response=await postOfficial(eventPath(game.id),{action:'issue_shared_judges'})
      const value={id:response.access_id,url:sharedJudgeLink(game.id,response.token),codes:response.codes}
      setShared(value)
      try {sessionStorage.setItem(sharedKey,JSON.stringify(value))}catch{/* in-memory fallback */}
      setCopied('Common judges’ link ready. Give each judge only their own code.')
      const fresh=await getOfficial(eventPath(game.id));acceptGame?.(fresh)
    })
  }
  const activeShared=shared?.id===game.shared_judge_access_id?shared:null
  const statusFor=id=>{
    const current=game.judge_access?.[id]
    if ((game.assessment_submissions||[]).includes(String(id))) return 'Assessment submitted'
    if ((game.assessment_complete||[]).includes(String(id))) return 'Ready to submit'
    return current?.recently_seen ? (game.current_id?'Judging in progress':'Connected') : 'Not connected'
  }
  return <section className="cc-judge-management" aria-label="Manage Judges">
    <h3>Manage Judges</h3>
    {editable&&<form onSubmit={savePanel}>
      <p>Use one desk for a collective score or add independent judges and choose a lead. No staff account is needed.</p>
      {filled&&!distinct&&<p role="alert">Enter a different name for each judge.</p>}
      <div className="cc-judge-slots">
        {rows.map((row,index)=><div className="cc-judge-slot" key={row.id??'new-'+index}>
          <Field label={'Judge '+(index+1)+' name'}><input required maxLength={80}
            value={row.name} readOnly={row.id!=null&&!game.judge_slots?.[row.id]}
            onChange={event=>setDraft(rows.map((item,n)=>n===index?{...item,name:event.target.value}:item))}/></Field>
          <label className="cc-judge-lead"><input type="radio" name={'lead-'+game.id} checked={lead===index}
            onChange={()=>setDraftLead(index)}/> Lead judge {index+1}</label>
          {index===rows.length-1&&index>0&&row.id==null&&<Btn onClick={()=>{setDraft(rows.slice(0,index));if(lead===index)setDraftLead(0)}}>Remove last judge</Btn>}
          {ids.length>0&&row.id<0&&game.judge_slots?.[row.id]&&<Btn disabled={busy||draft!==null||draftLead!==null} onClick={()=>{
            if(!window.confirm('Remove '+row.name+' from this panel? Their invitation will be revoked.'))return
            run(async()=>{
              const next=await postOfficial(eventPath(game.id),{action:'remove_judge_slot',judge_id:row.id})
              const remaining={...links};delete remaining[row.id];save(remaining);if(next.id)acceptGame?.(next);setFallback('');setCopied('Judge removed.')
            })
          }}>Remove judge</Btn>}
        </div>)}
      </div>
      <div className="cc-actions">
        {rows.length<10&&<Btn disabled={busy} onClick={()=>setDraft([...rows,{name:''}])}>Add judge</Btn>}
        <Btn type="submit" primary disabled={busy||!panelValid}>Save judges &amp; generate invitations</Btn>
        {(draft!==null||draftLead!==null)&&<Btn disabled={busy} onClick={()=>{setDraft(null);setDraftLead(null)}}>Cancel changes</Btn>}
      </div>
    </form>}
    {editable&&!game.live_practice&&(roster?.judges||[]).length>0&&<details><summary>Advanced: assign existing staff</summary>
      <p>Only if needed. Named passwordless judges are preserved. Choose the lead using the panel above.</p>
      {(roster.judges||[]).map(judge=><label className="cc-judge-lead" key={judge.id}><input type="checkbox"
        checked={assignedStaff.includes(judge.id)}
        disabled={busy||(!assignedStaff.includes(judge.id)&&assignedStaff.length+namedCount>=10)}
        onChange={event=>setStaffDraft(event.target.checked?[...assignedStaff,judge.id]:assignedStaff.filter(id=>id!==judge.id))}/>{judge.name}</label>)}
      <Btn disabled={busy||staffDraft===null||assignedStaff.length+namedCount>10||draft!==null||draftLead!==null} onClick={()=>run(async()=>{
        if(!window.confirm('Change staff assignments? Invitations for removed staff judges will be revoked.'))return
        const next=await postOfficial(eventPath(game.id),{action:'assign_judges',judge_ids:assignedStaff})
        if(next.id)acceptGame?.(next)
        const retained=Object.fromEntries(Object.entries(links).filter(([id])=>(next.judge_ids||[]).some(j=>String(j)===id)))
        if(next.id)save(retained)
        setStaffDraft(null);setFallback('');setCopied('Staff assignments saved.')
      })}>Save staff assignments</Btn>
    </details>}
    {ids.length>0&&game.question_scoring&&<section className="qr-common-judge-links">
      <div className="cc-judge-invitations-head"><strong>Judges’ link</strong>
        {game.phase!=='finished'&&<Btn disabled={busy||!ids.length} onClick={createShared}>{activeShared?'Renew shared link':'Create shared link'}</Btn>}
      </div>
      {activeShared&&<><div className="cc-actions"><Btn primary onClick={()=>copy(activeShared.url,'Judges’ link copied.')}>Copy judges’ link</Btn>
        <a href={activeShared.url} className="cc-button" target="_blank" rel="noreferrer">Open judges’ joining page</a></div>
        <small>Share one link with all judges; privately give each judge their own one-time code.</small>
        {ids.map((id,index)=><div key={id} className="cc-judge-row-title"><div><strong>{labelFor(id,index)}</strong><small>{statusFor(id)}</small></div>
          {activeShared.codes[id]&&<Btn onClick={()=>copy(activeShared.codes[id],'Code copied for '+labelFor(id,index))}>Copy private code</Btn>}</div>)}
      </>}
      {!activeShared&&ids.map((id,index)=><div key={id} className="cc-judge-row-title"><strong>{labelFor(id,index)}</strong><small>{statusFor(id)}</small></div>)}
    </section>}
    {ids.length>0&&<details><summary>Advanced: individual invitations</summary><div className="cc-judge-invitations-head">
      <strong>Individual invitations</strong>
      <Btn disabled={busy||!canCopyAll} onClick={()=>copy(ids.map((id,index)=>labelFor(id,index)+': '+activeLink(id).url).join('\n\n'),'All invitations copied.')}>Copy all invitations</Btn>
    </div>
    <ul className="cc-judge-invites">{ids.map((id,index)=>{
      const label=labelFor(id,index),current=game.judge_access?.[id],link=activeLink(id)
      const submitted=(game.assessment_submissions||game.judge_submissions)?.some(judge=>String(judge)===String(id))
      const complete=game.assessment_complete?.some(judge=>String(judge)===String(id))
      return <li key={id}>
        <div className="cc-judge-row-title"><strong>{label}{String(game.lead_id??ids[0])===String(id)?' · Lead':''}</strong>
          <small>{submitted?'Submitted':complete?'Assessment incomplete: ready to submit':current?.recently_seen?'Connected · Judging in progress':current?'Disconnected':'Not connected · No invitation'}</small></div>
        <div className="cc-actions">
          {link&&<><Btn disabled={busy} onClick={()=>copy(link.url,'Invitation copied for '+label+'.')}>Copy invitation</Btn>
            <a className="cc-button" href={link.url} target="_blank" rel="noreferrer">Open desk</a></>}
          {game.phase!=='finished'&&<Btn disabled={busy} onClick={()=>refreshInvitation(id,current)}>{current?'Regenerate invitation':'Create invitation'}</Btn>}
          {current&&<Btn disabled={busy} onClick={()=>run(async()=>{
            await postOfficial(eventPath(game.id),{action:'close_judge_invite',judge_id:id,access_id:current.id})
            const next={...links};delete next[id];save(next);setCopied('Invitation revoked for '+label+'.');setFallback('')
          })}>Revoke invitation</Btn>}
        </div>
        {current&&!link&&<p>Invitation active in another tab. Regenerate if you need a new copy.</p>}
      </li>
    })}</ul></details>}
    {copied&&<p role="status">{copied}</p>}
    {fallback&&<Field label="Invitation text"><textarea readOnly value={fallback} onFocus={event=>event.target.select()}/></Field>}
  </section>
}

export function QuranResults({game,roster}) {
  const [category,setCategory]=useState('')
  const rows=(game.results||[]).filter(r=>!category||r.category===category)
  const selected=(game.entries||[]).filter(r=>!category||r.category===category)
  const remaining=selected.filter(r=>!rows.some(row=>row.id===r.id))
  const allRows=[...rows,...remaining]
  return <section className="qr-result-panel">
    <h3>{game.rehearsal?'Practice results · Not official':game.phase==='finished'?'Published results':'Private provisional results'}</h3>
    <label className="cc-field">Category<select value={category} onChange={e=>setCategory(e.target.value)}><option value="">All categories</option>{(game.categories||[]).map(c=><option key={c}>{c}</option>)}</select></label>
    <p>{rows.length}/{selected.length} contestants assessed</p>
    <div className="qr-result-scroll"><table><thead><tr><th>Rank</th><th>Contestant</th><th>House</th><th>Category</th><th>Score</th><th>Submission</th></tr></thead><tbody>{allRows.map(r=><tr key={r.id}>
      <td>{r.rank??'—'}</td><td>{r.name}</td><td>{roster?.campers?.find(c=>c.id===r.id)?.house_name||'—'}</td><td>{r.category}</td><td>{r.score==null?'Pending':r.score+'/100'}{r.questions_answered!=null&&<small> · {r.questions_answered}/{r.questions_allocated} questions</small>}</td><td>{game.absent?.includes(r.id)?'Absent':Object.keys(game.marks?.[r.id]||{}).length+'/'+game.judges}</td>
    </tr>)}</tbody></table></div>
    {roster?.edition&&<div className="cc-actions"><a className="cc-button" href={hifzReportUrl(game.id,roster.edition,'xlsx',category)}>Download Excel</a>
      <a className="cc-button" href={hifzReportUrl(game.id,roster.edition,'pdf',category)}>Download PDF</a>
      <a className="cc-button" target="_blank" rel="noreferrer" href={hifzReportUrl(game.id,roster.edition,'print',category)}>Print results</a></div>}
  </section>
}

import {Timing} from './EarnedDesk'
import {GameTools} from './GameTools'

function HostControls({game,action,issue,links,roster,run,onNewLive,createProjectorLink,closeProjectorLink,projectorUrl,busy,acceptGame}){
  const [projectorCopied,setProjectorCopied]=useState(false)
  const [audio,setAudio]=useState('')
  const [correction,setCorrection]=useState({seat:0,score:0,reason:''})
  const [judgeEdit,setJudgeEdit]=useState(null)
  const [assigned,setAssigned]=useState(null)
  const [deductions,setDeductions]=useState({})
  const [regions,setRegions]=useState({})
  useEffect(()=>()=>{if(audio)URL.revokeObjectURL(audio)},[audio])
  const phase=game.phase
  const click=(a,label,disabled=false)=> <Btn onClick={()=>action(a)} disabled={disabled||busy} primary={['reveal_question','resolve','next','start_match','start','publish'].includes(a)}>{label}</Btn>
  const ended=game.deadline!=null && game.server_time>=game.deadline
  const judgeDeskUrl = '/dic/competition/judges/'+game.id
  const nextPlace = game.podium_size - (game.podium?.length || 0)
  return <div className="cc-control-grid">
    <Card title="Session access" className="cc-session-access">
      <div className="cc-actions">
        {projectorUrl ? <>
          <Btn primary onClick={()=>run(async()=>{
            await navigator.clipboard.writeText(projectorUrl)
            setProjectorCopied(true)
          })}>Copy projector link</Btn>
          <a className="cc-button" href={projectorUrl} target="_blank" rel="noreferrer">Open projector</a>
        </> : !game.projector_access_id && !game.ended_early &&
          <Btn primary disabled={busy} onClick={createProjectorLink}>Create projector link</Btn>}
        {game.projector_access_id && <Btn disabled={busy} onClick={async()=>{
          if (await closeProjectorLink()) setProjectorCopied(false)
        }}>Close projector link</Btn>}
      </div>
      {game.projector_access_id && !projectorUrl &&
        <p>A projector link is active. Close it to create a new one.</p>}
      {projectorUrl && <details><summary>Show projector URL</summary><Field label="Share this link with the projector operator">
        <input readOnly value={projectorUrl} onFocus={event=>event.target.select()}/>
      </Field></details>}
      {projectorCopied && <p role="status">Projector link copied.</p>}
      {game.kind==='quran'&&<div className="cc-actions">
        {game.question_scoring&&phase!=='finished'&&<Btn disabled={busy} onClick={()=>issue('participant')}>{links.some(l=>l.label==='Participant')?'Renew contestant link':'Create reusable contestant link'}</Btn>}
        {links.filter(l=>l.label==='Participant').map(l=><div className="cc-actions" key={l.label}><Btn primary onClick={()=>run(()=>navigator.clipboard.writeText(l.url))}>Copy contestant link</Btn><a className="cc-button" href={l.url} target="_blank" rel="noreferrer">Open contestant</a></div>)}
        {game.can_judge&&<a className="cc-button" href={judgeDeskUrl} target="_blank" rel="noreferrer">Open my Judges’ Desk</a>}

      </div>}
      {game.kind==='quran'&&<JudgeInvitations key={game.id} game={game} roster={roster} run={run} busy={busy} acceptGame={acceptGame}/>}
      {game.kind==='live'&&game.mode==='classroom'&&<p>Camper Portal · My Day · PIN {game.pin}</p>}
      {game.kind==='live'&&game.mode!=='classroom'&&game.pin&&<div className="cc-actions cc-kahoot-invite">
        <a href={joinLink(game.pin)} target="_blank" rel="noreferrer">Join Kahoot · PIN {game.pin}</a>
        <p>Audience: open the public DIC page and tap Join Kahoot, or scan the QR code. {game.counts_toward_leaderboard ? 'Ranked game.' : 'No camper points.'}</p>
        <Btn onClick={()=>run(()=>navigator.clipboard.writeText(joinLink(game.pin)))}>Copy invite link</Btn>
      </div>}
      <details><summary>{game.kind==='quest'?'House links and audio':'More session links'}</summary><div className="cc-actions">
      {game.kind==='quest'&&phase!=='finished'&&[0,1].map(i=><Btn key={i} onClick={()=>issue('seat',i)}>{game.teams[i].name} team link</Btn>)}
      {links.filter(l=>game.kind==='quest'?l.match===game.match:l.label!=='Participant').map(l=><div className="cc-link" key={l.label}><b>{l.label}</b><input readOnly value={l.url} onFocus={e=>e.target.select()}/><Btn onClick={()=>run(()=>navigator.clipboard.writeText(l.url))}>Copy</Btn><a href={l.url} target="_blank" rel="noreferrer">Open</a></div>)}
      {game.kind==='quest'&&<><h3>Optional voice-only audio</h3><p>Choose an approved vocals-only nasheed. No audio is included or played automatically.</p><input type="file" accept="audio/*" onChange={e=>setAudio(e.target.files[0]?URL.createObjectURL(e.target.files[0]):'')}/>{audio&&<audio controls src={audio}/>}</>}
      </div></details>
    </Card>
    <Card title="Games master" className="cc-command-card">
      {game.earned&&phase!=='finished'&&<Timing key={game.current_id||'session'} game={game} action={action} busy={busy}/>}
      {game.question_scoring&&phase!=='finished'&&!game.paused&&<details><summary>Restart Qur’an session</summary>
        <p>Archive marks for {Object.keys(game.marks||{}).length} contestants and reset all rounds. Keep {game.entries.length} contestants, passages and judges. Use earned scoring.</p>
        <Btn disabled={busy} onClick={()=>{
          const reason=window.prompt('Reason for restarting all recitations')
          if(reason?.trim()&&window.confirm('Archive this competition and restart every contestant?'))action('restart_hifz',{reason,confirmed:true})
        }}>Archive and restart</Btn>
      </details>}
      <GameTools game={game} action={action} busy={busy}/>
      {game.kind==='quest'&&<>
        {phase!=='finished'&&(game.paused?click('resume','Resume match'):click('pause','Pause match'))}
        {game.paused&&!game.rehearsal&&<Btn onClick={onNewLive}>Start a Kahoot break</Btn>}
        {phase==='selection'&&click('reject_selection','Return to board')}
        {game.question&&<p className="cc-private-key">Answer key · {'ABCD'[game.question.correct]} · {game.question.options[game.question.correct]}</p>}
        {!game.single_match&&!game.preliminaries&&game.pairings&&<details><summary>View tournament bracket</summary>
          <QuestBracket pairs={game.pairings} matches={game.matches}/>
        </details>}
        <QuestFixturePicker game={game} busy={busy} action={action}/>
        <details><summary>More match options</summary>{!game.rehearsal&&phase!=='finished'&&click('add_ties','Refresh approved tie-breaker reserve')}<h3>Audited score correction</h3><Fields><Field label="House"><select value={correction.seat} onChange={e=>setCorrection(x=>({...x,seat:number(e.target.value)}))}>{game.teams.map((t,i)=><option value={i} key={t.id}>{t.name}</option>)}</select></Field>
          <Field label="Corrected score"><input type="number" min={0} value={correction.score} onChange={e=>setCorrection(x=>({...x,score:number(e.target.value)}))}/></Field></Fields>
          <Field label="Reason"><input value={correction.reason} onChange={e=>setCorrection(x=>({...x,reason:e.target.value}))}/></Field><Btn disabled={!correction.reason} onClick={()=>action('correct',correction)}>Record correction</Btn></details>
      </>}
      {game.kind==='live'&&<div className="cc-actions">{(phase==='lobby'||phase==='leaderboard'||phase==='reveal'&&!game.format)&&click('start',phase==='lobby'?'Start game':game.index+1===game.count?(game.format?'Prepare podium':'Finish game'):'Next question',!!game.format&&phase==='lobby'&&!game.players)}
        {phase==='question'&&game.format==='sprint'&&(game.paused?click('resume','Resume sprint'):click('pause','Pause sprint',ended))}
        {phase==='question'&&game.format!=='sprint'&&(game.paused?click('resume','Resume timer'):<>{click('pause','Pause timer',ended)}{click('resolve','Reveal results',!ended && !(game.format==='classic'&&game.players>0&&game.answered===game.players))}</>)}
        {game.format==='classic'&&phase==='reveal'&&click('leaderboard','Show leaderboard')}
        {phase==='finale'&&nextPlace>0&&click('reveal_place',['Reveal champion','Reveal second place','Reveal third place'][nextPlace-1])}
        {!game.counts_toward_leaderboard&&!game.rehearsal&&<Btn disabled={busy||(phase==='lobby'&&!game.players)} onClick={()=>{
          if (window.confirm('Start a fresh lobby? This clears the scores, draws questions and gives everyone a new PIN.')) action('reset')
        }}>{phase==='finished'?'Play again':'Reset game'}</Btn>}
        {['lobby','reveal'].includes(phase)&&<Btn onClick={()=>{if(window.confirm('Close this Kahoot session now?'))action('end')}}>End session</Btn>}<p>{phase==='lobby'?(game.players?game.players+' joined':'Waiting for players to join with the PIN.'):((game.answered||0)+' / '+game.players+' answers saved')}{game.counts_toward_leaderboard ? ' · Ranked' : ''}</p></div>}
      {game.question_scoring&&game.passage&&Array.isArray(game.judge_submissions)&&<details>
        <summary>Individual judge assessments</summary>
        <div className="cc-judge-assessments">{(game.judge_ids||[]).map((id,index)=>{
          const assessment=game.judge_assessments?.[id]
          const submitted=game.judge_submissions.some(judge=>String(judge)===String(id))
          return <article key={id}>
            <div className="cc-judge-row-title"><strong>{game.judge_slots?.[id]||roster?.judges?.find(judge=>String(judge.id)===String(id))?.name||'Judge '+(index+1)}</strong><small>{submitted?'Submitted':'Waiting'}</small></div>
            {assessment&&<><dl>{Object.entries({...assessment.scores,...(assessment.voice==null?{}:{Voice:assessment.voice})}).map(([criterion,score])=><div key={criterion}><dt>{criterion}</dt><dd>{score}</dd></div>)}</dl>
              <small>{assessment.actions?.length||0} recorded deductions</small>
              {!!assessment.actions?.length&&<ul>{assessment.actions.map((mark,index)=><li key={mark.id||index}>{String(mark.kind||'deduction').replaceAll('_',' ')}{mark.cursor!=null?' · word '+(mark.cursor+1):''}</li>)}</ul>}</>}
          </article>
        })}</div>
      </details>}
      {game.kind==='quran'&&game.guided&&!game.rehearsal&&phase==='ready'&&<>
        {!game.question_scoring&&game.judge_ids?.length>0&&click('enable_live_hifz','Enable live Hifz')}
        {game.question_scoring&&<details><summary>Passage distribution</summary>
          {game.categories.map((category,index)=>{
            const parts=[4,3,2][index]
            if(!parts)return null
            const values=regions[category]||game.distribution?.[category]||Array(parts).fill('anywhere')
            const hasEntries=game.entries?.some(entry=>entry.category===category)
            return <form key={category} onSubmit={event=>{event.preventDefault();action('configure_distribution',{category,regions:values})}}>
              <h3>{category}</h3>
              {hasEntries?<p>Distribution is locked after registration in this category.</p>:<>
                <div className="cc-fields">{values.map((region,position)=><label key={position} className="cc-field">Passage {position+1} in each juz
                  <select value={region} onChange={event=>setRegions(previous=>({...previous,[category]:values.map((value,n)=>n===position?event.target.value:value)}))}>
                    <option value="anywhere">Anywhere</option><option value="beginning">Beginning</option><option value="middle">Middle</option><option value="end">End</option>
                  </select></label>)}</div>
                <button className="cc-button" type="submit" disabled={busy}>Save distribution</button>
              </>}
            </form>
          })}
        </details>}
        {game.question_scoring&&!game.earned&&<details><summary>Deduction values</summary>
          <form onSubmit={event=>{event.preventDefault();action('configure_deductions',{deductions:Object.fromEntries(Object.entries(game.deductions||{hesitation:.5,self_correction:1,judge_correction:2,minor_tajweed:1,major_tajweed:2}).map(([kind,value])=>[kind,Number(deductions[kind]??value)]))})}}>
            {Object.entries(game.deductions||{hesitation:.5,self_correction:1,judge_correction:2,minor_tajweed:1,major_tajweed:2}).map(([kind,value])=>
              <label className="cc-field" key={kind}>{kind.replaceAll('_',' ')}<input required min="0" step=".5" type="number" value={deductions[kind]??value} onChange={event=>setDeductions(previous=>({...previous,[kind]:event.target.value}))}/></label>)}
            <button className="cc-button" type="submit" disabled={busy}>Save deduction values</button>
          </form>
        </details>}
      </>}
      {game.kind==='quran'&&phase!=='finished'&&<div className="cc-actions">{game.paused?<>{!game.rehearsal&&<Btn onClick={onNewLive}>Start a Kahoot break</Btn>}{click('resume','Resume competition')}</>:click('pause','Pause for intermission',!game.question_scoring&&phase==='reciting'&&!!game.current_id&&Object.keys(game.marks?.[game.current_id]||{}).length<game.judges)}</div>}
      {game.kind==='quran'&&!game.paused&&<>{phase==='ready'&&!game.question_scoring&&<details><summary>Manage judges</summary>{(roster?.judges||[]).map(j=><label key={j.id}><input type="checkbox" checked={(assigned??game.judge_ids??[]).includes(j.id)} onChange={e=>setAssigned(ids=>{const current=(ids??game.judge_ids??[]).filter(id=>id>0);return e.target.checked?[...current,j.id]:current.filter(id=>id!==j.id)})}/>{j.name}</label>)}<Btn disabled={!assigned||(!game.question_scoring&&assigned.length<game.judges)|| (game.question_scoring&&assigned.length+Object.keys(game.judge_slots||{}).length>10)} onClick={()=>action('assign_judges',{judge_ids:assigned})}>Save judge assignments</Btn>{game.guided&&!game.question_scoring&&!game.rehearsal&&<Btn disabled={!assigned||(!assigned.length||assigned.length>10)} onClick={()=>action('assign_judges',{judge_ids:assigned,live_hifz:true})}>Save judges and enable Hifz</Btn>}</details>}{!game.guided&&<div className="cc-bank-list">{game.entries?.map(e=><article key={e.id}><b>{e.name}</b><small>{e.category} · {Object.keys(game.marks?.[e.id]||{}).length}/{game.judges} marks</small><p>{e.prompt}</p><Btn disabled={phase==='finished'} onClick={()=>action('call',{entry:e.id})}>Call contestant</Btn></article>)}</div>}<QuranResults game={game} roster={roster}/>
        <details><summary>Saved individual assessments and audited corrections</summary>
        <div className="cc-judge-assessments">{Object.entries(game.marks||{}).flatMap(([entry,marks])=>Object.entries(marks).map(([judge,values])=><article key={entry+':'+judge}>
          <div className="cc-judge-row-title"><strong>{game.entries.find(e=>e.id===entry)?.name} · {game.judge_slots?.[judge]||roster?.judges?.find(j=>String(j.id)===String(judge))?.name||'Judge '+judge}</strong>
          {phase!=='finished'&&game.earned&&<Btn disabled={busy} onClick={()=>{
            const reason=window.prompt('Reason for returning this assessment to its judge')
            if(reason?.trim())action('return_sheet',{entry,judge,reason})
          }}>Return to judge</Btn>}
          {phase!=='finished'&&!game.earned&&<Btn onClick={()=>setJudgeEdit({entry,judge,marks:values,reason:''})}>Correct</Btn>}</div>
          <dl>{Object.entries(values).map(([criterion,score])=><div key={criterion}><dt>{criterion}</dt><dd>{score}</dd></div>)}</dl>
        </article>))}</div>
        {phase!=='finished'&&judgeEdit&&<><Fields>{Object.entries(judgeEdit.marks).map(([key,value])=>{
          const max=key==='Memorisation'?50:game.criteria[key]
          return <Field label={key+' / '+max} key={key}><input type="number" min={0} max={max} step="any" value={value} onChange={e=>setJudgeEdit(x=>({...x,marks:{...x.marks,[key]:number(e.target.value)}}))}/></Field>
        })}</Fields><Field label="Reason"><input value={judgeEdit.reason} onChange={e=>setJudgeEdit(x=>({...x,reason:e.target.value}))}/></Field><Btn disabled={!judgeEdit.reason} onClick={()=>action('correct_mark',judgeEdit)}>Save correction</Btn></>}</details>
        {game.requires_finalization&&phase!=='finished'&&<Btn primary disabled={game.results_finalized||busy||!game.results.length||game.results.length+(game.absent?.length||0)!==game.entries.length} onClick={()=>action('finalize_results')}>{game.results_finalized?'Results finalised':'Finalise reviewed results'}</Btn>}
        <Btn disabled={phase==='finished'||busy||(game.requires_finalization&&!game.results_finalized)||(game.guided&&(!game.results.length||game.results.length+(game.absent?.length||0)!==game.entries.length))} onClick={()=>{if(window.confirm(game.rehearsal?'Show the practice results on this projector?':'Publish the reviewed competition results?'))action('publish')}}> {game.rehearsal?'Show practice results':'Publish results'}</Btn></>}
      {game.corrections?.length>0&&<details><summary>Correction audit history</summary>{game.corrections.map((c,i)=><p key={i}>{c.created_at} · Official {c.actor_id}: {c.details.reason}</p>)}</details>}
    </Card>
  </div>
}

export default function CompetitionCentre({user}){
  const {section,eventId:id} = useParams()
  const navigate = useNavigate()
  const base = '/dic/operations/competitions'
  const [initialParent,setInitialParent]=useState('')
  const [creating,setCreating]=useState(false)
  const [voiceRehearsal,setVoiceRehearsal]=useState(false)
  const [editingSetup,setEditingSetup]=useState(false)
  const [roster,setRoster]=useState(null)
  const [events,setEvents]=useState([])
  const [game,setGame]=useState(null)
  const [freezing,freeze]=useState(null)
  const [trackingConnected,setTrackingConnected]=useState(false)
  const [links,setLinks]=useState([])
  const [error,setError]=useState('')
  const [busy,setBusy]=useState(false)
  const projectorMutation=useRef(0)
  const competitionSignal=useRef(null)
  const latestVersion=useRef(-1)
  const competitionActionPending=useRef(false)
  const automaticFlight=useRef(null)
  const latestTrackingAck=useRef(null)
  const host=user.permissions.competition_host
  const canBank=user.permissions.competition_bank||user.permissions.competition_review
  const judge=user.permissions.competition_judge
  const names = {quest:'DIC Quest',live:'DIC Kahoot',quran:'Qur’an Competition',bank:'Question Studio',results:'Results'}
  const pages = [['quest',host],['live',host],['quran',host||judge],['bank',canBank],['results',host||judge]].filter(([,allowed])=>allowed)
  const tab = pages.some(([key])=>key===section) ? section : undefined
  useEffect(()=>{setVoiceRehearsal(false)},[tab,id])
  const load=async()=>{
    if (!tab || tab==='bank') return
    await Promise.all([
      host && getOfficial('/roster/').then(setRoster),
      (host || judge) && getOfficial('/events/').then(data=>setEvents(data.events)),
    ])
  }
  useEffect(()=>{load().catch(e=>setError(e.message))},[host,judge,tab])
  useEffect(()=>{
    setGame(null); setLinks([]);setEditingSetup(false);setTrackingConnected(false);latestTrackingAck.current=null;setTrackingConnected(false)
    if(!id)return
    let stopped=false
    latestVersion.current=-1
    const controller=new AbortController()
    if(host)primeCompetitionCsrf(controller.signal).catch(()=>{})
    const fetchState=createStatePoll(path=>getOfficial(path,{signal:controller.signal}))
    async function poll(){
      let delay=1500
      const projectorEpoch=projectorMutation.current
      const started=performance.now()
      try {
        const result=await fetchState(eventPath(id))
        if(result.question_scoring)delay=650
        delay=competitionPollDelay(competitionRefreshDelay(result,"host",delay,performance.now()-started),result)
        if(!stopped){
          setTrackingConnected(true)
          latestVersion.current=Math.max(latestVersion.current,result.version)
          setGame(g=>{
            if(g && result.version<g.version)return g
            // Keep the locally completed issuance or revocation when an older GET returns.
            const projector_access_id=g?.id===result.id && projectorEpoch!==projectorMutation.current
              ? g.projector_access_id : result.projector_access_id
            return {...result,projector_access_id,receivedAt:Date.now()}
          })
        }
      }
      catch(e){
        if(stopped)return null
        setTrackingConnected(false)
        setError(e.message)
        if((e.status===404 && tab==='quest') || e.status===401 || e.status===403){
          setGame(null)
          return null
        }
      }
      return stopped ? null : delay
    }
    const loop=createRefreshLoop(poll)
    const signal=openCompetitionWakeup(id,version=>{if(version>latestVersion.current)loop.wake()})
    competitionSignal.current=signal
    function visible() { if(!document.hidden)loop.wake() }
    document.addEventListener('visibilitychange',visible)
    loop.start()
    return()=>{document.removeEventListener('visibilitychange',visible);stopped=true;loop.stop();controller.abort();signal?.close();if(competitionSignal.current===signal)competitionSignal.current=null}
  },[id,tab,host])
  const [projector,setProjector] = useState(null)
  const projectorUrl = projector?.id === id && projector?.accessId === game?.projector_access_id ? projector?.url : null
  useEffect(()=>{
    if (!id) return
    try {
      const saved = JSON.parse(sessionStorage.getItem('dic-host-projector:' + id))
      if (saved?.id === id) setProjector(saved)
    } catch { /* The link remains available until the host leaves this page. */ }
  },[id])
  async function run(fn){setError('');setBusy(true);try{await fn();return true}catch(e){setError(e.message);return false}finally{setBusy(false)}}
  async function action(action,extra={}){
    const signal=competitionSignal.current
    const automatic=action==='track_position'&&['auto_move','auto_relocalize'].includes(extra.mode)
    if(competitionActionPending.current)return false
    if(automatic){
      if(automaticFlight.current)return false
      const flight=(async()=>{
        try{
          const next=await postOfficial(eventPath(id),{action,version:game.version,...extra},{reuseCsrf:true})
          if(competitionSignal.current!==signal||next.tracking_only!==true||next.id!==id||next.entry!==extra.entry||next.slot!==extra.slot)return false
          latestTrackingAck.current=next
          latestVersion.current=Math.max(latestVersion.current,next.version)
          setGame(g=>g&&g.id===next.id&&g.current_id===next.entry&&g.slot===next.slot&&g.version<=next.version?
            {...g,tracking:next.tracking,version:next.version,receivedAt:Date.now()}:g)
          signal?.publish(next.version)
          return true
        }catch{return false}
      })()
      automaticFlight.current=flight
      try{return await flight}finally{if(automaticFlight.current===flight)automaticFlight.current=null}
    }
    if(action==='pause')freeze({...game,paused:true,remaining:game.deadline==null?null:Math.max(0,game.deadline-game.server_time-(Date.now()-game.receivedAt)/1000)})
    competitionActionPending.current=true
    try{return await run(async()=>{
      // A deliberate host action never waits for audio inference, only the
      // single already in-flight authenticated position write. Reconcile its
      // exact same-passage acknowledgement before a manual takeover.
      const flight=automaticFlight.current
      if(flight)await flight
      if(competitionSignal.current!==signal)throw new Error('The competition changed.')
      const ack=latestTrackingAck.current
      if(action==='track_position'&&['move','pause','resume','manual','stop_auto'].includes(extra.mode)&&ack?.id===id&&ack.entry===extra.entry&&ack.slot===extra.slot&&ack.version>=game.version&&ack.tracking.revision>extra.tracking_revision){
        extra={...extra,tracking_revision:ack.tracking.revision}
      }
      const next=await postOfficial(eventPath(id),{action,version:Math.max(game.version,ack?.id===id?ack.version:0),phase:game.phase,index:game.index,generation:game.generation,...extra},{reuseCsrf:true})
      if(competitionSignal.current!==signal)return
      if(next.id){
        latestVersion.current=Math.max(latestVersion.current,next.version)
        setGame(g=>g&&g.id===next.id&&g.version<=next.version?{...next,receivedAt:Date.now()}:g)
        // Only a successful server response wakes other windows. They fetch
        // their own role-specific state and never receive host answer keys.
        if(next.id===id && competitionSignal.current===signal)signal?.publish(next.version)
      }

      if(action==='reset_open_play'||action==='switch_fixture')setLinks([])
      if(action==='judge')setGame(g=>!g||g.id!==id?g:({...g,version:Math.max(g.version,next.version??g.version),my_marks:{...g.my_marks,[extra.entry]:extra.marks}}))
      if(['publish','pause','resume','start_tournament','save_reps','end','reset'].includes(action)){
        // Pause/resume already returns the authoritative event state for each game.
        // Do not block the next host interaction on a roster reload.
        if(next.id===id && ['pause','resume'].includes(action)){
          setEvents(list=>list.map(event=>event.id===id?{...event,phase:next.phase,paused:next.paused}:event))
        }
        else await load()
      }
    })}finally{competitionActionPending.current=false;freeze(null)}
  }
  function issue(role,seat){
    const view=role==='participant'?window.open('', 'dic-hifz-participant-'+id, 'popup,width=580,height=760'):null
    run(async()=>{
      try {
        const result=await postOfficial(eventPath(id),{action:'issue',role,seat,session:role==='participant',...(role==='seat'?{match:game.match}:{})})
        const label=role==='participant'?'Participant':game.teams[seat].name
        const url=role==='participant'?hifzParticipantLink(id,result.token):gameLink(id,result.token)
        setLinks(list=>[...list.filter(link=>link.label!==label),{label,url,match:role==='seat'?game.match:undefined}])
        if(view) view.location.replace(url)
        else if(role==='participant') setError('The browser blocked the participant window. Open the link under Session links.')
      } catch(failure) {
        view?.close()
        throw failure
      }
    })
  }
  function createProjectorLink() {
    return run(async()=>{
      const {token,projector_access_id:accessId} = await postOfficial(eventPath(id), {action:'issue',role:'display'})
      projectorMutation.current += 1
      const link = {id,accessId,url:gameLink(id,token,true)}
      setProjector(link)
      setGame(current=>current?.id===id?{...current,projector_access_id:accessId}:current)
      try { sessionStorage.setItem('dic-host-projector:' + id,JSON.stringify(link)) } catch { /* Keep the link in memory. */ }
    })
  }
  function closeProjectorLink() {
    return run(async()=>{
      const {projector_access_id} = await postOfficial(eventPath(id), {
        action:'close_projector',access_id:game.projector_access_id,
      })
      projectorMutation.current += 1
      setProjector(current=>current?.id===id?null:current)
      setGame(current=>current?.id===id?{...current,projector_access_id}:current)
      try { sessionStorage.removeItem('dic-host-projector:' + id) } catch { /* The server revoked the link. */ }
    })
  }
  function change(t){setInitialParent('');setCreating(false);setError('');navigate(t?base+'/'+t:base)}
  function openEvent(eventId, destination=tab) {
    setCreating(false)
    setError('')
    navigate(base+'/'+destination+'/'+eventId)
  }
  const sectionEvents = events.filter(event=>!event.rehearsal&&!event.ended_early&&event.phase==='finished')
  const startQuest = (item, openPlay, options) => run(async()=>{
    const next = await postOfficial('/events/',{kind:'quest',name:'DIC Quest',class_id:item.id,...options,
      ...(openPlay?{open_play:true}:{automatic:true})})
    openEvent(next.id)
    await load()
  })
  const playNow = () => run(async()=>{
    const next = await postOfficial('/events/',{kind:tab,name:'Qur’an practice',open_play:true,live_practice:true,earned:true})
    openEvent(next.id)
  })
  return <div className="cc-centre">
    <div className="cc-centre-nav">
      {tab?<Link to={base} onClick={event=>{event.preventDefault();change()}}>← Competition Centre</Link>:<h1>Competition Centre</h1>}
      {tab&&<nav className="cc-page-links" aria-label="Competition page">
        {pages.map(([key])=><Link key={key} to={base+'/'+key} aria-current={tab===key?'page':undefined}
          onClick={event=>{event.preventDefault();change(key)}}>{names[key]}</Link>)}
      </nav>}
    </div>
    {error&&<p className="cc-alert" role="alert">{error}</p>}{busy&&<p role="status">Saving…</p>}
    {!tab&&<nav className="cc-competition-hub" aria-label="Competitions">
      {pages.map(([key])=><Link to={base+'/'+key} key={key} onClick={event=>{event.preventDefault();change(key)}}>
        <strong>{names[key]}</strong><span aria-hidden="true">→</span>
      </Link>)}
    </nav>}
    {!tab?null:tab==='bank'?<BankStudio user={user} run={run}/>:!id&&tab==='results'?<section className="cc-card">
      <h2>Published results</h2>
      {!sectionEvents.length&&<p>Completed official competitions will appear here.</p>}
      {sectionEvents        .map(event=><div className="cc-summary" key={event.id}><strong>{event.name}</strong>
          <span>{event.scheduled_at?new Date(event.scheduled_at).toLocaleString('en-NG',{timeZone:'Africa/Lagos'}):event.phase}</span>
          <Btn onClick={()=>openEvent(event.id,event.kind)}>{event.phase==='finished'?'View results':'Open session'}</Btn></div>)}
    </section>:<>
      <div className="cc-workspace-head">
        <div>
          <h2>{game?.live_practice?'Qur’an practice':tab==='quest' && game?.class_label ? game.class_label : names[tab]}</h2>
          <p>{game?.open_play?(tab==='quest'?'Separate match · Class question bank.':'Practice only · No official results.'):
            ({quest:id?'DIC Quest tournament':'Choose a class to run its tournament or play a separate match.',live:'Play anytime with a PIN or QR code.',quran:'Individual recitation and private judging.'})[tab]}</p>
        </div>
        <div className="cc-actions">
          {host&&!id&&!creating&&tab==='quran'&&
            <Btn disabled={busy} onClick={()=>setVoiceRehearsal(value=>!value)}>{voiceRehearsal?'Close microphone rehearsal':'Microphone rehearsal'}</Btn>}
          {host&&!id&&!creating&&tab==='quran'&&
            <Btn primary disabled={busy} onClick={playNow}>Practice competition</Btn>}
          {host&&!id&&['live','quran'].includes(tab)&&
            !(tab==='quran'&&events.some(e=>!e.rehearsal&&e.kind==='quran'&&e.guided&&e.phase!=='finished'))&&
            <Btn primary={tab==='live'} onClick={()=>setCreating(!creating)}>{creating?'Cancel':tab==='quran'?'Open camper sign-up':'Create new game'}</Btn>}
          {id&&game?.open_play&&host&&game.phase!=='finished'&&<Btn disabled={busy} onClick={()=>{
            if(window.confirm('Start over and clear this game’s scores and progress?'))action('reset_open_play')
          }}>Start over</Btn>}
          {id&&game&&host&&game.kind!=='live'&&!['draft','finished'].includes(game.phase)&&
            <Btn disabled={busy} onClick={async()=>{
              const label = game.open_play ? 'this practice session' : game.kind==='quest' ? 'the official tournament' : 'the official competition'
              const message = game.kind === 'quest'
                ? 'End ' + label + '? This clears its progress and closes the team and projector links.'
                : 'End ' + label + ' without announcing a winner? Progress will be kept for review.'
              if (window.confirm(message) && await action('end_early')) {
                change(tab)
                await load()
              }
            }}>{game.kind==='quest'?(game.open_play?'End match':'End tournament'):game.live_practice?'End practice':'End competition'}</Btn>}
          {id&&<Btn onClick={()=>change(tab)}>Back to {names[tab]}</Btn>}
        </div>
      </div>
      {!id&&tab==='quest'&&host&&(roster
        ? <QuestClasses roster={roster} busy={busy} open={openEvent} create={startQuest}/>
        : <p>Loading classes…</p>)}
      {!id&&!creating&&tab==='live'&&<p className="cc-action-hint">Create a new game for a fresh PIN, or open an existing lobby to keep its PIN and players.</p>}
      {!id&&!creating&&tab==='quran'&&<p className="cc-action-hint">Practice competition uses a sample contestant and separate judge, contestant and projector links.</p>}
      {host&&!id&&!creating&&tab==='quran'&&voiceRehearsal&&<VoiceRehearsal onClose={()=>setVoiceRehearsal(false)}/>}
      {!id&&!creating&&tab!=='quest'&&<div className="cc-event-list">{events.filter(e=>!e.rehearsal&&e.kind===tab).map(e=><article className="cc-card cc-event" key={e.id}><div><small className="cc-event-status">{e.phase.replaceAll('_',' ')}</small><h3>{e.name}</h3><p>{e.class_label||(e.kind==='live'?'Audience game':'Individual competition')}{e.scheduled_at?' · '+new Date(e.scheduled_at).toLocaleString('en-NG',{timeZone:'Africa/Lagos'}):' · Not scheduled'}</p></div><Btn onClick={()=>openEvent(e.id)}>{e.ended_early?'View closed session':e.phase==='finished'?'View results':e.phase==='lobby'?'Open lobby':e.phase==='ready'?'Open competition':'Resume game'}</Btn></article>)}{!events.some(e=>!e.rehearsal&&e.kind===tab)&&<Card title={tab==='live'?'No games yet':'No competitions yet'}><p>{tab==='live'?'Create a new game to open a lobby.':host?'Create a competition when its details are ready.':'Your assigned competitions will appear here.'}</p></Card>}</div>}
      {id&&game?.kind==='live'&&game.phase==='finished'&&game.parent&&<Btn primary onClick={()=>openEvent(game.parent,events.find(e=>e.id===game.parent)?.kind||'quest')}>Return to paused competition</Btn>}
      {id&&game?.kind==='quran'&&!game.guided&&game.phase==='ready'&&!game.paused&&host&&<div className="cc-actions"><Btn onClick={()=>setEditingSetup(v=>!v)}>{editingSetup?'Cancel edit':'Edit categories, contestants and criteria'}</Btn></div>}
      {id&&game?.kind==='quran'&&!game.guided&&game.phase==='ready'&&editingSetup?<CreateEvent key={game.id+'-edit'} kind="quran" editingGame={game} roster={roster} events={events} create={async data=>{if(await action('update_setup',data))setEditingSetup(false)}}/>:id&&game?.phase==='draft'?<Card title={game.class_label}><p>The opening draw uses the eight active houses.</p><Btn primary onClick={()=>change('quest')}>Open class draw</Btn></Card>:id&&game?<><RecitationDesk key={game.live_practice?game.entries?.[0]?.id:game.id} game={game} action={action} busy={busy} host={host} roster={roster} connected={trackingConnected}/><div className={host?'cc-match-workspace'+(game.kind==='quest'?' cc-quest-workspace':''):''}>{game.kind==='quest'&&
        <CompetitionStage game={freezing?.id===id?freezing:game} role="host" submitting={busy} onAction={({action:name,...details})=>action(name,details)}/>}
        {freezing&&<p role="status">Pause requested. Wait for server confirmation.</p>}
        {host&&<HostControls key={game.id} game={game} action={action} issue={issue} links={links} roster={roster} run={run} createProjectorLink={createProjectorLink} closeProjectorLink={closeProjectorLink} projectorUrl={projectorUrl} busy={busy} acceptGame={next=>setGame(g=>g&&g.id===next.id&&g.version<=next.version?{...next,receivedAt:Date.now()}:g)} onNewLive={()=>{change('live');setInitialParent(game.id);setCreating(true)}}/>}{game.kind==='live'&&<CompetitionStage game={freezing?.id===id?freezing:game} role="host"/>}</div>{(game.rehearsal||!host)&&<MarkForm game={game} action={action} busy={busy}/>}</>:id?(error?null:<p>Loading competition…</p>):host&&roster&&creating&&tab==='quran'?<OpenRegistration roster={roster} busy={busy} create={data=>run(async()=>{const next=await postOfficial('/events/',data);setCreating(false);openEvent(next.id);await load()})}/>:host&&roster&&creating?<CreateEvent initialParent={initialParent} key={tab} kind={tab} roster={roster} events={events} busy={busy} canUpload={user.permissions.competition_bank} canApprove={user.permissions.competition_review} onUploaded={load} openBank={canBank?()=>change('bank'):undefined} create={data=>run(async()=>{const next=await postOfficial('/events/',data);openEvent(next.id);await load()})}/>:null}
    </>}
  </div>
}
