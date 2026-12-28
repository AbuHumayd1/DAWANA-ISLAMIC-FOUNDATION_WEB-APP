import { useCallback, useEffect, useRef, useState } from 'react'
import { getOfficial, postOfficial, publicGame } from './competitionApi.js'

// Free public STUN discovers peer addresses; no TURN relay, audio upload,
// recording, or speech service. A restrictive network can require the
// physical host microphone instead. The browser encrypts the direct media.
export const participantMicIceServers = [{ urls: 'stun:stun.cloudflare.com:3478' }]
const initial = { stream: null, status: 'idle', error: '' }
const message = error => error?.message || 'Microphone connection failed.'
const sleep = (ms, signal) => new Promise((resolve,reject) => {
  if (signal.aborted) return reject(new DOMException('Stopped','AbortError'))
  const abort = () => { clearTimeout(timer); reject(new DOMException('Stopped','AbortError')) }
  const timer = setTimeout(() => { signal.removeEventListener('abort',abort); resolve() }, ms)
  signal.addEventListener('abort',abort,{once:true})
})

export function gatherMicIce(peer, signal, timeout = 3500) {
  if (signal.aborted) return Promise.reject(new DOMException('Stopped','AbortError'))
  if (peer.iceGatheringState === 'complete') return Promise.resolve()
  return new Promise((resolve,reject) => {
    const done = error => { clearTimeout(timer); peer.removeEventListener('icegatheringstatechange',changed); signal.removeEventListener('abort',abort); error ? reject(error) : resolve() }
    const changed = () => { if (peer.iceGatheringState === 'complete') done() }
    const abort = () => done(new DOMException('Stopped','AbortError'))
    const timer = setTimeout(() => done(),timeout)
    peer.addEventListener('icegatheringstatechange',changed)
    signal.addEventListener('abort',abort,{once:true})
    changed()
  })
}
function available() {
  return typeof RTCPeerConnection !== 'undefined'
}
function toDescription(peer) {
  if (!peer.localDescription?.sdp || !peer.localDescription.sdp.includes('a=candidate:')) throw new Error('No direct audio connection could be prepared.')
  return peer.localDescription.sdp
}

// Host side: open an explicit receiving session only when the host chooses
// participant audio. The returned stream is for local recognition, never an
// audible audio element (no loudspeaker feedback). Scope changes close every peer.
export function useParticipantMic({ eventId, entry, slot, enabled }) {
  const [state,setState] = useState(initial)
  const [attempt,setAttempt] = useState(0)
  const disposeRef = useRef(null)
  const retry = useCallback(() => setAttempt(x=>x+1),[])
  const stop = useCallback(() => { disposeRef.current?.(); setState(initial) },[])
  useEffect(() => {
    if (!enabled || !eventId || !entry || !Number.isInteger(slot) || slot < 0) {
      setState(initial)
      return
    }
    if (!available()) { setState({...initial,error:'This browser does not support a remote microphone. Use the host microphone.'}); return }
    const path='/events/'+eventId+'/voice-mic/'
    const controller=new AbortController(), signal=controller.signal
    let peer=null, session=null, stream=null, received=null, sink=null, audioContext=null, silentDestination=null, closed=false, ready=false, started=false
    const send=(body,opts={})=>postOfficial(path,body,{reuseCsrf:true,...opts})
    const close = () => {
      if (closed) return
      closed=true
      controller.abort()
      if(sink){sink.pause();sink.srcObject=null;sink.remove();sink=null}
      silentDestination?.stream.getTracks().forEach(track=>track.stop())
      if(audioContext){void audioContext.close().catch(()=>{});audioContext=null}
      received?.getTracks().forEach(track=>track.stop())
      if(peer) {peer.ontrack=null;peer.onconnectionstatechange=null;peer.close()}
      stream?.getTracks().forEach(track=>track.stop())
      if(session) void send({action:'stop',session_id:session}).catch(()=>{})
    }
    disposeRef.current=close
    const fail = error => {
      if(closed)return
      close()
      setState({stream:null,status:'error',error:message(error)+' Use the host microphone or reconnect.'})
    }
    function announce() {
      if(!closed && peer?.connectionState==='connected' && stream?.getAudioTracks().some(track=>track.readyState==='live')) {
        ready=true
        setState({stream,status:'connected',error:''})
      }
    }
    async function negotiate(offer) {
      if(started || closed)return
      started=true
      setState({...initial,status:'connecting'})
      peer=new RTCPeerConnection({iceServers:participantMicIceServers})
      peer.ontrack=async event=>{
        if(closed || event.track.kind!=='audio')return
        try{
          received=event.streams[0] || new MediaStream([event.track])
          // A MediaElementSource forces Chromium to decode remote RTP even
          // when direct MediaStreamSource capture stays silent. Give the
          // decoder a private, in-memory sink, never a speaker destination.
          // Local recognition consumes the original decoded remote track.
          audioContext=new AudioContext()
          sink=document.createElement('audio')
          sink.autoplay=false;sink.playsInline=true;sink.hidden=true
          sink.setAttribute('aria-hidden','true')
          const source=audioContext.createMediaElementSource(sink)
          silentDestination=audioContext.createMediaStreamDestination()
          source.connect(silentDestination)
          sink.srcObject=received
          document.body.append(sink)
          await Promise.all([audioContext.resume(),sink.play()])
          if(closed)return
          stream=received
          event.track.addEventListener('ended',()=>fail(new Error('Participant microphone ended.')),{once:true})
          announce()
        }catch(error){fail(error)}
      }
      peer.onconnectionstatechange=()=>{
        if(closed)return
        announce()
        if(['failed','closed','disconnected'].includes(peer.connectionState))fail(new Error('Participant microphone disconnected.'))
      }
      await peer.setRemoteDescription(offer)
      // The offer has exactly one audio sendonly transceiver. Force this
      // endpoint to be a receive-only sink even if a browser default differs.
      for(const transceiver of peer.getTransceivers())transceiver.direction='recvonly'
      await peer.setLocalDescription(await peer.createAnswer())
      await gatherMicIce(peer,signal)
      if(signal.aborted)return
      await send({action:'answer',session_id:session,sdp:toDescription(peer)},{signal})
    }
    async function run() {
      setState({...initial,status:'waiting'})
      const opened=await send({action:'open'},{signal})
      session=opened.session_id
      if(closed){
        if(session)void send({action:'stop',session_id:session}).catch(()=>{})
        return
      }
      if(!session)throw new Error('Open the contestant’s participant window first.')
      const startedAt=performance.now()
      while(!closed) {
        const reply=await getOfficial(path,{signal,cache:'no-store'})
        if(closed)return
        if(reply.session_id!==session)throw new Error('Microphone session ended.')
        if(reply.offer && !started)await negotiate(reply.offer)
        if(!ready && performance.now()-startedAt>45000)throw new Error('Participant microphone did not connect.')
        await sleep(ready?1500:400,signal)
      }
    }
    const background=()=>{if(document.hidden)fail(new Error('Microphone stopped in the background.'))}
    const offline=()=>fail(new Error('Microphone connection interrupted.'))
    document.addEventListener('visibilitychange',background)
    window.addEventListener('pagehide',offline)
    window.addEventListener('offline',offline)
    run().catch(error=>{if(!signal.aborted)fail(error)})
    return ()=>{document.removeEventListener('visibilitychange',background);window.removeEventListener('pagehide',offline);window.removeEventListener('offline',offline);close();if(disposeRef.current===close)disposeRef.current=null}
  },[eventId,entry,slot,enabled,attempt])
  return {...state,retry,stop}
}

