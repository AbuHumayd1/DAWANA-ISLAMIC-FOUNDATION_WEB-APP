// Speech and transcripts stay inside this module and the local browser. The
// caller receives only a verified passage's existing word index.
export const ARABIC_PACK = 'ar-SA'
const options = () => ({langs:[ARABIC_PACK],processLocally:true,quality:'dictation'})

function localRecognition(platform) {
  const Constructor=platform?.SpeechRecognition || platform?.webkitSpeechRecognition
  if(!Constructor || typeof Constructor.available!=='function' ||
     typeof Constructor.install!=='function' || !('processLocally' in Constructor.prototype)) return null
  return Constructor
}

export async function localSpeechAvailability(platform=globalThis) {
  const Constructor=localRecognition(platform)
  if(!Constructor)return 'unsupported'
  try {
    const status=await Constructor.available(options())
    return ['available','downloadable','downloading','unavailable'].includes(status)?status:'unavailable'
  } catch { return 'unavailable' }
}

export async function installArabicPack(platform=globalThis) {
  const Constructor=localRecognition(platform)
  if(!Constructor)return false
  try { return (await Constructor.install(options()))===true } catch { return false }
}

function normalWord(value, longAlif=false){
  return String(value).normalize('NFKC')
    .split(/[\u06dd\u06de\u06e9\u0660-\u0669\u06f0-\u06f9]/u)[0]
    .replace(/\u0670/gu,longAlif?'ا':'')
    .replace(/\p{M}|\u0640|[\u06d6-\u06ed]/gu,'')
    .replace(/[ٱأإآ]/gu,'ا').replace(/ءا/gu,'ا').replace(/ى/gu,'ي')
    .replace(/[^\p{Script=Arabic}]/gu,'')
}

export function speechWords(value){
  return String(value).slice(0,2048).split(/[\s\p{P}]+/u).map(word=>normalWord(word)).filter(Boolean)
}

// Match an exact, unique contiguous suffix in the verified passage, not an
// arbitrary transcript or fuzzy guess. Imlā’ī/ Uthmani alif differences are
// accepted only as normalized matching keys, never displayed as Qur'anic text.
export function alignRecitedWords(lines, heard, position){
  if(!Number.isInteger(position)||position<0||!Array.isArray(lines))return null
  const source=lines.flat().map(word=>[normalWord(word),normalWord(word,true)])
  if(position>=source.length||heard.length<3)return null
  const words=heard.slice(-8)
  for(let length=words.length;length>=3;length--){
    const suffix=words.slice(-length)
    const matching=[]
    for(let start=0;start+length<=source.length;start++){
      if(suffix.every((word,index)=>word&&source[start+index].includes(word)))matching.push(start+length-1)
    }
    if(matching.length>1)return null
    if(matching.length===1){
      const next=matching[0], distance=next-position
      if(distance>16||distance<-8||(distance<0&&length<4))return null
      return next
    }
  }
  return null
}

export function createSpeechMatcher(onWords) {
  let recent=[]
  return {
    accept(result) {
      if(!result?.isFinal)return
      const best=result[0]
      // The platform confidence is not recitation accuracy; reject absent,
      // unreliable or low-confidence values rather than inventing a position.
      if(!best||!Number.isFinite(best.confidence)||best.confidence<.75){
        recent=[];onWords(null);return
      }
      const words=speechWords(best.transcript)
      if(!words.length){recent=[];onWords(null);return}
      recent=[...recent,...words].slice(-8)
      onWords(recent.slice())
    },
    clear(){recent=[]}
  }
}

// No network speech fallback, synthesis, getUserMedia recording or audio upload.
export async function openLocalArabicRecognition({onWords,onStop,isActive=()=>true},platform=globalThis){
  if(await localSpeechAvailability(platform)!=='available')throw new Error('On-device Arabic speech recognition is unavailable.')
  if(!isActive())throw new Error('Tracking was cancelled.')
  const Constructor=localRecognition(platform)
  const recognition=new Constructor()
  recognition.processLocally=true
  if(recognition.processLocally!==true)throw new Error('Local-only speech recognition could not be enforced.')
  recognition.lang=ARABIC_PACK
  if('quality' in recognition)recognition.quality='dictation'
  recognition.continuous=true
  recognition.interimResults=false
  recognition.maxAlternatives=1
  const matcher=createSpeechMatcher(onWords)
  let closed=false
  function stop(reason,notify=true){
    if(closed)return
    closed=true;matcher.clear()
    recognition.onresult=null;recognition.onerror=null;recognition.onend=null
    try{recognition.abort()}catch{/* already stopped */}
    if(notify)onStop(reason)
  }
  recognition.onresult=event=>{
    if(closed)return
    for(let index=event.resultIndex;index<event.results.length;index++)matcher.accept(event.results[index])
  }
  recognition.onerror=()=>stop('Recognition stopped. Use manual tracking or explicitly restart.')
  recognition.onend=()=>stop('Microphone stopped. Use manual tracking or explicitly restart.')
  try{recognition.start()}catch(error){stop(null,false);throw error}
  return {stop:()=>stop(null,false)}
}
