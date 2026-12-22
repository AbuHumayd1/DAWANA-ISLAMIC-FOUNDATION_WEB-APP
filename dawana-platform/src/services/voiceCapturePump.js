// Serial, bounded mic-to-inference pump. No VAD, no audio copies retained after
// processing, no overlapping inference or audio persistence. Instrument each
// capture and inference boundary to distinguish quiet audio from a stalled loop.
export const MAX_CAPTURE_QUEUE=40
export function createVoiceCapturePump({pushAudio,onState=()=>{},onFatal=()=>{},clock=Date.now,maxQueue=MAX_CAPTURE_QUEUE}){
  const queue=[]
  let running=false,closed=false,expected=1,received=0,processed=0,dropped=0,capturedMs=0,lastReceivedAt=null,lastProcessedAt=null,startedAt=null,inputDb=null,reason=null
  const snapshot=()=>({received,processed,capturedMs,queued:queue.length+(running?1:0),dropped,inputDb,lastReceivedAt,lastProcessedAt,startedAt,
    engineStatus:closed?(reason==='off'?'stopped':'error'):running?'processing':'listening',reason})
  const publish=()=>{try{onState(snapshot())}catch{/* Diagnostics cannot interrupt capture. */}}
  function stop(why='off'){
    if(closed)return
    closed=true;reason=why;dropped+=queue.length;queue.length=0
    publish()
    if(why!=='off'){try{onFatal(why)}catch{/* Stop must remain final. */}}
  }
  async function drain(){
    if(running||closed)return
    running=true;publish()
    try{
      while(queue.length&&!closed){
        const chunk=queue.shift()
        await pushAudio(chunk.samples,chunk.sampleRate)
        // A late completion after cancellation has no authority.
        if(closed)return
        processed++;lastProcessedAt=clock();publish()
      }
    }catch{stop('inference-error')}
    finally{running=false;publish()}
  }
  function receive({sequence,samples,sampleRate}){
    if(closed)return false
    if(sequence!==expected||!(samples instanceof Float32Array)||samples.length<1||
       !Number.isFinite(sampleRate)||sampleRate<8000||sampleRate>192000){
      dropped++;stop('audio-overrun');return false
    }
    expected++;received++;capturedMs+=samples.length/sampleRate*1000;lastReceivedAt=clock()
    if(startedAt===null)startedAt=lastReceivedAt
    let sum=0
    for(const value of samples)sum+=value*value
    inputDb=Math.max(-120,Math.min(0,10*Math.log10(sum/samples.length+1e-12)))
    if(queue.length>=maxQueue){dropped++;stop('audio-overrun');return false}
    queue.push({samples,sampleRate});publish();void drain()
    return true
  }
  return {receive,stop,snapshot}
}
