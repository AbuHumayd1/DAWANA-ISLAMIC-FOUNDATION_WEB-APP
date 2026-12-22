// Preview-only, same-device projector protocol. The two windows reconstruct the
// same passage from the bundled verified source. Only coordinates and numbers
// cross this channel, never recognition text, microphone data or competition IDs.
export const PROTOCOL='dic-voice-preview-v1'
export const MAX_AYAHS=20
export const MAX_WORDS=400
export const MAX_SAMPLES=200
const MAX_PENDING=64
const MAX_LATENCY=30000

export function indexVerifiedVerses(verses){
  const index=new Map()
  for(const verse of verses){
    const [surah,ayah]=String(verse[1]).split(':').map(Number)
    if(!Number.isInteger(surah)||surah<1||surah>114||!Number.isInteger(ayah)||ayah<1)continue
    if(!index.has(surah))index.set(surah,[])
    index.get(surah).push(verse)
  }
  return index
}

export function selectVerifiedPassage(index,selection){
  const {surah,start,end}=selection??{}
  if(!Number.isInteger(surah)||!Number.isInteger(start)||!Number.isInteger(end)||
     start<1||end<start||end-start+1>MAX_AYAHS)return null
  const source=index.get(surah)
  if(!source||end>source.length)return null
  const selected=source.slice(start-1,end)
  if(selected.length!==end-start+1||selected.some((v,i)=>v[1]!==surah+':'+(start+i)))return null
  const rows=new Map(), ayah_starts=[]
  let offset=0
  for(const verse of selected){
    ayah_starts.push([offset,verse[1]])
    for(const [line,words] of verse[3]){
      if(!Array.isArray(words)||words.some(word=>typeof word!=='string'))return null
      rows.set(line,[...(rows.get(line)??[]),...words])
      offset+=words.length
      if(offset>MAX_WORDS)return null
    }
  }
  if(!offset)return null
  return {start:selected[0][1],end:selected.at(-1)[1],lines:[...rows.values()],ayah_starts}
}

export function rehearsalChannelName(token){
  return typeof token==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(token)
    ? PROTOCOL+'-'+token : null
}

export function previewProjectorToken(hash){
  const params=new URLSearchParams(String(hash??'').replace(/^#/,''))
  if(!params.has('projector'))return null
  const token=params.get('projector')
  return rehearsalChannelName(token)?token:'invalid'
}

export function absolutePerformanceTime(platform=globalThis){
  const perf=platform?.performance
  if(!perf||!Number.isFinite(perf.timeOrigin)||typeof perf.now!=='function')return null
  const time=perf.timeOrigin+perf.now()
  return Number.isFinite(time)?time:null
}

export function snapshotPacket({sequence,selection,tracking,wordCount,sentAt}){
  const {surah,start,end}=selection??{}
  if(!Number.isSafeInteger(sequence)||sequence<1||!Number.isInteger(surah)||
     !Number.isInteger(start)||!Number.isInteger(end)||start<1||end<start||end-start+1>MAX_AYAHS||
     !Number.isInteger(wordCount)||!Number.isInteger(tracking?.position)||tracking.position<0||tracking.position>=wordCount)return null
  return {protocol:PROTOCOL,type:'snapshot',sequence,selection:{surah,start,end},
    position:tracking.position,paused:tracking.paused===true,mode:tracking.mode==='automatic'?'automatic':'manual',
    sentAt:Number.isFinite(sentAt)?sentAt:null}
}

export function parseSnapshot(packet,index,lastSequence=0){
  if(packet?.protocol!==PROTOCOL||packet.type!=='snapshot'||!Number.isSafeInteger(packet.sequence)||packet.sequence<=lastSequence||
     !['manual','automatic'].includes(packet.mode)||typeof packet.paused!=='boolean')return null
  const allowed=['protocol','type','sequence','selection','position','paused','mode','sentAt']
  if(Object.keys(packet).some(key=>!allowed.includes(key)))return null
  if(Object.keys(packet.selection??{}).some(key=>!['surah','start','end'].includes(key)))return null
  const passage=selectVerifiedPassage(index,packet.selection)
  if(!passage)return null
  const wordCount=passage.lines.reduce((sum,row)=>sum+row.length,0)
  if(!Number.isInteger(packet.position)||packet.position<0||packet.position>=wordCount)return null
  return {sequence:packet.sequence,selection:{...packet.selection},passage,
    tracking:{position:packet.position,paused:packet.paused,mode:packet.mode},
    sentAt:Number.isFinite(packet.sentAt)?packet.sentAt:null}
}

export function ackPacket(sequence,receivedAt,paintAt){
  if(!Number.isSafeInteger(sequence)||sequence<1||![receivedAt,paintAt].every(Number.isFinite)||paintAt<receivedAt)return null
  return {protocol:PROTOCOL,type:'ack',sequence,receivedAt,paintAt}
}

const bounded=(v,max=MAX_LATENCY)=>Number.isFinite(v)&&v>=0&&v<=max
export function p95(values){
  const sorted=values.filter(v=>bounded(v)).sort((a,b)=>a-b)
  return sorted.length?sorted[Math.ceil(.95*sorted.length)-1]:null
}

export function createProjectorMetrics(){
  const pending=new Map(),samples=[]
  let missed=0
  function prune(now){
    if(Number.isFinite(now))for(const [sequence,value] of pending){
      if(now-value.sentAt>MAX_LATENCY){pending.delete(sequence);missed++}
    }
  }
  function sent(packet,diagnostic=null){
    if(!Number.isFinite(packet?.sentAt)||!Number.isSafeInteger(packet?.sequence))return
    prune(packet.sentAt)
    while(pending.size>=MAX_PENDING){pending.delete(pending.keys().next().value);missed++}
    const audioEventAt=diagnostic?.position===packet.position&&packet.mode==='automatic'&&
      bounded(packet.sentAt-diagnostic?.audioEventAt)?diagnostic.audioEventAt:null
    pending.set(packet.sequence,{sentAt:packet.sentAt,audioEventAt})
  }
  function ack(packet,now){
    if(packet?.protocol!==PROTOCOL||packet.type!=='ack'||Object.keys(packet).some(k=>!['protocol','type','sequence','receivedAt','paintAt'].includes(k)))return false
    const original=pending.get(packet.sequence)
    if(!original)return false
    pending.delete(packet.sequence)
    const {sentAt,audioEventAt}=original
    const transport=packet.receivedAt-sentAt,paint=packet.paintAt-packet.receivedAt,delivery=packet.paintAt-sentAt,roundTrip=now-sentAt
    // Browser clocks share a time origin scale on the same laptop, but are
    // quantized. Reject inconsistent, hidden/suspended or extreme samples.
    if(![transport,paint,delivery,roundTrip].every(v=>bounded(v))||packet.paintAt>now){missed++;return false}
    const sample={transport,paint,delivery,roundTrip}
    if(audioEventAt!=null&&bounded(packet.paintAt-audioEventAt))sample.audioToPaint=packet.paintAt-audioEventAt
    samples.push(sample)
    if(samples.length>MAX_SAMPLES)samples.shift()
    return true
  }
  function summary(now){
    prune(now)
    const keys=['transport','paint','delivery','roundTrip','audioToPaint']
    const last=samples.at(-1)??null
    return {count:samples.length,pending:pending.size,missed,
      latest:last?{...last}:null,p95:Object.fromEntries(keys.map(k=>[k,p95(samples.map(s=>s[k]))])),
      audioCount:samples.filter(s=>Number.isFinite(s.audioToPaint)).length}
  }
  return {sent,ack,summary,clear(){pending.clear();samples.length=0;missed=0}}
}
