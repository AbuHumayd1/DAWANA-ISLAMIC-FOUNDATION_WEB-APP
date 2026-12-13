import { useEffect, useState } from 'react'
import './CamperInstall.css'

export default function CamperInstall({compact=false}) {
  const [prompt,setPrompt]=useState(null),[standalone,setStandalone]=useState(false),[open,setOpen]=useState(false)
  useEffect(()=>{
    const media=window.matchMedia('(display-mode: standalone)')
    const check=()=>setStandalone(media.matches || window.navigator.standalone===true)
    const available=event=>{event.preventDefault();setPrompt(event)}
    const installed=()=>{setPrompt(null);setOpen(false);setStandalone(true)}
    check();media.addEventListener?.('change',check)
    window.addEventListener('beforeinstallprompt',available);window.addEventListener('appinstalled',installed)
    return()=>{media.removeEventListener?.('change',check);window.removeEventListener('beforeinstallprompt',available);window.removeEventListener('appinstalled',installed)}
  },[])
  if(standalone)return null
  async function install(){
    if(!prompt){setOpen(value=>!value);return}
    try{await prompt.prompt();await prompt.userChoice}catch{setOpen(true)}finally{setPrompt(null)}
  }
  return <section className={`cp-install-card${compact?' cp-install-compact':''}`} >{!compact&&<div><strong>Take camp with you</strong><p>Open your Camper Portal directly from your home screen.</p></div>}<button type="button" onClick={install} aria-expanded={open}>{compact?'↓ Install Camper World':'Install app'}</button>{open&&<div className="cp-install-help"><p><strong>iPhone:</strong> Open this page in Safari, tap Share, then Add to Home Screen.</p><p><strong>Android:</strong> Open in Chrome, tap the menu, then Install app or Add to Home screen.</p><p>Internet access is required for your private camper information.</p></div>}</section>
}