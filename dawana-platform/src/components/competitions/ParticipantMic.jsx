import { useParticipantMicSender } from './participantMic'
import './participantMic.css'

export default function ParticipantMic({eventId,token,enabled}) {
  const mic=useParticipantMicSender({eventId,token,enabled})
  if(!enabled)return null
  const running=['preparing','connecting','connected'].includes(mic.status)
  return <section className="qr-participant-mic" aria-label="Participant microphone">
    <div><strong>Microphone</strong><p role="status">{mic.status==='connected'?'Connected to host':mic.status==='connecting'?'Connecting to host…':mic.status==='preparing'?'Preparing microphone…':'Share your voice with the host'}</p></div>
    <button type="button" className={'cc-button '+(running?'':'cc-primary')} onClick={running?mic.stop:mic.start}>{running?'Stop microphone':'Start microphone'}</button>
    {mic.error&&<p role="alert">{mic.error}</p>}
  </section>
}
