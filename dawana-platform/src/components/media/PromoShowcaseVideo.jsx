import { useEffect, useRef, useState } from 'react'
import './PromoShowcaseVideo.css'

export default function PromoShowcaseVideo(props) {
  // A changed source gets a new unloaded player rather than retaining old bytes.
  return <PromoPlayer key={props.src} {...props}/>
}

function PromoPlayer({src, poster, title, description, suspended=false}) {
  const frame=useRef(null), player=useRef(null)
  const [ratio,setRatio]=useState(null)
  const [muted,setMuted]=useState(true)
  const [playing,setPlaying]=useState(false)
  const [failed,setFailed]=useState(false)
  const [started,setStarted]=useState(false)
  useEffect(()=>{
    const page=()=>{if(document.hidden)player.current?.pause()}
    document.addEventListener('visibilitychange',page)
    const observer=typeof IntersectionObserver==='undefined'?null:new IntersectionObserver(entries=>{
      if(!entries[0].isIntersecting || entries[0].intersectionRatio<.5)player.current?.pause()
    },{threshold:[0,.5]})
    if(frame.current)observer?.observe(frame.current)
    return ()=>{observer?.disconnect();document.removeEventListener('visibilitychange',page)}
  },[])
  useEffect(()=>{
    if(!poster)return
    let live=true
    const image=new Image()
    image.onload=()=>{if(live&&image.naturalHeight)setRatio(old=>old||image.naturalWidth/image.naturalHeight)}
    image.src=poster
    return ()=>{live=false}
  },[poster])
  useEffect(()=>{if(suspended)player.current?.pause()},[suspended])

  function toggle(){
    const video=player.current
    if(!video||failed||suspended)return
    if(!video.paused){video.pause();return}
    // No source is attached until this explicit click. Attach and play in
    // the same user gesture (including iOS), not a visibility/effect callback.
    if(!video.getAttribute('src')){video.src=src;setStarted(true)}
    video.play()?.catch(()=>setPlaying(false))
  }
  function toggleSound(){
    const video=player.current
    if(!video)return
    video.muted=!video.muted
    setMuted(video.muted)
  }
  const shape=ratio&&ratio<.85?'portrait':ratio&&ratio<=1.2?'square':'landscape'
  return <div className={'promo-showcase promo-showcase--'+shape}>
    <div ref={frame} className="promo-showcase-frame" style={{aspectRatio:ratio||16/9}}>
      <video ref={player} poster={poster} muted={muted} playsInline preload="none"
        aria-label={title} onLoadedMetadata={e=>{const v=e.currentTarget;if(v.videoHeight)setRatio(v.videoWidth/v.videoHeight)}}
        onPlay={()=>setPlaying(true)} onPause={()=>setPlaying(false)} onEnded={()=>setPlaying(false)} onError={()=>{if(player.current?.getAttribute('src'))setFailed(true)}}/>
      <button className="promo-showcase-surface" type="button" onClick={toggle} disabled={failed} aria-label={(playing?'Pause ':'Play ')+title}/>
      <div className="promo-showcase-overlay"><h3>{title}</h3></div>
      <div className="promo-showcase-actions">
        <button type="button" onClick={toggleSound} aria-label={muted?'Unmute video':'Mute video'} aria-pressed={!muted} disabled={failed}>
          <svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="M3 9h4l5-4v14l-5-4H3z"/>{muted?<path d="m16 9 6 6m0-6-6 6"/>:<><path d="M16 8a6 6 0 0 1 0 8"/><path d="M19 5a10 10 0 0 1 0 14"/></>}</svg>
        </button>
      </div>
      {!playing&&!failed&&<button type="button" className="promo-showcase-resume" onClick={toggle}>{started?'Resume video':'Watch video'}</button>}
      {failed&&<div className="promo-showcase-failure" role="status">Video temporarily unavailable. <a href={src}>Open video</a></div>}
    </div>
    {description&&<div className="promo-showcase-caption">{description.length>220?<details><summary>Read the story</summary><p>{description}</p></details>:<p>{description}</p>}</div>}
  </div>
}
