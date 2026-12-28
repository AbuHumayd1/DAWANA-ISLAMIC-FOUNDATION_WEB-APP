// This controller has no event identifier, API client, score state or storage.
// Its inputs and output exist only while the host's private rehearsal is open.
export const REHEARSAL_ENTRY='local-microphone-rehearsal'
export const initialRehearsalTracking=()=>({position:0,paused:false,revision:0})
const leaseMs=120000

export function publicRehearsalTracking(state) {
  const result={position:state.position,paused:state.paused,revision:state.revision}
  if(state.mode==='automatic')Object.assign(result,{mode:'automatic',epoch:state.epoch})
  return result
}
export function expireRehearsalTracking(state,now=Date.now()){
  if(state.mode!=='automatic'||state.leaseUntil>now)return state
  return {...initialRehearsalTracking(),position:state.position,revision:state.revision+1}
}
export function applyRehearsalTracking(raw,detail,wordCount,now=Date.now()){
  const state=expireRehearsalTracking(raw,now)
  if(detail?.entry!==REHEARSAL_ENTRY||detail.slot!==0||detail.tracking_revision!==state.revision||
     !Number.isInteger(wordCount)||wordCount<1)return {ok:false,state}
  const mode=detail.mode
  const reset=()=>({...initialRehearsalTracking(),position:state.position,paused:state.paused,revision:state.revision+1})
  const validPosition=Number.isInteger(detail.position)&&detail.position>=0&&detail.position<wordCount
  if(mode==='start_auto'){
    if(state.paused||typeof detail.session!=='string'||!detail.session)return {ok:false,state}
    return {ok:true,state:{...reset(),mode:'automatic',epoch:state.revision+1,session:detail.session,leaseUntil:now+leaseMs}}
  }
  if(mode==='auto_move'||mode==='auto_relocalize'||mode==='stop_auto'){
    if(state.mode!=='automatic'||state.session!==detail.session||state.paused)return {ok:false,state}
    if(mode==='stop_auto')return {ok:true,state:reset()}
    if(!validPosition|| (mode==='auto_relocalize'?detail.relocalized_from!==state.position:detail.position-state.position>16||detail.position-state.position<-8))return {ok:false,state}
    if(detail.position===state.position)return {ok:true,state}
    return {ok:true,state:{...state,position:detail.position,revision:state.revision+1,leaseUntil:now+leaseMs}}
  }
  if(mode==='move'){
    if(state.paused||!validPosition)return {ok:false,state}
    return {ok:true,state:{...reset(),position:detail.position}}
  }
  if(mode==='manual'||mode==='pause'||mode==='resume'){
    return {ok:true,state:{...reset(),paused:mode==='manual'?state.paused:mode==='pause'}}
  }
  return {ok:false,state}
}

