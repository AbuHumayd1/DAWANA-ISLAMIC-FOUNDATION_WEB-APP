// Coalesce candidates while a previous position write is still being committed
// to React's view. Never send a second request with the previous view revision.
export function createMovementDispatcher({getState,send,isActive,onEvent=()=>{},interval=100,allowRelocalization=false,clock=Date.now,setTimer=setTimeout,clearTimer=clearTimeout}){
  let pending=null,timer=null,inFlight=false,minRevision=0,lastSend=-Infinity,closed=false
  const notify=(kind,candidate)=>{try{onEvent(kind,candidate)}catch{}}
  const schedule=(delay=50)=>{
    if(closed||timer!==null)return
    timer=setTimer(()=>{timer=null;void flush()},Math.max(10,delay))
  }
  function stop(){closed=true;pending=null;if(timer!==null)clearTimer(timer);timer=null}
  async function flush(){
    if(closed||!isActive()){stop();return}
    if(!pending||inFlight)return
    const item=pending,now=clock()
    if(now-item.receivedAt>3000){pending=null;notify('stale-audio',item);return}
    const state=getState()
    if(!state||state.revision<minRevision){notify('writer-not-ready',item);schedule();return}
    if(item.position===state.position){pending=null;notify('unchanged',item);return}
    if((item.position-state.position>16||item.position-state.position<-8)&&!(allowRelocalization&&item.diagnostic?.relocalizedFrom===state.position)){pending=null;notify('position-jump',item);return}
    const delay=interval-(now-lastSend)
    if(delay>0){notify('deferred',item);schedule(delay);return}
    pending=null;inFlight=true;lastSend=now
    // Report the timing before the actual move, so the local projector can
    // associate the recognized candidate with the subsequent committed frame.
    notify('sending',item)
    try{
      const ok=await send(item.position,state,item.diagnostic)
      if(closed||!isActive())return
      if(ok!==true){notify('write-rejected',item);stop();return}
      minRevision=state.revision+1
      notify('accepted',item)
    }catch{if(!closed&&isActive()){notify('write-rejected',item);stop()}}
    finally{inFlight=false;if(pending&&!closed)void flush()}
  }
  function offer(position,diagnostic=null){
    if(closed||!isActive()||!Number.isSafeInteger(position)||position<0)return
    pending={position,diagnostic,receivedAt:clock()}
    void flush()
  }
  return {offer,stop}
}

