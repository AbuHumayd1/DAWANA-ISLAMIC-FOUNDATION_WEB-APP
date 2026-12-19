/* Branch-only visual review. The very same CompetitionStage serves the actual
   Operations host, projector and contestant routes. No API or real data. */
import { useEffect, useState } from 'react'
import CompetitionStage from './CompetitionStage'
import './competition.css'
import './competitionArena.css'

const teams = [
  {id:1,name:'Emerald House',colour:'#20563d'},
  {id:2,name:'Sapphire House',colour:'#2b4268'},
]
// Illustrative questions only; never treated as committee-approved content.
const questions = [
  {prompt:'Which city is home to the Ka’bah?',options:['Madinah','Makkah','Ta’if','Jerusalem'],correct:1},
  {prompt:'Which shape has exactly three sides?',options:['Square','Circle','Triangle','Rectangle'],correct:2},
  {prompt:'What is the next number: 2, 4, 6, 8…?',options:['Nine','Ten','Eleven','Twelve'],correct:1},
  {prompt:'In which direction does the sun rise?',options:['North','West','East','South'],correct:2},
  {prompt:'Which month comes after February?',options:['April','May','March','June'],correct:2},
  {prompt:'How many minutes are in an hour?',options:['30','45','60','90'],correct:2},
  {prompt:'What is 12 plus 8?',options:['18','20','22','24'],correct:1},
  {prompt:'How many sides does a square have?',options:['Three','Four','Five','Six'],correct:1},
  {prompt:'Which of these is a planet?',options:['Moon','Sun','Mars','Milky Way'],correct:2},
  {prompt:'What is half of 24?',options:['6','8','12','14'],correct:2},
  {prompt:'Which season follows summer in a four-season climate?',options:['Winter','Spring','Summer','Autumn'],correct:3},
  {prompt:'How many centimetres make a metre?',options:['10','50','100','1000'],correct:2},
  {prompt:'Which of these is a mammal?',options:['Eagle','Dolphin','Crocodile','Trout'],correct:1},
  {prompt:'Which number is an even number?',options:['11','15','18','21'],correct:2},
  {prompt:'How many hours are in one day?',options:['12','16','24','30'],correct:2},
]
function clock(seconds) {
  const time=Date.now()
  return {server_time:time/1000,receivedAt:time,deadline:time/1000+seconds,remaining:null}
}
function base(kind) {
  return {
    id:'review-'+kind,kind,name:kind==='quest'?'DIC Quest':kind==='live'?'DIC Live':'Qur’an competition',
    class_label:kind==='quest'?'TA’LIM ROUND':undefined,
    phase:kind==='quest'?'board':kind==='live'?'lobby':'ready',preview:true,
    teams,scores:[0,0],active:0,turn:0,match:0,tiles:15,used:[],selected:null,question:null,
    paused:false,deadline:null,index:-1,count:3,pin:'482613',players:12,answered:0,
    me:{label:'Example camper',score:0},current:null,
  }
}
const questionFor = game => questions[game.selected??Math.max(0,game.index)]
function questionView(q, reveal=false) {
  return {prompt:q.prompt,options:q.options,...(reveal?{correct:q.correct}:{})}
}
const views = {
  quest:[['seat0','House A'],['host','Games master'],['seat1','House B'],['display','Projector']],
  live:[['host','Games master'],['player','Audience phone'],['display','Projector']],
  quran:[['host','Games master'],['judge','Private judge'],['display','Projector']],
}

