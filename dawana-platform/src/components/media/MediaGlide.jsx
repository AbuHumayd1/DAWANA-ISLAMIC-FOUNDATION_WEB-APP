import { Children, useEffect, useLayoutEffect, useRef, useState } from 'react'
import './MediaGlide.css'

export default function MediaGlide({children, count, label, className='', auto=true, loop=false, centered=false}) {
  const track=useRef(null), region=useRef(null), busy=useRef(false), interacting=useRef(false), settle=useRef(null), frame=useRef(null)
  const [paused,setPaused]=useState(false), [hovered,setHovered]=useState(false), [focused,setFocused]=useState(false)
  const [visible,setVisible]=useState(false), [reduced,setReduced]=useState(false), [overflow,setOverflow]=useState(false), [position,setPosition]=useState(0)
  const slides=Children.toArray(children)
  // Only opt-in image/activity rails use inert duplicates; other media rails keep their original content.
  const wrap=loop && count>1 && slides.length===count
  const copies=wrap?3:1
  const offsets=node=>Array.from(node.children).map(child=>centered?child.offsetLeft+child.offsetWidth/2-node.clientWidth/2:child.offsetLeft-node.children[0].offsetLeft)
  const nearest=(node,values)=>values.reduce((best,value,i)=>Math.abs(value-node.scrollLeft)<Math.abs(values[best]-node.scrollLeft)?i:best,0)
  const jump=(node,left)=>{const old=node.style.scrollBehavior;node.style.scrollBehavior='auto';node.scrollLeft=left;node.style.scrollBehavior=old}
  const measure=()=>{
    const node=track.current;if(!node||!node.children.length)return
    const values=offsets(node),index=nearest(node,values)
    setOverflow(wrap||node.scrollWidth>node.clientWidth+2)
    setPosition(wrap?index%count:index)
  }
  const finish=()=>{
    const node=track.current;if(!node||!node.children.length)return
    if(interacting.current)return
    if(wrap){const values=offsets(node),index=nearest(node,values);if(index<count||index>=count*2)jump(node,values[count+index%count])}
    busy.current=false;measure()
  }
  const scheduleFinish=()=>{window.clearTimeout(settle.current);settle.current=window.setTimeout(finish,180)}
  useLayoutEffect(()=>{
    const node=track.current;if(!node||!node.children.length)return
    if(wrap)jump(node,offsets(node)[count])
    else jump(node,0)
    measure()
  },[count,wrap,centered])
  useEffect(()=>{
    const query=window.matchMedia('(prefers-reduced-motion: reduce)')
    const sync=()=>setReduced(query.matches)
    sync();query.addEventListener('change',sync)
    return ()=>query.removeEventListener('change',sync)
  },[])
  useEffect(()=>{
    const node=track.current;if(!node||!region.current)return
    const onScroll=()=>{if(frame.current===null)frame.current=requestAnimationFrame(()=>{frame.current=null;measure()});scheduleFinish()}
    node.addEventListener('scroll',onScroll,{passive:true})
    const resize=typeof ResizeObserver==='undefined'?null:new ResizeObserver(()=>{if(wrap&&!busy.current&&!interacting.current){const values=offsets(node);if(values.length)jump(node,values[count+nearest(node,values)%count])}measure()})
    resize?.observe(node)
    const observer=typeof IntersectionObserver==='undefined'?null:new IntersectionObserver(entries=>setVisible(entries[0].isIntersecting),{threshold:.25})
    if(!observer)setVisible(true)
    observer?.observe(region.current)
    return ()=>{resize?.disconnect();observer?.disconnect();node.removeEventListener('scroll',onScroll);window.clearTimeout(settle.current);if(frame.current!==null)cancelAnimationFrame(frame.current);frame.current=null}
  },[count,wrap,centered])
  function move(direction, automatic=false) {
    const node=track.current
    if(!node||node.children.length<2||interacting.current||(automatic&&busy.current))return
    if(automatic && (document.hidden || Array.from(node.querySelectorAll('iframe,video,audio')).some(el=>el.tagName==='IFRAME'||!el.paused)))return
    const values=offsets(node),index=nearest(node,values),end=node.scrollWidth-node.clientWidth
    let target
    if(wrap)target=values[Math.max(0,Math.min(values.length-1,index+direction))]
    else target=direction>0&&node.scrollLeft>=end-3?0:direction<0&&node.scrollLeft<=3?end:values[Math.max(0,Math.min(values.length-1,index+direction))]
    busy.current=true
    node.scrollTo({left:Math.max(0,Math.min(end,target)),behavior:reduced?'auto':'smooth'})
    scheduleFinish()
  }
  useEffect(()=>{
    if(!auto||!visible||!overflow||paused||hovered||focused||reduced)return
    const timer=window.setInterval(()=>move(1,true),6500)
    return ()=>window.clearInterval(timer)
  },[auto,visible,overflow,paused,hovered,focused,reduced,count,wrap,centered])
  const stopInteraction=()=>{if(interacting.current){interacting.current=false;scheduleFinish()}}
  useEffect(()=>{window.addEventListener('pointerup',stopInteraction);window.addEventListener('pointercancel',stopInteraction);return()=>{window.removeEventListener('pointerup',stopInteraction);window.removeEventListener('pointercancel',stopInteraction)}},[count,wrap,centered])
  return <div ref={region} className={'media-glide'+(centered?' media-glide--centered':'')+(wrap?' media-glide--loop':'')} role="region" aria-roledescription="carousel" aria-label={label}
    onPointerEnter={e=>{if(e.pointerType==='mouse')setHovered(true)}} onPointerLeave={e=>{if(e.pointerType==='mouse')setHovered(false);stopInteraction()}}
    onPointerDown={e=>{if(track.current?.contains(e.target)){setPaused(true);interacting.current=true;busy.current=false}}} onPointerUp={stopInteraction} onPointerCancel={stopInteraction}
    onFocusCapture={()=>setFocused(true)} onBlurCapture={e=>{if(!e.currentTarget.contains(e.relatedTarget))setFocused(false)}}>
    <div ref={track} className={'media-glide-track '+className} tabIndex={overflow?0:undefined} aria-label={label+' slides'} onKeyDown={e=>{if(e.target!==e.currentTarget)return;if(e.key==='ArrowLeft'||e.key==='ArrowRight'){e.preventDefault();move(e.key==='ArrowRight'?1:-1)}}}>
      {wrap?Array.from({length:copies},(_,copy)=>slides.map((slide,index)=><div key={copy+':'+(slide.key??index)} className="media-glide-loop-slide" inert={copy!==1?true:undefined} aria-hidden={copy!==1?true:undefined}>{slide}</div>)):children}
    </div>
    {count>1 && overflow && <div className="media-glide-controls"><span className="media-glide-status">{position+1} / {count}</span><div>
      <button type="button" onClick={()=>move(-1)} aria-label={'Previous '+label}>‹</button>
      {auto && !reduced && <button className="media-glide-motion" type="button" onClick={()=>setPaused(v=>!v)} aria-label={paused?'Resume automatic movement':'Pause automatic movement'}>{paused?'Resume slides':'Pause slides'}</button>}
      <button type="button" onClick={()=>move(1)} aria-label={'Next '+label}>›</button>
    </div></div>}
    {count>1&&overflow&&<div className="media-glide-indicator" aria-hidden="true"><span style={{width:Math.max(12,100/count)+'%',left:Math.min(100-Math.max(12,100/count),position*100/count)+'%'}}/></div>}
  </div>
}
