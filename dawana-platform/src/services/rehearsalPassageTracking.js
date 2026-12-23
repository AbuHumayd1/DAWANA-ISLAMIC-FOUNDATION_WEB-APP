import {createPassageWideLocaliser} from './passageWideLocalisation.js'
import {evaluateStreamingPosition} from './quranStreamingAlignment.js'

// Keep the working sequential tracker until a new, independently matched
// acoustic phrase establishes another position. Then seed a new logical
// tracker from that evidence only. Audio goes through ONE inference model;
// no microphone reset, repeated WASM inference, silence gate or old results.
export function createRehearsalPassageTracking({map,words,initialPosition,createForwardTracker,emit,observe=()=>{}}){
  const localiser=createPassageWideLocaliser(words)
  let position=initialPosition,previousEvidence=null,lastMs=-1,epoch=0,fresh=null,ring=[]
  const verseOpenings=words.map((w,i)=>w.word.word===1?i:-1).filter(i=>i>=0)
  const consonants=form=>form.replace(/[^ء-ي]/gu,'').replace(/^[وف]/u,'')
  const confusableOpening=next=>words[next].word.word===1&&verseOpenings.some(i=>i<next&&words[i].forms.some(a=>words[next].forms.some(b=>consonants(a).length>=2&&consonants(a)===consonants(b))))
  let boundaryConfirmed=-1
  const publish=(next,timeMs,confidence,per,word,source)=>{
    if(!Number.isFinite(timeMs)||timeMs<=lastMs||!Number.isSafeInteger(next)||next<0||next>=words.length)return
    lastMs=timeMs
    if(next===position)return
    position=next;previousEvidence={position,timeMs}
    emit({type:'rehearsal-position',timeMs,position,word,confidence,per,epoch,source})
  }
  function forward(event){
    if(event.type!=='position'||event.timeMs<=lastMs)return
    const result=evaluateStreamingPosition(map,event,position,{rehearsal:true,previousEvidence})
    // SDK cumulative history is never sufficient evidence to rewind or jump.
    if(result.position===null||result.position<position||result.position-position>2){observe(event,result.position===null?result.reason:'uncertain-relocation');return}
    // If a verse opens almost like one already heard, the cumulative SDK
    // may initially mistake a repeat for forward progress. Wait for an
    // independently localised phrase rather than briefly lighting the rival.
    if(result.position>position&&((confusableOpening(result.position)&&boundaryConfirmed!==result.position)||
       (result.position===position+2&&confusableOpening(position+1)))){observe(event,'uncertain-relocation');return}
    if(result.position===position){
      if(!previousEvidence)previousEvidence={position,timeMs:event.timeMs}
      observe(event,'unchanged');return
    }
    const candidate=event.observed[0]
    publish(result.position,event.timeMs,candidate.confidence,candidate.per,candidate.word,'sequential')
  }
  function relocation(candidate){
    if(candidate.timeMs<=lastMs)return
    boundaryConfirmed=candidate.position
    if(candidate.position===position)return
    const delta=candidate.position-position
    if(delta<0||delta>2){
      // Replace the old alignment epoch, using only recent evidence from
      // the confirmed phrase. Suppress every replay result.
      localiser.commit(candidate)
      fresh?.dispose()
      fresh=createForwardTracker()
      epoch++
      ring=ring.map(e=>({...e,phonemes:e.phonemes.filter(p=>p.start>=candidate.startFrame)})).filter(e=>e.phonemes.length)
      for(const cell of ring)fresh.push(cell)
      previousEvidence=null
      publish(candidate.position,candidate.timeMs,candidate.confidence,candidate.per,candidate.word,'relocated')
    }else if(epoch>0||confusableOpening(candidate.position)||!previousEvidence||candidate.timeMs-lastMs>600){
      // Boundary-confirmed evidence can fill a missed word while the new
      // tracker acquires, but can never extrapolate between matches.
      publish(candidate.position,candidate.timeMs,candidate.confidence,candidate.per,candidate.word,'localised')
    }
  }
  function process(evidence,originalEvents){
    const primary=originalEvents.filter(e=>e.type==='position').sort((a,b)=>a.timeMs-b.timeMs)
    let next=0
    for(const cell of evidence){
      if(!cell.phonemes.length)continue
      const frame=cell.phonemes.at(-1).end,until=(frame+1)*cell.frameMs
      ring.push(cell)
      ring=ring.filter(e=>e.phonemes.at(-1).end*e.frameMs>=until-12000).slice(-320)
      // Order current evidence by audio time. A boundary is later than
      // the sounds ending the prior word, even if received in one batch.
      while(next<primary.length&&primary[next].timeMs<=until){if(!fresh)forward(primary[next]);next++}
      if(fresh)for(const event of fresh.push(cell))forward(event)
      for(const candidate of localiser.push(cell))relocation(candidate)
    }
    // Once relocalised, the initial decoder's cumulative results can no
    // longer reach the display, even if a subsequent callback is delayed.
    if(!fresh)while(next<primary.length)forward(primary[next++])
  }
  function close(){fresh?.dispose();fresh=null;ring=[]}
  return {process,close}
}
