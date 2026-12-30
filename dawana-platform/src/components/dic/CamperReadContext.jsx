import {createContext,useContext,useEffect,useState,useSyncExternalStore} from 'react'
import {participantRequest} from '../../services/participantApi'
import {createCamperReadStore,emptyCamperRead} from '../../services/camperReadStore'
import {participantSessionClosed,subscribeParticipantSessionClosed} from '../../services/participantSession'
const Context=createContext(null)

export function CamperReadProvider({children}) {
  const [store]=useState(()=>createCamperReadStore(participantRequest))
  useEffect(()=>{
    const clear=()=>store.clear("Participant access has closed or expired. Sign in again.")
    const dispose=subscribeParticipantSessionClosed(clear)
    window.addEventListener('participant-session-expired',clear)
    const denied=()=>store.clear('Access could not be verified. Please retry.')
    window.addEventListener('participant-private-denied',denied)
    if(participantSessionClosed())clear()
    return()=>{dispose();window.removeEventListener('participant-session-expired',clear);window.removeEventListener('participant-private-denied',denied);clear()}
  },[store])
  return <Context.Provider value={store}>{children}</Context.Provider>
}
const participantSessionClosedSafe=()=>typeof window!=='undefined'&&participantSessionClosed()
export function useCamperStore(){return useContext(Context)}
export function useCamperRead(path,{poll=0}={}) {
  const shared=useContext(Context)
  const [local]=useState(()=>createCamperReadStore(participantRequest))
  const store=shared||local
  const value=useSyncExternalStore(store.subscribe,()=>path?store.snapshot(path):emptyCamperRead,()=>emptyCamperRead)
  useEffect(()=>{
    if(!path||participantSessionClosed())return
    store.read(path)
    const resume=()=>{if(!document.hidden&&!participantSessionClosed())store.read(path)}
    document.addEventListener('visibilitychange',resume)
    const timer=poll?setInterval(()=>{if(!document.hidden&&!participantSessionClosed())store.read(path,true)},poll):null
    return()=>{clearInterval(timer);document.removeEventListener('visibilitychange',resume);if(!shared)local.clear()}
  },[store,path,poll,local,shared])
  return {...value,data:participantSessionClosedSafe()?null:value.data,error:participantSessionClosedSafe()? "Participant access has closed or expired. Sign in again.":value.error,retry:()=>!participantSessionClosed()&&store.read(path,true)}
}
export function useCamperPrefetch(paths,enabled=true) {
  const store=useContext(Context),key=paths.filter(Boolean).join('|')
  useEffect(()=>{if(store&&enabled&&!participantSessionClosed())for(const path of key.split('|').filter(Boolean))store.read(path)},[store,key,enabled])
}
export function CamperPlaceholder({label='Preparing content',rows=3}) {
  return <div className="cp-content-placeholder" role="status" aria-label={label} aria-busy="true">{Array.from({length:rows},(_,i)=><div key={i}/>)}</div>
}