// Participant side never imports the recognition model, passage or scoring
// code. The sole authorized outbound stream carries the consenting user's
// microphone to the authenticated receiving host, for the current question.
export function useParticipantMicSender({eventId,token,enabled}) {
  const [state,setState]=useState({status:'idle',error:''})
  const active=useRef(null)
  const stop=useCallback(()=>{
    active.current?.close()
    active.current=null
    setState({status:'idle',error:''})
  },[])
  useEffect(()=>{
    if(!enabled)stop()
    const background=()=>{if(document.hidden)stop()}
    window.addEventListener('offline',stop);window.addEventListener('pagehide',stop)
    document.addEventListener('visibilitychange',background)
    return ()=>{window.removeEventListener('offline',stop);window.removeEventListener('pagehide',stop);document.removeEventListener('visibilitychange',background);active.current?.close();active.current=null}
  },[enabled,eventId,token,stop])
  const start=useCallback(async ()=>{
    if(!enabled || !eventId || !token || active.current || document.hidden || !navigator.onLine)return
    if(!available() || !navigator.mediaDevices?.getUserMedia){
      setState({status:'error',error:'Use the host microphone. This browser cannot share audio.'});return
    }
    const path='/voice-mic/'+eventId+'/'
    const controller=new AbortController(),signal=controller.signal
    let peer=null,stream=null,session=null,closed=false,ready=false
    const get=()=>publicGame(path,token,null,signal)
    const send=body=>publicGame(path,token,body,signal)
    const close=()=>{
      if(closed)return
      closed=true
      controller.abort()
      if(peer){peer.onconnectionstatechange=null;peer.close()}
      stream?.getTracks().forEach(track=>track.stop())
      if(session)void publicGame(path,token,{action:'stop',session_id:session}).catch(()=>{})
    }
    const handle={close};active.current=handle
    const fail=error=>{
      if(closed)return
      close()
      if(active.current===handle){active.current=null;setState({status:'error',error:message(error)})}
    }
    try{
      setState({status:'preparing',error:''})
      // Request permission directly from the user's button gesture.
      stream=await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:false,noiseSuppression:false,autoGainControl:false},video:false})
      if(closed){stream.getTracks().forEach(track=>track.stop());return}
      const first=await get()
      if(closed)return
      session=first.session_id
      if(!session)throw new Error('Ask the host to select Participant microphone first.')
      peer=new RTCPeerConnection({iceServers:participantMicIceServers})
      for(const track of stream.getAudioTracks()){
        peer.addTransceiver(track,{direction:'sendonly',streams:[stream]})
        track.addEventListener('ended',()=>fail(new Error('Microphone was disconnected.')),{once:true})
      }
      peer.onconnectionstatechange=()=>{
        if(closed)return
        if(peer.connectionState==='connected'){ready=true;setState({status:'connected',error:''})}
        if(['failed','closed','disconnected'].includes(peer.connectionState))fail(new Error('Connection ended. Ask the host to reconnect.'))
      }
      setState({status:'connecting',error:''})
      await peer.setLocalDescription(await peer.createOffer())
      await gatherMicIce(peer,signal)
      await send({action:'offer',session_id:session,sdp:toDescription(peer)})
      const began=performance.now()
      let answered=false
      while(!closed){
        const reply=await get()
        if(closed)return
        if(reply.session_id!==session)throw new Error('Host microphone session ended.')
        if(reply.answer&&!answered){answered=true;await peer.setRemoteDescription(reply.answer)}
        if(!ready&&performance.now()-began>20000)throw new Error('Could not connect directly. Use the host microphone.')
        await sleep(ready?1500:400,signal)
      }
    }catch(error){if(!signal.aborted)fail(error)}
  },[eventId,token,enabled])
  return {...state,start,stop}
}
