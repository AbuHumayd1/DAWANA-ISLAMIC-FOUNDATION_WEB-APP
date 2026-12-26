import { useCallback, useEffect, useRef, useState } from 'react'

// A short, quiet mechanical click (filtered noise), not a recording or music.
// Enable explicitly on the projector once; browsers require an activation.
export function useQuestTickSound() {
  const audio=useRef(null)
  const [enabled,setEnabled]=useState(false)
  useEffect(()=>()=>{audio.current?.close().catch(()=>{});audio.current=null},[])
  const toggle=useCallback(async()=>{
    if (enabled) {setEnabled(false);return}
    const Audio=globalThis.AudioContext || globalThis.webkitAudioContext
    if (!Audio) return
    try {
      audio.current ||= new Audio()
      await audio.current.resume()
      setEnabled(audio.current.state === 'running')
    } catch {setEnabled(false)}
  },[enabled])
  const play=useCallback(()=>{
    const ctx=audio.current
    if (!ctx || ctx.state!=='running' || document.hidden) return
    const time=ctx.currentTime
    const length=Math.max(1,Math.round(ctx.sampleRate*.035))
    const buffer=ctx.createBuffer(1,length,ctx.sampleRate)
    const values=buffer.getChannelData(0)
    for(let i=0;i<length;i++) values[i]=(Math.random()*2-1)*(1-i/length)**2
    const source=ctx.createBufferSource(), filter=ctx.createBiquadFilter(), gain=ctx.createGain()
    source.buffer=buffer;filter.type='bandpass';filter.frequency.value=1400;filter.Q.value=.9
    gain.gain.value=.16
    source.connect(filter).connect(gain).connect(ctx.destination)
    source.onended=()=>{source.disconnect();filter.disconnect();gain.disconnect()}
    source.start(time)
  },[])
  return {enabled,toggle,play}
}