export default function CompetitionRehearsal() {
  const [kind,setKind] = useState('quest')
  const [game,setGame] = useState(()=>base('quest'))
  const [view,setView] = useState('display')
  const [answer,setAnswer] = useState(null)
  const [saved,setSaved] = useState(false)
  const [now,setNow] = useState(Date.now())
  useEffect(()=>{const t=setInterval(()=>setNow(Date.now()),250);return ()=>clearInterval(t)},[])
  function reset(k=kind) {setKind(k);setGame(base(k));setView('display');setAnswer(null);setSaved(false)}
  function patch(values) {setGame(g=>({...g,...values}))}
  const question=questionFor(game)
  const status=game.phase
  const expired=game.deadline!=null&&now/1000>=game.deadline
  const seat=view==='seat0'?0:view==='seat1'?1:null
  const isHost=view==='host'
  const role=seat!==null?'seat':view==='player'?'player':isHost?'host':'display'
  function action(body) {
    if(game.paused)return
    if(body.action==='select'&&status==='board'&&(isHost||seat===game.active)&&!game.used.includes(body.tile)) {
      patch({phase:'selection',selected:body.tile})
    }
    if(body.action==='answer'&&!expired) {
      if(kind==='live'&&status==='question'&&!game.submitted&&view==='player') {
        setAnswer(body.option);patch({submitted:true,selected_answer:body.option,answered:8});setSaved(true)
      }
      if(kind==='quest'&&['question','steal'].includes(status)&&(seat===game.active||isHost)) {
        setAnswer(body.option);patch({phase:status==='steal'?'steal_answer':'answer',submitted:true});setSaved(true)
      }
    }
  }
  function openQuestion() {
    setAnswer(null);setSaved(false)
    patch({phase:'question',question:questionView(question),submitted:false,...clock(30)})
  }
  function resolveQuest() {
    const steal=status==='steal'||status==='steal_answer'
    const right=answer===question.correct
    if(!right&&!steal) {
      patch({phase:'steal',active:1-game.active,submitted:false,selected_answer:null,...clock(15)})
      setAnswer(null);setSaved(false);return
    }
    const scores=[...game.scores]
    if(right)scores[game.active]+=steal?5:10
    patch({phase:'reveal',scores,deadline:null,question:questionView(question,true),submitted:false,selected_answer:null})
    setAnswer(null)
  }
  function nextQuest() {
    const used=[...game.used,game.selected]
    const next=1-game.turn
    patch({phase:used.length===game.tiles?'finished':'board',used,selected:null,question:null,active:next,turn:next,submitted:false,winner:teams[Number(game.scores[1]>game.scores[0])]})
    setSaved(false)
  }
  function togglePause() {
    const time=Date.now()
    if(game.paused)patch({paused:false,deadline:game.remaining===null?null:time/1000+game.remaining,server_time:time/1000,receivedAt:time,remaining:null})
    else patch({paused:true,remaining:game.deadline===null?null:Math.max(0,game.deadline-time/1000),deadline:null})
  }
  function nextLive() {
    const index=game.index+1
    patch(index===game.count?{phase:'finished',question:null,deadline:null}:{phase:'question',index,question:questionView(questions[index]),submitted:false,selected_answer:null,leaderboard:null,answered:0,...clock(20)})
    setAnswer(null);setSaved(false)
  }
  function revealLive() {
    const score=(game.me.score||0)+(answer===question.correct?1000:0)
    patch({phase:'reveal',question:questionView(question,true),deadline:null,me:{...game.me,score},leaderboard:[
      {label:'Example camper',score},{label:'Guest 02',score:760},{label:'Guest 03',score:650},
    ].sort((a,b)=>b.score-a.score)})
  }
  const button=(label,fn,disabled=false,primary=false)=><button type="button" className={primary?'cc-primary':'cc-button'} onClick={fn} disabled={disabled}>{label}</button>
  const gameView={...game,
    // Projector never shows a seat's selected option before the reveal.
    ...(kind==='quest'?{seat,seat_match:0,selected_answer:seat===game.active&&game.submitted?answer:null,submitted:seat===null?game.submitted:seat===game.active&&game.submitted}:{}),
    ...(kind==='live'&&view!=='player'?{selected_answer:null,submitted:false}:{}),
  }
  return <div className="cc-rehearsal cc-design-review">
    <header className="cc-review-top">
      <div className="cc-review-brand"><img src="/dawana-official-logo.png" alt="Dawana"/><div><strong>Competition Centre</strong><small>DESIGN REVIEW · Example data only</small></div></div>
      <nav aria-label="Competition" className="cc-review-competition">
        {[['quest','DIC Quest'],['live','DIC Live'],['quran','Qur’an']].map(([k,label])=><button key={k} className={k===kind?'cc-review-active':''} onClick={()=>reset(k)} aria-pressed={k===kind}>{label}</button>)}
      </nav>
      {button('Reset',()=>reset())}
    </header>
    <div className="cc-review-views">
      <nav aria-label="Review view">{views[kind].map(([v,label])=><button type="button" key={v} onClick={()=>setView(v)} className={v===view?'cc-review-view-active':''} aria-pressed={v===view}>{label}</button>)}</nav>
      <span>{kind==='quest'&&status==='board'?'Choose House A or Games master to select a number.':kind==='quest'&&status==='selection'?'Switch to Games master to reveal.':kind==='quest'&&['question','steal'].includes(status)?'Switch to the active house to answer.':kind==='quest'&&['answer','steal_answer'].includes(status)?'Switch to Games master to confirm.':kind==='live'?'Use the view buttons to try the audience game.':'Use each view to call, judge and publish.'}</span>
    </div>
    <div className={'cc-review-workspace '+(isHost||view==='judge'?'cc-review-control-open':'')}>
      <CompetitionStage game={gameView} role={role} onAction={action}/>
      {(isHost||view==='judge')&&<aside className="cc-review-console">
        <div className="cc-review-console-heading"><small>{view==='judge'?'PRIVATE JUDGING':'PRIVATE CONTROL'}</small><h2>{view==='judge'?'Judge’s desk':'Games master'}</h2><p>{kind==='quest'?'Quarterfinal · '+teamName(game.active):game.name}</p></div>
        {kind==='quest'&&<>
          {game.paused?<div className="cc-review-command"><p>The match is paused.</p>{button('Resume match',togglePause,false,true)}</div>:<>
            {status==='board'&&<div className="cc-review-command"><h3>Choose a number</h3><p>Either use the active house’s laptop or select manually here.</p><div className="cc-review-number-buttons">{Array.from({length:game.tiles},(_,i)=><button key={i} type="button" disabled={game.used.includes(i)} onClick={()=>action({action:'select',tile:i})}>{String(i+1).padStart(2,'0')}</button>)}</div></div>}
            {status==='selection'&&<div className="cc-review-command"><small>QUESTION REQUESTED</small><strong className="cc-review-number">{String(game.selected+1).padStart(2,'0')}</strong><p>{teamName(game.active)} selected this question.</p>{button('Reveal question',openQuestion,false,true)}{button('Return to number board',()=>patch({phase:'board',selected:null}))}</div>}
            {['question','steal','answer','steal_answer'].includes(status)&&<div className="cc-review-command"><small>PRIVATE ANSWER KEY</small><div className="cc-review-key"><b>{'ABCD'[question.correct]}</b><strong>{question.options[question.correct]}</strong></div>
              {['answer','steal_answer'].includes(status)?<><p>Locked answer: <b>{'ABCD'[answer]} · {question.options[answer]}</b></p>{button('Confirm answer',resolveQuest,false,true)}</>:<><p>Waiting for {teamName(game.active)}.</p><div className="cc-review-answer-buttons">{question.options.map((op,i)=><button key={i} type="button" disabled={expired} onClick={()=>action({action:'answer',option:i})}>{'ABCD'[i]} · {op}</button>)}</div>{button('Close expired opportunity',resolveQuest,!expired,true)}</>}
            </div>}
            {status==='reveal'&&<div className="cc-review-command"><p>Scores updated. You can return to the number board.</p>{button('Continue to board',nextQuest,false,true)}</div>}
            {status!=='finished'&&button('Pause match',togglePause)}
          </>}
        </>}
        {kind==='live'&&<div className="cc-review-command">
          {status==='lobby'&&button('Start audience game',nextLive,false,true)}
          {status==='question'&&<><p>{game.answered} / {game.players} sample responses</p>{button('Reveal results',revealLive,!game.submitted&&!expired,true)}</>}
          {status==='reveal'&&button(game.index+1===game.count?'Finish audience game':'Next question',nextLive,false,true)}
        </div>}
        {kind==='quran'&&<div className="cc-review-command">
          {view==='host'&&status==='ready'&&!saved&&button('Call contestant',()=>patch({phase:'reciting',current:{name:'Sample contestant',category:'Memorisation category'}}),false,true)}
          {view==='judge'&&status==='reciting'&&<><h3>Sample contestant</h3><p>Private sample marks: Memorisation 46/50, Tajweed 28/30, Fluency 14/15, Presentation 4/5.</p>{button('Submit sample marks',()=>setSaved(true),saved,true)}</>}
          {view==='host'&&status==='reciting'&&<p>{saved?'Sample private marks submitted.':'Waiting for the judge’s marks.'}</p>}
          {view==='host'&&saved&&status!=='finished'&&button('Publish reviewed results',()=>patch({phase:'finished',results:[{id:'sample',name:'Sample contestant',category:'Memorisation category',score:92,rank:1}]}),false,true)}
        </div>}
        {saved&&<p className="cc-review-saved" role="status">✓ Example selection recorded for this session.</p>}
      </aside>}
    </div>
  </div>
}
function teamName(seat){return teams[seat]?.name||'House'}
