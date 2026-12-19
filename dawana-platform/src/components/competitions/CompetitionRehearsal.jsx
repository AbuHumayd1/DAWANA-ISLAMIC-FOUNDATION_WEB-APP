/* Preview branch only. No network requests, database, credentials or real questions. */
import { useState } from 'react'
import CompetitionStage from './CompetitionStage'
import './competition.css'

const teams=[{id:1,name:'Emerald House',colour:'#427f61'},{id:2,name:'Sapphire House',colour:'#497fb1'}]
const questions=[
  {prompt:'How many days are in one week?',options:['Five','Seven','Eight','Ten'],correct:1},
  {prompt:'Which shape has exactly three sides?',options:['Square','Circle','Triangle','Rectangle'],correct:2},
  {prompt:'What is the next number: 2, 4, 6, 8…?',options:['Nine','Ten','Eleven','Twelve'],correct:1},
  {prompt:'Which direction does the sun rise from?',options:['North','West','East','South'],correct:2},
]
function clock(seconds){const time=Date.now();return {server_time:time/1000,receivedAt:time,deadline:time/1000+seconds}}
function base(kind){
  return {id:'rehearsal-'+kind,kind,name:'DIC ’26 · Design rehearsal',phase:kind==='quest'?'board':kind==='live'?'lobby':'ready',
    preview:true,teams,scores:[0,0],active:0,match:0,tiles:4,used:[],selected:null,question:null,paused:false,deadline:null,
    index:-1,count:3,pin:'482613',players:12,answered:0,me:{label:'Preview camper',score:0},current:null}
}
function publicQuestion(q,reveal=false){return {prompt:q.prompt,options:q.options,...(reveal?{correct:q.correct}:{})}}
export default function CompetitionRehearsal(){
  const [kind,setKind]=useState('quest')
  const [game,setGame]=useState(()=>base('quest'))
  const [player,setPlayer]=useState(false)
  const [answer,setAnswer]=useState(null)
  const [saved,setSaved]=useState(false)
  function reset(k){setKind(k);setGame(base(k));setPlayer(false);setAnswer(null);setSaved(false)}
  function patch(values){setGame(g=>({...g,...values}))}
  function action(body){
    if(game.paused)return
    if(body.action==='select'&&game.phase==='board')patch({phase:'selection',selected:body.tile})
    if(body.action==='answer'&&kind==='live'&&game.phase==='question'&&!game.submitted){setAnswer(body.option);patch({submitted:true,selected_answer:body.option,answered:8});setSaved(true)}
    if(body.action==='answer'&&kind==='quest'&&['question','steal'].includes(game.phase)){setAnswer(body.option);patch({phase:game.phase==='steal'?'steal_answer':'answer',submitted:true});setSaved(true)}
  }
  const questQuestion=questions[game.selected??0]
  const liveQuestion=questions[Math.max(0,game.index)%questions.length]
  function resolveQuest(){
    if(answer!==questQuestion.correct&&game.phase!=='steal_answer'){
      patch({phase:'steal',active:1-game.active,submitted:false,...clock(15)});setAnswer(null);setSaved(false);return
    }
    const scores=[...game.scores]
    if(answer===questQuestion.correct)scores[game.active]+=game.phase==='steal_answer'?5:10
    patch({phase:'reveal',scores,deadline:null,question:publicQuestion(questQuestion,true),submitted:false});setAnswer(null)
  }
  function nextQuest(){
    const used=[...game.used,game.selected]
    patch({phase:used.length===4?'finished':'board',used,selected:null,question:null,active:1-game.active,winner:teams[Number(game.scores[1]>game.scores[0])]})
    setSaved(false)
  }
  function nextLive(){
    const index=game.index+1
    patch(index===3?{phase:'finished',question:null,deadline:null}:{phase:'question',index,question:publicQuestion(questions[index]),submitted:false,selected_answer:null,leaderboard:null,answered:0,...clock(20)})
    setAnswer(null);setSaved(false)
  }
  const btn=(label,fn,disabled=false)=><button type="button" className="cc-button" onClick={fn} disabled={disabled}>{label}</button>
  const status=game.phase
  return <div className="cc-rehearsal">
    <div className="cc-rehearsal-panel">
      <div><b>DIC Competition Centre</b><p>DESIGN REHEARSAL ONLY · Synthetic data · Not a live competition</p></div>
      <div className="cc-actions">{[['quest','DIC Quest'],['live','DIC Live'],['quran','Qur’an competition']].map(([k,label])=><button key={k} className={k===kind?'cc-primary':'cc-button'} onClick={()=>reset(k)}>{label}</button>)}{btn('Reset',()=>reset(kind))}</div>
    </div>
    <CompetitionStage game={kind==='quest'&&player?{...game,seat:game.active,seat_match:0}:game} role={player?(kind==='quest'?'seat':'player'):'display'} onAction={action}/>
    <section className="cc-rehearsal-control"><h2>Rehearsal controls</h2><p>Simulate the games master, contestant and judge views. The actual internet multiplayer system is separate.</p>
      <div className="cc-actions">
        {kind==='quest'&&<>
          {status==='board'&&btn(player?'Projector view':'Contestant view',()=>setPlayer(!player))}
          {status==='board'&&Array.from({length:game.tiles},(_,i)=><button key={i} className="cc-button" disabled={game.used.includes(i)} onClick={()=>action({action:'select',tile:i})}>Choose {i+1}</button>)}
          {status==='selection'&&btn('Show question & start timer',()=>patch({phase:'question',question:publicQuestion(questQuestion),...clock(30)}))}
          {['question','steal'].includes(status)&&!game.paused&&<>{btn('Contestant view',()=>setPlayer(!player))}{questQuestion.options.map((op,i)=><button className="cc-button" key={i} onClick={()=>action({action:'answer',option:i})}>{'ABCD'[i]} · {op}</button>)}</>}
          {['answer','steal_answer'].includes(status)&&btn('Confirm answer',resolveQuest)}
          {status==='reveal'&&btn('Continue to board',nextQuest)}
          {status!=='finished'&&btn(game.paused?'Resume match':'Pause match',()=>{if(game.paused){patch({paused:false,deadline:game.remaining===null?null:Date.now()/1000+game.remaining,receivedAt:Date.now(),server_time:Date.now()/1000})}else patch({paused:true,remaining:game.deadline===null?null:Math.max(0,game.deadline-Date.now()/1000),deadline:null})})}
        </>}
        {kind==='live'&&<>
          {status==='lobby'&&btn('Start audience game',()=>{setPlayer(true);nextLive()})}
          {status==='question'&&btn('Reveal results',()=>{patch({phase:'reveal',question:publicQuestion(liveQuestion,true),deadline:null,leaderboard:[{label:'Preview camper',score:answer===liveQuestion.correct?1000:0},{label:'Guest 02',score:760},{label:'Guest 03',score:650}].sort((a,b)=>b.score-a.score)});setPlayer(false)})}
          {status==='reveal'&&btn('Next question',()=>{setPlayer(true);nextLive()})}
          {status!=='lobby'&&btn(player?'Projector view':'Phone player view',()=>setPlayer(!player))}
        </>}
        {kind==='quran'&&<>
          {status==='ready'&&btn('Call contestant',()=>patch({phase:'reciting',current:{name:'Sample contestant',category:'Memorisation category'}}))}
          {status==='reciting'&&btn('Simulate private judging',()=>{setSaved(true);patch({phase:'ready',current:null})})}
          {saved&&status!=='finished'&&btn('Publish reviewed results',()=>patch({phase:'finished',results:[{id:'sample',name:'Sample contestant',category:'Memorisation category',score:92,rank:1}]}))}
        </>}
      </div>{saved&&<p role="status">✓ Sample selection recorded for this rehearsal session.</p>}
    </section>
  </div>
}
