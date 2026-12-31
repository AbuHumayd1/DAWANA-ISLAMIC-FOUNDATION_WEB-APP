import { Review } from './GameTools'
import { Passage } from './Recitation'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { BarcodeFormat, QRCodeWriter } from '@zxing/library'
import { joinLink } from './competitionApi'
import { useQuestTickSound } from './questTimerSound'
import { clockReading, shouldTick } from './questClock'
import { leaderboardLayout } from '../../services/competitionLeaderboard'
import './competition.css'
import './competitionArena.css'
import './competitionRedesign.css'
import './competitionFinale.css'

export function QR({ value }) {
  const canvas = useRef(null)
  useEffect(() => {
    const matrix = new QRCodeWriter().encode(value, BarcodeFormat.QR_CODE, 240, 240, new Map())
    const ctx = canvas.current?.getContext('2d')
    if (!ctx) return
    canvas.current.width = matrix.getWidth()
    canvas.current.height = matrix.getHeight()
    ctx.fillStyle = '#fff'
    ctx.fillRect(0,0,canvas.current.width,canvas.current.height)
    ctx.fillStyle = '#102e24'
    for (let y=0; y<matrix.getHeight(); y++) for (let x=0; x<matrix.getWidth(); x++) {
      if (matrix.get(x,y)) ctx.fillRect(x,y,1,1)
    }
  }, [value])
  return <canvas ref={canvas} className="cc-qr" aria-label="Scan to join DIC Kahoot" />
}

export function Clock({ game, tick }) {
  const [time, setTime] = useState(Date.now())
  useEffect(() => {
    const timer = setInterval(() => setTime(Date.now()), 100)
    return () => clearInterval(timer)
  }, [])
  const {seconds,running} = clockReading(game,time)
  const lastSecond = useRef(null)
  useEffect(() => {
    // A reconnect/jump never emits a burst of missed ticks.
    if (shouldTick(lastSecond.current,seconds,running)) tick?.()
    lastSecond.current = running ? seconds : null
  }, [running,seconds,tick])
  if (seconds == null) return null
  return <div className={'cc-clock '+(seconds <= (game.urgent??5) ? 'cc-urgent' : '')} aria-label={seconds+' seconds remaining'}>
    <span>{String(seconds).padStart(2,'0')}</span><small>{game.paused || game.pending_remaining != null ? 'PAUSED' : game.pending_clock ? 'READY' : seconds<=game.warning?'WARNING':'SECONDS'}</small>
  </div>
}

