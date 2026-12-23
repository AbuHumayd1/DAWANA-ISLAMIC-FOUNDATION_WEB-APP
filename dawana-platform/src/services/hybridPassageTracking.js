import {createAcousticWordGraph} from './acousticWordGraph.js'
import {evaluateStreamingPosition} from './quranStreamingAlignment.js'

// Private rehearsal only. The low-latency fcf3b33 tracker keeps authority
// over normal forward following. A separate passage-wide acoustic graph
// can establish a new run, using the same CTC frames and no microphone reset.
// On relocation the new logical tracker is anchored at the recovered ayah
// and receives contiguous posterior evidence (not just greedy phones).
export function createHybridPassageTracking({map,words,inventory,initialPosition,createForwardTracker,emit,observe=()=>{},ctc=true}){
  const graph=createAcousticWordGraph(words,inventory,{ctc,partialRelocalisation:true})
  let position=initialPosition,lastTime=-1,epoch=0,forwardEvidence=null,fresh=null,ring=[]
  let lastAcousticStart=-1
  const send=(next,timeMs,confidence,per,word,source,acousticStart=timeMs)=>{
    if(next===position||next<0||next>=words.length||timeMs<=lastTime)return
    const from=position
    position=next;lastTime=timeMs;lastAcousticStart=acousticStart
    forwardEvidence={position,timeMs}
    emit({type:'rehearsal-position',timeMs,position,word,confidence,per,epoch,source,from})
  }
  function sequential(event){
    if(event.type!=='position'||event.timeMs<=lastTime)return
    const result=evaluateStreamingPosition(map,event,position,{rehearsal:true,previousEvidence:forwardEvidence})
    const next=result.position,observation=event.observed?.[0]
    if(next===null||next<position||next-position>16){observe(event,result.reason==='accepted'?'uncertain-relocation':result.reason);return}
    if(next===position){
      if(!forwardEvidence)forwardEvidence={position,timeMs:event.timeMs}
      observe(event,'unchanged');return
    }
    // SDK word onset can be earlier than a later graph boundary. Preserve
    // that low latency, but do not allow a prior completed word boundary to
    // undo the new word just because its callback arrives later.
    send(next,event.timeMs,observation.confidence,observation.per,observation.word,'sequential')
  }
  function restart(c,frameMs){
    const start=c.startFrame,wordStart=c.wordStart*frameMs
    if(c.timeMs<=lastTime||wordStart<lastAcousticStart)return
    if(c.position===position)return
    const delta=c.position-position
    // Prefix evidence is solely for earlier localisation of a repeat.
    // Ordinary forward following retains the existing fast SDK tracker.
    if(c.partial&&delta>=0)return
    if(delta>=0&&delta<=2){
      if(lastTime<0||c.timeMs-lastTime>600||epoch>0)send(c.position,c.timeMs,c.confidence,Math.min(1,c.rate),c.word,'localised',wordStart)
      return
    }
    // A completed old word whose *onset* predates the current movement is
    // not evidence of a new backward run. Require an actual new token span.
    if(delta<0&&wordStart<=lastTime-80){return}
    // A distant jump needs genuine enough evidence; an isolated short word
    // cannot establish a new verse by context guessed from the old location.
    if(c.depth===1&&(c.support<6||c.rate>.10))return
    graph.commit(c)
    fresh?.dispose()
    const first=words[Math.max(0,c.position-c.depth+1)].word
    fresh=createForwardTracker(first)
    replayed=ring.at(-1)
    epoch++
    // Retain and replay **contiguous** posterior rows beginning at the actual
    // acoustic word/phrase, not a stripped list of greedy tokens. The SDK's
    // evidence grid otherwise waits for a subsequent phoneme, causing lag.
    for(const cell of ring){
      const p=cell.posteriors
      if(!p||p.startFrame+p.nFrames<=start)continue
      const cut=Math.max(0,start-p.startFrame)
      const posteriors={...p,startFrame:p.startFrame+cut,nFrames:p.nFrames-cut,ids:p.ids.slice(cut*p.k),probs:p.probs.slice(cut*p.k)}
      fresh.push({...cell,phonemes:cell.phonemes.filter(q=>q.start>=start),posteriors})
    }
    forwardEvidence=null
    send(c.position,c.timeMs,c.confidence,Math.min(1,c.rate),c.word,'relocated',wordStart)
  }
  function process(evidence,originalEvents){
    const primary=originalEvents.filter(e=>e.type==='position').sort((a,b)=>a.timeMs-b.timeMs)
    let pointer=0
    for(const cell of evidence){
      const p=cell.posteriors
      const frame=(p?p.startFrame+p.nFrames:cell.phonemes.at(-1)?.end+1)||0,until=frame*cell.frameMs
      ring.push(cell)
      ring=ring.filter(e=>((e.posteriors?.startFrame+e.posteriors?.nFrames)||e.phonemes.at(-1)?.end||0)*e.frameMs>=until-12000).slice(-320)
      // Evaluate graph before cumulative forward outputs at the same audio
      // time. Once a fresh run is authoritative, discard the old tracker.
      for(const c of graph.push(cell))restart(c,cell.frameMs)
      if(fresh){
        // The relocation replay already includes this cell. Duplicate
        // evidence is not allowed into the newly anchored tracker.
        if(replayed!==cell)for(const event of fresh.push(cell))sequential(event)
      }else while(pointer<primary.length&&primary[pointer].timeMs<=until)sequential(primary[pointer++])
    }
    if(!fresh)while(pointer<primary.length)sequential(primary[pointer++])
  }
  let replayed=null
  const close=()=>{fresh?.dispose();fresh=null;ring=[];replayed=null}
  return {process,close}
}
