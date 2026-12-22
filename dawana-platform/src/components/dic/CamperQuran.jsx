import { useState } from 'react'
import { participantRequest } from '../../services/participantApi'
import './CamperQuran.css'

export default function CamperQuran({ participant }) {
  const [info,setInfo]=useState(null)
  const [parts,setParts]=useState([])
  const [error,setError]=useState('')
  const [busy,setBusy]=useState(false)
  const [show,setShow]=useState(false)
  const [saved,setSaved]=useState(false)
  const item_id=Number(participant.registration_item_id)
  async function request(save=false,withdraw=false) {
    setBusy(true)
    setError('')
    try {
      const response=await participantRequest(save?'/quran/':'/quran/?item_id='+item_id,
        save?{item_id,parts,event:info.event,withdraw}:undefined)
      setInfo(response)
      setParts(response.parts)
      setSaved(save)
    } catch(e) { setError(e.message);setInfo(null) }
    finally { setBusy(false) }
  }
  const changed=parts.join()!==info?.parts.join()
  return <section className="cp-card cp-quran">
    <button type="button" className="cp-q-toggle" aria-expanded={show} onClick={()=>{
      if(!show){setSaved(false);request()}
      setShow(!show)
    }}>Qur’an Competition <span>{show?'Close':info?.parts.length?'My entry':'Register'}</span></button>
    {show&&<div>
      {busy&&<p role="status">Please wait…</p>}
      {error&&<p role="alert">{error} <button onClick={()=>request()}>Retry</button></p>}
      {info&&<>
        <p><strong>{participant.name}</strong></p>
        {!!info.parts.length&&<p role="status">Registered · Juz {info.parts.join(', ')}</p>}
        {!info.open?<p>Registration is closed.</p>:<>
          {saved&&!info.parts.length&&<p role="status">Entry withdrawn.</p>}
          <p>Choose up to three ajzā’ you have memorised.</p>
          <div className="cp-juz">{Array.from({length:30},(_,i)=>i+1).map(n=>
            <button key={n} type="button" aria-label={'Juz '+n} aria-pressed={parts.includes(n)}
              disabled={busy||(!parts.includes(n)&&parts.length===3)}
              onClick={()=>setParts(parts.includes(n)?parts.filter(x=>x!==n):[...parts,n].sort((a,b)=>a-b))}>{n}</button>)}</div>
          {!!parts.length&&<p>{parts.length===1?'One Juz’ · 4 questions · 10 lines each':parts.length===2?'Two Ajzā’ · 6 questions · 15 lines each':'Three Ajzā’ · 6 questions · 15 lines each'}</p>}
          <div className="cp-q-buttons">
            {(!info.parts.length||changed)&&<button disabled={!parts.length||busy} onClick={()=>request(true)}>{info.parts.length?'Save changes':'Register'}</button>}
            {!!info.parts.length&&<button disabled={busy} onClick={()=>{if(window.confirm('Withdraw from the Qur’an competition?'))request(true,true)}}>Withdraw</button>}
          </div>
        </>}
      </>}
    </div>}
  </section>
}