function HouseScore({ team, score, active, side }) {
  return <div className={'cc-team cc-team-'+side+(active ? ' cc-active-team' : '')}>
    <span className="cc-team-mark" style={{background: /^#[a-fA-F0-9]{6}$/.test(team?.colour || '') ? team.colour : undefined}}>{team?.name?.slice(0,1)}</span>
    <div><small>{active ? 'ACTIVE HOUSE' : 'HOUSE'}</small><strong>{team?.name}</strong></div>
    <div className="cc-team-points"><b>{score}</b><small>PTS</small></div>
  </div>
}

export function Options({ game, select, disabled, selected }) {
  return <div className="cc-options">
    {game.question?.options.map((option,i) => {
      const revealed = game.phase === 'reveal'
      const pending = ['answer','steal_answer'].includes(game.phase)
      const confirmedWrong = game.kind==='quest' && game.attempts?.some(attempt=>attempt.option===i && !attempt.correct)
      const wrong = (confirmedWrong && !(pending && selected===i)) || (revealed && selected === i && game.question.correct !== i)
      return <button key={i} type="button" disabled={disabled || !select} onClick={() => select?.(i)}
        className={'cc-option '+(revealed && game.question.correct === i ? 'cc-correct'+(game.kind==='quest' && game.attempts?.some(attempt=>attempt.option===i && attempt.correct) ? ' cc-confirmed-correct' : '') : '')+(selected===i && !wrong && !revealed ? ' cc-selected' : '')+(wrong ? ' cc-incorrect' : '')}>
        <span>{'ABCD'[i]}</span><strong>{option}</strong>{wrong && <b aria-label="Incorrect">×</b>}{revealed && game.question.correct === i && <b aria-label="Correct">✓</b>}
      </button>
    })}
  </div>
}

function Results({ rows, quran=false }) {
  return <div className="cc-results">
    {rows?.map((row,i) => <div key={row.id || row.label || row.category+'-'+i} className="cc-result"><b>{String(row.rank||i+1).padStart(2,'0')}</b><strong>{row.label || row.name}{!!row.movement&&(' '+(row.movement>0?'↑':'↓')+Math.abs(row.movement))}</strong>{quran && <small>{row.category}</small>}<span>{row.score}{row.questions_answered!=null&&<small> ({row.questions_answered}/{row.questions_allocated} questions)</small>}</span></div>)}
    {!rows?.length && <p>No scores yet.</p>}
  </div>
}

function StageLeaderboard({ rows, finale=false }) {
  const ref=useRef(null)
  const [size,setSize]=useState({width:890,height:320})
  const [page,setPage]=useState(0)
  useEffect(()=>{
    const element=ref.current
    if (!element) return
    const measure=()=>setSize({width:element.clientWidth,height:element.clientHeight})
    measure()
    const observer=new ResizeObserver(measure)
    observer.observe(element)
    return ()=>observer.disconnect()
  },[])
  const {columns,pageSize,pages}=leaderboardLayout(rows.length,size.width,size.height)
  const current=page%pages
  useEffect(()=>{
    if (pages<=1) return
    const timer=setInterval(()=>setPage(value=>(value+1)%pages),10000)
    return ()=>clearInterval(timer)
  },[pages])
  const shown=rows.slice(current*pageSize,(current+1)*pageSize)
  const rowCount=Math.max(1,Math.ceil(shown.length/columns))
  const previousLayout=useRef(null)
  const rankAnimations=useRef([])
  useLayoutEffect(()=>{
    const order=JSON.stringify(shown.map(row=>row.label))
    const reduced=window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    const container=ref.current?.getBoundingClientRect()
    const previous=previousLayout.current
    const sameLayout=previous && previous.page===current && previous.width===size.width &&
      previous.height===size.height && previous.left===container?.left && previous.top===container?.top
    const orderChanged=previous && previous.order!==order
    if (sameLayout && !orderChanged && previous.finale===finale && !reduced) return
    for (const animation of rankAnimations.current) animation.cancel()
    rankAnimations.current=[]
    const positions=new Map()
    for (const row of ref.current?.querySelectorAll('[data-rank-label]')||[]) {
      const position=row.getBoundingClientRect()
      const label=row.dataset.rankLabel
      const old=previous?.positions.get(label)
      if (finale && !reduced && sameLayout && orderChanged && old && row.animate) {
        const x=old.left-position.left, y=old.top-position.top
        if (Math.abs(x)+Math.abs(y)>2) rankAnimations.current.push(row.animate(
          [{transform:`translate(${x}px, ${y}px)`},{transform:'translate(0,0)'}],
          {duration:350,easing:'ease-out'}))
      }
      positions.set(label,{left:position.left,top:position.top})
    }
    previousLayout.current={positions,order,page:current,width:size.width,height:size.height,
      left:container?.left,top:container?.top,finale}
  },[shown,current,finale,size.width,size.height])
  useEffect(()=>()=>{for (const animation of rankAnimations.current) animation.cancel()},[])
  const fontSize=Math.max(10,Math.min(22,Math.floor((size.width-(columns-1)*6)/columns/15),Math.floor((size.height-(rowCount-1)*4)/rowCount/2)))
  return <div className="cc-fit-leaderboard">
    <div className="cc-fit-leaderboard-title"><h2>Leaderboard</h2><span>{rows.length} players</span></div>
    <div ref={ref} className="cc-fit-leaderboard-grid" style={{'--board-columns':columns,'--board-rows':rowCount,'--board-font':fontSize+'px'}} aria-label="Ranked players">
      {shown.map((row,i)=><div className={'cc-result'+(row.rank===1?' cc-rank-first':'')+(finale&&row.rank<=3?' cc-finale-top':'')+(finale&&row.movement>0?' cc-finale-rising':'')} key={row.label} data-rank-label={row.label}>
        <b>{String(row.rank??current*pageSize+i+1).padStart(2,'0')}</b><strong className={row.label.length>26?'cc-long-rank-label':undefined} title={row.label}>{row.label}{!!row.movement&&<small> {row.movement>0?'↑':'↓'}{Math.abs(row.movement)}</small>}</strong><span key={finale?row.score:undefined} className={finale?'cc-finale-score':undefined}>{row.score}</span>
      </div>)}
      {!rows.length&&<p>No scores yet.</p>}
    </div>
    <nav className="cc-fit-leaderboard-pages" aria-label="Leaderboard pages">
      {pages>1&&<><button type="button" aria-label="Previous leaderboard page" onClick={()=>setPage((current+pages-1)%pages)}>‹</button><span>{current*pageSize+1}–{Math.min(rows.length,(current+1)*pageSize)} of {rows.length}</span><button type="button" aria-label="Next leaderboard page" onClick={()=>setPage((current+1)%pages)}>›</button></>}
    </nav>
  </div>
}

export default function CompetitionStage({ game, role, onAction, connected=true, submitting=false, onProjectionReady }) {
  const [selected, setSelected] = useState(null)
  const stageRef = useRef(null)
  const key = game ? [game.id, game.match, game.index, game.selected, game.active, game.answer_generation].join(':') : ''
  useEffect(() => setSelected(null), [key])
  useEffect(() => { if (!submitting) setSelected(null) }, [game?.kind, submitting])
  const questSound = useQuestTickSound()
  const readiness = useRef(null)
  const readyCallback = role==='display' ? onProjectionReady : role==='host' && !game?.projector_access_id
    ? clockId=>onAction?.({action:'start_pending_clock',clock_id:clockId}) : null
  useEffect(()=>{readiness.current=readyCallback},[readyCallback])
  const clockId = game?.pending_clock?.id
  const ready = Boolean(readyCallback)
  const hasQuestion = Boolean(game?.question?.prompt)
  useEffect(() => {
    if (!clockId || !ready || !hasQuestion || !connected || game?.paused || submitting) return
    let first, second
    const afterPaint = () => {
      cancelAnimationFrame(first); cancelAnimationFrame(second)
      if (document.hidden) return
      first=requestAnimationFrame(() => {second=requestAnimationFrame(() => {
        if (!document.hidden && stageRef.current?.querySelector('.cc-question h1')?.getClientRects().length) readiness.current?.(clockId)
      })})
    }
    afterPaint()
    document.addEventListener('visibilitychange',afterPaint)
    return () => {cancelAnimationFrame(first);cancelAnimationFrame(second);document.removeEventListener('visibilitychange',afterPaint)}
  }, [clockId,ready,hasQuestion,connected,game?.paused,game?.receivedAt,submitting])
  if (!game) return <div className="cc-stage cc-loading"><img src="/dawana-official-logo.png" alt="Dawana"/><h1>Connecting to DIC…</h1></div>
  const seat = role === 'seat'
  const player = role === 'player'
  const host = role === 'host' && game.kind === 'quest' && Boolean(onAction)
  const canAnswer = connected && !submitting && !game.paused && !game.pending_clock && ((seat && game.seat === game.active && game.seat_match === game.match && ['question','steal'].includes(game.phase)) ||
      (player && game.phase === 'question' && (!game.submitted || game.can_change_answer)) || (host && ['question','steal'].includes(game.phase)))
  const canSelect = connected && !submitting && (host || seat && game.active===game.seat) && game.phase === 'board' && !game.paused
  const fitLeaderboard=game.kind==='live' && game.phase==='leaderboard' && ['host','display'].includes(role) && Array.isArray(game.leaderboard)
  const finale=game.kind==='live' && game.presentation==='grand_finale'
  const sharedFinale=finale && ['host','display'].includes(role)
  const champion=game.podium?.some(row=>row.place===1)
  const question = game.question
  const knockout = game.match - (game.preliminaries ? 4 : 0)
  const status = game.ended_early ? 'SESSION ENDED' : game.paused ? 'MATCH PAUSED' : game.pending_clock ? 'QUESTION READY' : game.tie_breaker && game.phase==='board' ? 'TIE-BREAKER' : ({question:'QUESTION IN PLAY',steal:'ANSWER STEAL',steal_answer:'AWAITING CONFIRMATION',answer:'AWAITING CONFIRMATION',reveal:'THE REVEAL',board:'CHOOSE A NUMBER',selection:'NUMBER SELECTED',between:'NEXT MATCH',finished:'FINAL RESULTS',finale:'THE FINALE',leaderboard:'LEADERBOARD',lobby:'JOIN THE GAME',ready:'RECITATION PREPARATION',reciting:'NOW RECITING'}[game.phase] || game.phase)
  const selectAnswer = option => {
    setSelected(option)
    onAction?.({action:host?'submit':'answer',option,tile:game.selected,match:game.match,index:game.index,answer_generation:game.answer_generation,answer_revision:game.answer_revision})
  }
  return <section ref={stageRef} data-phase={game.phase} data-role={role} className={'cc-stage cc-arena cc-'+game.kind+(fitLeaderboard?' cc-fit-ranking':'')+(finale?' cc-grand-finale':'')+(game.phase==='steal' || game.phase==='steal_answer' ? ' cc-steal' : '')}>
    <header className="cc-stage-header">
      <div className="cc-brand"><img src="/dawana-official-logo.png" alt="Dawana Islamic Foundation"/><div><small>DARUL ISLAM CAMP · 2026</small><b>{game.kind==='quest'?'DIC QUEST':game.kind==='live'?(finale?'DIC GRAND FINALE':'DIC KAHOOT'):'QUR’AN COMPETITION'}</b></div></div>
      <span className="cc-arena-event">{game.rehearsal ? <span className="cc-open-play-label">OPEN PLAY</span> : (game.kind==='live'?game.name || game.class_label:game.class_label || game.name)}</span>
      <span className={'cc-connection '+(!connected?'cc-offline':'')}><i/>{connected ? 'LIVE' : 'RECONNECTING'}</span>
      {role==='display' && game.kind==='quest' && <button type="button" className="cc-quiet" aria-pressed={questSound.enabled} onClick={questSound.toggle} aria-label={questSound.enabled?'Mute timer sound':'Enable timer sound'} title={questSound.enabled?'Mute timer sound':'Enable timer sound'}>{questSound.enabled?'🔊':'🔇'}</button>}
      {role==='display' && <button className="cc-quiet" onClick={() => document.fullscreenElement ? document.exitFullscreen?.() : stageRef.current?.requestFullscreen?.()} aria-label="Toggle fullscreen">⛶</button>}
    </header>
    {game.kind==='quest' && game.phase!=='between' && game.phase!=='finished' && <div className="cc-scoreboard">
      <HouseScore side="a" team={game.teams?.[0]} score={game.scores?.[0]} active={!game.paused && game.active===0}/>
      <span className="cc-versus"><span>VS</span><small>{knockout<0?'PRELIMINARY '+(game.match+1):knockout<4?'QUARTERFINAL '+(knockout+1):knockout<6?'SEMIFINAL '+(knockout-3):'FINAL'}</small></span>
      <HouseScore side="b" team={game.teams?.[1]} score={game.scores?.[1]} active={!game.paused && game.active===1}/>
    </div>}
    <main className="cc-stage-main">
      <div className="cc-stage-heading"><span key={sharedFinale?game.phase+':'+game.index:undefined} className="cc-kicker">{status}</span><Clock game={game} tick={role==='display' && connected && game.kind==='quest' && questSound.enabled ? questSound.play : undefined}/></div>
      {game.kind==='quest' && ['board','selection'].includes(game.phase) && <div className="cc-board" key={'board-'+game.match}>
        <h1>{game.phase==='selection' ? 'Number '+(game.selected+1)+' selected' : 'Choose your question'}</h1>
        {game.phase==='selection' && host && !game.paused && <div className="cc-stage-host-action cc-reveal-question">
          <button type="button" className="cc-primary" disabled={submitting} onClick={()=>onAction({action:'reveal_question',await_projector:true})}>Show question</button>
        </div>}
        <div className="cc-tiles" style={{'--cc-columns':Math.min(5,game.tiles)}}>{Array.from({length:game.tiles},(_,i)=><button type="button" key={i} disabled={!canSelect || game.used.includes(i)}
          className={(game.used.includes(i)?'cc-used ':'')+(game.selected===i?'cc-picked':'')} onClick={()=>onAction?.({action:'select',tile:i,version:game.version,...(host?{await_projector:true}:{})})}>{game.used.includes(i)?'✓':String(i+1).padStart(2,'0')}</button>)}</div>
        {(game.phase!=='selection' || !host) && <p>{game.phase==='selection' ? 'Waiting for the games master to show the question.' : seat && !canSelect ? 'Waiting for the other house.' : game.teams?.[game.active]?.name+' selects a number.'}</p>}
      </div>}
      {game.kind==='quest' && game.phase==='between' && <div className="cc-hero"><small>Match result</small><h1>{game.matches?.at(-1)?.winner?.name} advances</h1><p>{game.matches?.at(-1)?.teams?.[0]?.name} {game.matches?.at(-1)?.scores?.join(' – ')} {game.matches?.at(-1)?.teams?.[1]?.name}</p><p>Up next · {game.teams?.map(team=>team.name).join(' vs ')}</p></div>}
      {game.ended_early && <div className="cc-hero"><h1>Session ended</h1></div>}
      {game.kind==='quest' && game.phase==='finished' && !game.ended_early && <div className="cc-hero cc-winner"><span>✦</span><p>{game.single_match?'MATCH WINNER':'CLASS CHAMPION'}</p><h1>{game.winner?.name}</h1><p>{game.matches?.at(-1)?.teams?.[0]?.name} {game.matches?.at(-1)?.scores?.join(' – ')} {game.matches?.at(-1)?.teams?.[1]?.name}</p></div>}
      {game.kind==='live' && game.phase==='lobby' && <div className="cc-lobby"><div><h1>{player ? 'You’re in!' : sharedFinale ? <>The Grand<br/>Finale.</> : <>Everyone<br/>can play.</>}</h1><p>{player ? 'Wait for the games master to start.' : game.mode==='classroom'?'Camper Portal · My Day · DIC Kahoot':'Join on your phone. Internet connection required.'}</p>{game.pin && <><small>GAME PIN</small><strong className="cc-pin">{game.pin}</strong></>}<p>{game.players} player{game.players===1?'':'s'} joined</p>{game.nicknames?.length>0 && <div className="cc-lobby-names" aria-label="Joined players">{game.nicknames.map(name=><span key={name}>{name}</span>)}</div>}</div>{game.pin && game.mode!=='classroom' && <div className="cc-qr-wrap"><QR value={joinLink(game.pin)}/><b>SCAN TO JOIN</b><a className="cc-audience-join" href={joinLink(game.pin)}>Join Kahoot</a><small className="cc-audience-url">Or open {new URL(joinLink(game.pin)).host}/dic and tap Join Kahoot.</small></div>}</div>}
      {question && <div className="cc-question" key={key}>
        {game.kind==='live' ? <small>QUESTION {game.index+1} / {game.count}</small> : game.kind==='quest' && <small>{game.tie_breaker?'TIE-BREAKER':'QUESTION '+String((game.selected??0)+1).padStart(2,'0')}</small>}
        <h1>{question.prompt}</h1>
        <Options game={game} select={selectAnswer} disabled={!canAnswer} selected={game.kind==='quest' ? (['answer','steal_answer'].includes(game.phase) ? game.pending_answer : submitting ? selected : null) : submitting ? selected : game.selected_answer}/>
        {game.kind==='quest' && ['answer','steal_answer'].includes(game.phase) && <p className="cc-lock" role="status">Awaiting confirmation</p>}
        {game.kind==='live' && !player && game.phase==='question' && <p>{game.answered} / {game.players} answered</p>}
        {(player || seat) && <div className="cc-feedback" aria-live="polite">
          {submitting ? 'Saving answer…' : game.submitted && game.phase!=='reveal' ? (player && game.can_change_answer ? '✓ Answer saved · Tap another option to change' : '✓ Answer saved') : ''}
        </div>}
        {player && game.feedback && <p className="cc-feedback">{game.feedback.correct ? 'Correct' : 'Incorrect'} · +{game.feedback.points} · Rank {game.feedback.rank} · Streak {game.feedback.streak}</p>}
        {game.distribution && <div className="cc-statistics" aria-label="Answer distribution">{game.distribution.map((count,i)=><span key={i}>{'ABCD'[i]} · {count}</span>)}</div>}
        {game.phase==='reveal' && question.explanation && <p>{question.explanation}</p>}
        {game.phase==='reveal' && <p className="cc-lock">{game.kind==='quest' && question.correct!=null ? 'Correct answer: '+'ABCD'[question.correct] : 'Answer revealed'}</p>}
      </div>}
      {host&&game.kind==='quest'&&!game.paused&&<div className="cc-stage-host-action">
        {game.pending_clock&&<><span role="status">{game.projector_access_id?'Waiting for projector':'Preparing question'}</span><button type="button" className="cc-button" disabled={submitting} onClick={()=>onAction({action:'start_pending_clock',clock_id:game.pending_clock.id})}>Start timer manually</button></>}
        {game.phase==='reveal'&&<button type="button" className="cc-primary" disabled={submitting} onClick={()=>onAction({action:'next'})}>{game.used.length<game.tiles?'Next question':game.scores?.[0]===game.scores?.[1]?'Open tie-breaker':'Show match result'}</button>}
        {game.phase==='between'&&<button type="button" className="cc-primary" disabled={submitting} onClick={()=>onAction({action:'start_match'})}>Start next match</button>}
        {['answer','steal_answer'].includes(game.phase)&&<><button type="button" className="cc-primary" disabled={submitting} onClick={()=>onAction({action:'resolve'})}>Confirm &amp; Reveal Answer</button><button type="button" className="cc-button" disabled={submitting} onClick={()=>onAction({action:'reopen_answer'})}>Allow Answer Change</button></>}
        {['question','steal'].includes(game.phase)&&game.deadline!=null&&game.server_time>=game.deadline&&<button type="button" className="cc-primary" disabled={submitting} onClick={()=>onAction({action:'resolve'})}>{game.phase==='question'?'Transfer to Opposing House':'Reveal Answer'}</button>}
      </div>}
      {game.kind==='live' && game.podium && <div className="cc-hero">
        {sharedFinale && champion && <div className="cc-finale-confetti" aria-hidden="true">{Array.from({length:18},(_,i)=><i key={i} style={{'--piece':i,'--fall-x':(i*37%100)+'%'}}/>)}</div>}
        <h1>{sharedFinale&&champion?'DIC’26 Champions':game.podium.length ? 'The podium' : 'Time is up'}</h1>
        {!game.podium.length && <p>{game.podium_size ? 'The results are ready. Await the announcement.' : 'This session has ended.'}</p>}
        <div className="cc-podium" aria-label="Revealed podium places" aria-live="polite">{game.podium.map(row=><article className="cc-podium-entry" data-place={row.place} key={row.place}>
          <span className="cc-podium-place">{['Champion','Second place','Third place'][row.place-1]}</span>
          <h2>{row.label}</h2><strong>{row.score} pts</strong>
        </article>)}</div>
      </div>}
      {fitLeaderboard&&<StageLeaderboard rows={game.leaderboard} finale={sharedFinale}/>}
      {!fitLeaderboard && game.kind==='live' && game.leaderboard && <><h2 className="cc-live-leaderboard-heading">{game.phase==='finished'?'Audience champions':'Leaderboard'}</h2><Results rows={game.leaderboard}/>{player&&game.feedback&&<p>Your rank · {game.feedback.rank}</p>}</>}
      {game.kind==='quran' && !game.ended_early && (game.guided&&game.count>0&&game.current&&(!game.passage||game.closed&&!game.ready_to_mark)&&!game.question_number?<div className="cc-hero"><h1>{game.current.name}</h1><p>Choose a question</p><div className="cc-tiles"  style={{'--cc-columns':3}}>{Array.from({length:game.count},(_,i)=><button disabled key={i}>{game.used.includes(i)?'✓':i+1}</button>)}</div></div>:game.passage&&!game.closed&&!game.paused?<Passage game={game} publicView/>:game.phase==='finished' ? <div><h1>Category results</h1>{[...new Set(game.results?.map(row=>row.category))].map(category=><section key={category}><h2>{category}</h2><Results rows={game.results.filter(row=>row.category===category)}/></section>)}</div> : <div className="cc-hero"><small>{game.current?.category || 'INDIVIDUAL COMPETITION'}</small><h1>{game.current?.name || 'Qur’an competition'}</h1><p>{game.question_number ? 'Question '+game.question_number+' / '+(game.question_total??game.count) : game.phase==='reciting'?'Please listen in silence.':'Preparing for the next recitation.'}</p></div>)}
      {game.paused && <div className="cc-pause-overlay"><span>Ⅱ</span><h1>Match paused</h1><p>Your progress is saved.</p></div>}
    </main>
    {player&&game.review&&<Review review={game.review}/>}
    <footer className="cc-stage-footer"><span>{role==='seat' ? game.teams?.[game.seat]?.name+' · Contestant' : role==='player' ? game.me?.label+(game.me?.score!=null?' · '+game.me.score+' pts':'') : role==='host' ? 'Games master · Private control' : 'Dawana Islamic Foundation'}</span><span>THE OUTLIERS · DIC ’26</span></footer>
  </section>
}

