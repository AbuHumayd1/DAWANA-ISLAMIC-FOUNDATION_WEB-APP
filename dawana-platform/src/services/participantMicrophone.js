// Device preference stays in this browser only; never sent to the server,
// projector, or diagnostic file. An explicit user gesture always opens input.
const KEY='dic-participant-mic-v1'
export function preferredMicrophone(storage){
  try{return (storage??globalThis.localStorage)?.getItem(KEY)||''}catch{return ''}
}
export function rememberMicrophone(id,storage){
  try{const target=storage??globalThis.localStorage;if(id)target?.setItem(KEY,id);else target?.removeItem(KEY)}catch{}
}
export async function listMicrophones(media=globalThis.navigator?.mediaDevices){
  try{return (await media.enumerateDevices()).filter(d=>d.kind==='audioinput').map((d,i)=>({id:d.deviceId,label:d.label||'Microphone '+(i+1)}))}catch{return[]}
}
export function prepareParticipantMicrophone(deviceId='',{media=globalThis.navigator?.mediaDevices,Context=globalThis.AudioContext,cleanup=false}={}){
  if(!media?.getUserMedia||!Context)throw new Error('Microphone unavailable')
  // Start permission and audio context in the button click, before async
  // model download; keep tracks disabled until the operator starts listening.
  // Chrome/Edge can downsample in the native audio graph. Avoid running
  // the expensive JS sinc resampler inside the recognition worker at
  // 44.1/48 kHz. WebKit uses the native hardware rate for compatibility.
  const chromium=/Chrome|Chromium|Edg\//u.test(globalThis.navigator?.userAgent??'')&&!/iPhone|iPad|iPod/u.test(globalThis.navigator?.userAgent??'')
  let context
  try{context=chromium?new Context({sampleRate:16000}):new Context()}catch{context=new Context()}
  void context.resume().catch(()=>{})
  let closed=false,actual=null,usedDefault=false
  const constraints={channelCount:1,echoCancellation:cleanup===true,noiseSuppression:cleanup===true,autoGainControl:cleanup===true}
  const stream=(async()=>{
    try{
      try{actual=await media.getUserMedia({audio:{...constraints,...(deviceId?{deviceId:{exact:deviceId}}:{})}})}
      catch(error){
        if(!deviceId||!['NotFoundError','OverconstrainedError'].includes(error?.name))throw error
        usedDefault=true;actual=await media.getUserMedia({audio:constraints})
      }
      for(const track of actual.getAudioTracks()){if(closed)track.stop();else track.enabled=false}
      if(closed)throw new Error('Microphone cancelled')
      return actual
    }catch(error){void context.close().catch(()=>{});throw error}
  })()
  // Permission can be denied while the model is loading, before open awaits.
  void stream.catch(()=>{})
  return {context,stream, get usedDefault(){return usedDefault},
    enable(){for(const track of actual?.getAudioTracks()??[])track.enabled=true},
    release(){if(closed)return;closed=true;for(const track of actual?.getTracks()??[])track.stop();void context.close().catch(()=>{})}}
}

// A connected WebRTC stream is consumed by the same local AudioWorklet
// graph. This helper never invokes getUserMedia and never enables or stops
// a participant-owned track; signaling owns the stream lifetime.
export function prepareExternalRecitationStream(stream,{Context=globalThis.AudioContext}={}){
  if(!Context||!stream?.getAudioTracks?.().some(track=>track.readyState==='live'))throw new Error('Participant microphone unavailable')
  const chromium=/Chrome|Chromium|Edg\//u.test(globalThis.navigator?.userAgent??'')&&!/iPhone|iPad|iPod/u.test(globalThis.navigator?.userAgent??'')
  let context
  try{context=chromium?new Context({sampleRate:16000}):new Context()}catch{context=new Context()}
  void context.resume().catch(()=>{})
  let closed=false
  return {context,stream:Promise.resolve(stream),external:true,enable(){},release(){if(closed)return;closed=true;void context.close().catch(()=>{})}}
}
