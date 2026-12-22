import {speechWords} from './localRecitationTracking.js'

// Map a recogniser's 1-based ayah/word coordinates onto our existing, verified
// display. Never show the model's text or infer an index from a guessed boundary.
const variants=word=>[speechWords(word),speechWords(String(word).replace(/\u0670/gu,'ا'))]
  .filter(tokens=>tokens.length===1).map(tokens=>tokens[0])
export function verifiedPassageMap(passage, referenceAyahs){
  if(!Array.isArray(passage?.lines)||!Array.isArray(passage?.ayah_starts)||!Array.isArray(referenceAyahs))return null
  const words=passage.lines.flat(), offsets=passage.ayah_starts
  if(!words.length||!offsets.length||offsets[0][0]!==0)return null
  const references=new Map(referenceAyahs.map(a=>[`${a.s}:${a.a}`,a.w]))
  const mapping=new Map()
  for(let i=0;i<offsets.length;i++){
    const [start,id]=offsets[i],end=offsets[i+1]?.[0]??words.length
    if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<0||end<=start||end>words.length||!/^\d+:\d+$/.test(id)||mapping.has(id))return null
    const source=references.get(id)
    if(!Array.isArray(source)||source.length!==end-start)return null
    for(let j=0;j<source.length;j++){
      const actual=variants(words[start+j]), expected=variants(source[j])
      if(!actual.some(v=>expected.includes(v)))return null
    }
    mapping.set(id,{start,count:end-start})
  }
  const first=offsets[0][1].split(':').map(Number), last=offsets.at(-1)[1].split(':').map(Number)
  const declared=first[0]===last[0]?{surah:first[0],fromAyah:first[1],toAyah:last[1]}:null
  return {mapping,declared}
}
export function lockedCanonicalPosition(passageMap,event,current){
  if(event?.type!=='position'||event.state!=='locked'||event.hold||event.spanHold||!Number.isSafeInteger(current)||current<0)return null
  const observed=event.observed?.[0], ref=observed?.word
  if(!ref||!Number.isSafeInteger(ref.surah)||!Number.isSafeInteger(ref.ayah)||!Number.isSafeInteger(ref.word)||
     !Number.isFinite(observed.confidence)||observed.confidence<0.65||!Number.isFinite(observed.per)||observed.per>0.25)return null
  const ayah=passageMap?.mapping.get(`${ref.surah}:${ref.ayah}`)
  if(!ayah||ref.word<1||ref.word>ayah.count)return null
  const pos=ayah.start+ref.word-1
  return pos-current>=-8&&pos-current<=16?pos:null
}

// Diagnostic timestamps never relax the canonical matcher. Late/invalid
// audio evidence is discarded before it can move a rehearsal or official view.
export function recognitionTiming(firstAudioAt,eventMs,callbackAt){
  if(![firstAudioAt,eventMs,callbackAt].every(Number.isFinite)||eventMs<0)return null
  const audioEventAt=firstAudioAt+eventMs,delay=callbackAt-audioEventAt
  if(delay>3000||delay < -250)return null
  return {recognitionMs:Math.max(0,delay),audioEventAt,callbackAt}
}

// Keep official requests bounded; a local rehearsal has no server traffic.
export function streamingMovementInterval(rehearsal){
  return rehearsal===true?100:500
}
