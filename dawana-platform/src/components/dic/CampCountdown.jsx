import {useEffect,useState} from 'react'
import {campClock} from '../../services/campClock'
import {campDate} from '../../services/dicPresentation'
import './CampCountdown.css'
export function useCampClock(edition){
 const [now,setNow]=useState(()=>Date.now())
 useEffect(()=>{const sync=()=>setNow(Date.now());sync();const timer=setInterval(sync,1000);document.addEventListener('visibilitychange',sync);return()=>{clearInterval(timer);document.removeEventListener('visibilitychange',sync)}},[])
 return campClock(edition,now)
}
export default function CampCountdown({edition,compact=false,staff=false,showDates=true}){
 const clock=useCampClock(edition)
 if(!clock)return null
 const before=clock.stage==='before',after=clock.stage==='after'
 const heading=before?'The journey begins in':after?'Until we meet again':clock.stage==='final'?'The final day':clock.stage==='arrival'?'Welcome to camp':'Make today count'
 return <section className={'camp-countdown'+(compact?' camp-countdown--compact':'')} aria-label="Camp countdown">
 <span className="camp-countdown-kicker">{staff?'CAMP OPERATIONS':edition.name||'DARUL ISLAM CAMP'}</span>
 <h2>{heading}</h2>
 {before?<div className="camp-countdown-digits" role="timer" aria-live="off" aria-label="Time until the first camp day at midnight West Africa Time">{[['days','Days'],['hours','Hours'],['minutes','Minutes'],['seconds','Seconds']].map(([key,label])=><div key={key}><strong>{String(clock[key]).padStart(2,'0')}</strong><span>{label}</span></div>)}</div>:<><p>{after?'This camp edition has concluded.':`Day ${clock.day} of ${clock.total} · Darul Islam Camp is underway.`}</p><progress max={clock.total} value={clock.day} aria-label="Camp calendar progress"/></>}
 {showDates && <p className="camp-countdown-date">{campDate(edition.camp_start_date)} – {campDate(edition.camp_end_date)}</p>}
 {before&&<small>{staff ? "Countdown to the first camp day · WAT" : "Knowledge, faith and community await."}</small>}
 </section>
}
