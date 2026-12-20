import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { participantRequest } from '../../services/participantApi'
import './CamperKahoot.css'

export default function CamperKahoot({ participant }) {
  const [pin,setPin] = useState('')
  const [busy,setBusy] = useState(false)
  const [error,setError] = useState('')
  const navigate = useNavigate()
  async function join(event) {
    event.preventDefault()
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const result = await participantRequest('/kahoot/', {item_id:Number(participant.registration_item_id),pin})
      navigate('/dic/competition/play/'+result.id+'#'+result.token)
    } catch (e) {
      setError(e.message)
    } finally {
      setBusy(false)
    }
  }
  return <section className="cp-card cp-kahoot">
    <div><strong>DIC Kahoot</strong><p>Join as {participant.name}. Your score appears under a game alias.</p></div>
    <form onSubmit={join}>
      <input aria-label="Kahoot game PIN" placeholder="6-digit PIN" inputMode="numeric" pattern="[0-9]{6}" required maxLength={6}
        value={pin} onChange={e=>setPin(e.target.value.replace(/[^0-9]/g,''))}/>
      <button disabled={busy}>{busy?'Joining…':'Join game'}</button>
    </form>
    {error&&<p role="alert">{error}</p>}
  </section>
}
