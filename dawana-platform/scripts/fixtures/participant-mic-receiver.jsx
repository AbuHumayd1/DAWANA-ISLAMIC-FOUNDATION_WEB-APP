import {createRoot} from 'react-dom/client'
import {useState,useEffect,useRef} from 'react'
import {useParticipantMic} from '../../src/components/competitions/participantMic.js'
function Harness(){
 const [enabled,setEnabled]=useState(false)
 const context=useRef(null)
 const remote=useParticipantMic({eventId:'synthetic',entry:'camper',slot:0,enabled})
 useEffect(()=>{
   if(!remote.stream || !context.current)return
   const source=context.current.createMediaStreamSource(remote.stream)
   const analyser=context.current.createAnalyser();source.connect(analyser);const mute=context.current.createGain();mute.gain.value=0;analyser.connect(mute);mute.connect(context.current.destination)
   const buf=new Float32Array(analyser.fftSize)
   let timer
   const sample=()=>{analyser.getFloatTimeDomainData(buf);window.mediaPeak=Math.max(window.mediaPeak||0,...buf.map(x=>Math.abs(x)));timer=requestAnimationFrame(sample)}
   sample()
   return()=>{source.disconnect();analyser.disconnect();mute.disconnect();cancelAnimationFrame(timer)}
 },[remote.stream])
 return <main><button onClick={()=>{context.current=new AudioContext();context.current.resume();setEnabled(true)}}>Choose participant microphone</button><button onClick={remote.retry}>Reconnect microphone</button><button onClick={()=>setEnabled(false)}>Use host microphone</button><p id="status">{remote.status}</p><p id="error">{remote.error}</p></main>
}
createRoot(document.getElementById('root')).render(<Harness/>)
