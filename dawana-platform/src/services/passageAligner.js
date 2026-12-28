// Local host/rehearsal only. One streaming Viterbi alignment of the model's actual
// CTC frame posteriors against every word of the verified passage. Continuing,
// repeating, skipping and jumping are competing paths with explicit costs, so
// forward and backward following share one evidence-based decision. No timers,
// no silence gate, no expected-word advancement.
export const ALIGNER_DEFAULTS=Object.freeze({
  repeat:5,      // say the same word again
  back:6,        // return to an earlier word
  skip:8,        // land further ahead
  abandon:9,     // leave a word part-way through
  filler:.6,    // per-phone cost of "this is not the passage"
  floor:.002,    // probability given to a phone outside the model's top-k
  nextPhones:2,  // phones heard before lighting the following word
  jumpPhones:4,  // phones heard before any other movement
  doubtAt:.25,    // share of recent voiced frames that did not fit the passage
  doubtExtra:2,  // additional phones required while in doubt
  doubtRate:.08,
  margin:2.5,    // required lead (log units) over staying, for a jump
})
const NONE=-1e9

export function createPassageAligner({words,inventory,initialPosition=0,emit,observe=()=>{},options={}}){
  const o={...ALIGNER_DEFAULTS,...options}
  const chars=inventory?.vocab?.map(v=>v.char)??[],ids=new Map(chars.map((c,i)=>[c,i]))
  // One left-to-right chain per pronunciation form: blank p1 blank p2 ... blank.
  const chains=[],label=[]
  words.forEach((w,word)=>{
    for(const form of new Set(w.forms)){
      const phones=[...form].map(c=>ids.get(c)).filter(id=>id>1)
      if(!phones.length)continue
      const start=label.length
      for(const id of phones)label.push(0,id)
      label.push(0)
      chains.push({word,start,end:label.length-1,length:phones.length})
    }
  })
  const n=label.length
  let score=new Float64Array(n).fill(NONE),next=new Float64Array(n)
  let heard=new Uint8Array(n),nextHeard=new Uint8Array(n)
  let filler=0,position=initialPosition,lastFrame=-1,lastMs=-1,epoch=0,started=false,doubt=0
  const exit=new Float64Array(words.length),exitHeard=new Uint8Array(words.length)
  // Every model frame is evaluated against every pronunciation chain. Reuse
  // all scratch storage and compute each phone's log probability once instead
  // of constructing a Map/closures and calling Math.log for every CTC state.
  const later=new Float64Array(words.length+1),earlier=new Float64Array(words.length+1)
  const probabilities=new Float64Array(chars.length),emissions=new Float64Array(chars.length)
  const floorLog=Math.log(o.floor)
  let bestState=-1,bestChain=null,stay=NONE,voice=false

  function step(p,offset){
    probabilities.fill(0)
    emissions.fill(floorLog)
    voice=false
    for(let j=0;j<p.k;j++){
      const id=p.ids[offset+j],v=p.probs[offset+j]
      if(!Number.isInteger(id)||id<0||id>=chars.length||!Number.isFinite(v)||v<0||v>1)return false
      probabilities[id]=v
      if(id>1&&v>.3)voice=true
      if(id>1)emissions[id]=Math.log(Math.max(o.floor,v))
    }
    const blank=Math.max(o.floor,probabilities[0]+probabilities[1])
    emissions[0]=Math.log(blank)
    let top=blank,spoken=false
    for(let j=0;j<p.k;j++){
      const id=p.ids[offset+j],v=p.probs[offset+j]
      if(id>1&&v>top){top=v;spoken=true}
    }
    // Find possible completed-word exits; cumulative evidence is unchanged.
    exit.fill(NONE)
    for(const c of chains){
      if(score[c.end]>exit[c.word]){exit[c.word]=score[c.end];exitHeard[c.word]=heard[c.end]}
      if(score[c.end-1]>exit[c.word]){exit[c.word]=score[c.end-1];exitHeard[c.word]=heard[c.end-1]}
    }
    let anyExit=filler,anyState=NONE
    for(let w=0;w<exit.length;w++)if(exit[w]>anyExit)anyExit=exit[w]
    for(let s=0;s<n;s++)if(score[s]>anyState)anyState=score[s]
    later[words.length]=NONE;earlier[0]=NONE
    for(let w=words.length-1;w>=0;w--)later[w]=Math.max(later[w+1],exit[w])
    for(let w=0;w<words.length;w++)earlier[w+1]=Math.max(earlier[w],exit[w])

    let best=NONE,bestConsumed=NONE
    bestState=-1;bestChain=null;stay=NONE
    for(const c of chains){
      const w=c.word
      let enter=NONE,enterHeard=0
      if(!started)enter=w===position?0:-o.back
      else{
        if(w>0&&exit[w-1]>enter){enter=exit[w-1];enterHeard=exitHeard[w-1]}
        const alternate=Math.max(exit[w]-o.repeat,later[w+1]-o.back,
          w>1?earlier[w-1]-o.skip:NONE,
          filler-(w===position||w===position+1?0:o.back),anyState-o.abandon)
        if(alternate>enter){enter=alternate;enterHeard=0}
      }
      const local=w===position||w===position+1
      for(let s=c.start;s<=c.end;s++){
        const id=label[s],i=s-c.start
        let from=score[s],h=heard[s]
        if(i===1){
          if(enter>from){from=enter;h=Math.min(255,enterHeard+1)}
          if(score[s-1]>from){from=score[s-1];h=Math.min(255,heard[s-1]+1)}
        }else if(i>0){
          if(score[s-1]>from){from=score[s-1];h=id?Math.min(255,heard[s-1]+1):heard[s-1]}
          if(id&&label[s-2]!==id&&score[s-2]>from){from=score[s-2];h=Math.min(255,heard[s-2]+1)}
        }
        const v=from+emissions[id]
        next[s]=v;nextHeard[s]=h
        if(v>best)best=v
        if(local&&v>stay)stay=v
        if(i>0&&v>bestConsumed){bestConsumed=v;bestState=s;bestChain=c}
      }
    }
    let nextFiller=Math.max(filler,anyExit-o.back,anyState-o.abandon)+Math.log(top)-(spoken?o.filler:0)
    if(nextFiller>best)best=nextFiller
    for(let s=0;s<n;s++)next[s]-=best
    filler=nextFiller-best
    stay=stay>NONE?stay-best:NONE
    ;[score,next]=[next,score];[heard,nextHeard]=[nextHeard,heard]
    started=true
    return true
  }

  function decide(timeMs){
    // step() retains the best consumed state and stay score before the
    // shared normalization; no second O(passage) search is needed.
    const best=bestChain&&{v:score[bestState],word:bestChain.word,heard:heard[bestState],into:(bestState-bestChain.start+1)>>1,length:bestChain.length}
    if(!best)return
    doubt+=o.doubtRate*((filler>=best.v-.01?1:0)-doubt)
    if(best.word===position||filler>best.v||timeMs<=lastMs)return
    const sequential=best.word===position+1
    const needed=Math.min((sequential?o.nextPhones:o.jumpPhones)+(doubt>o.doubtAt?o.doubtExtra:0),best.length)
    if(Math.min(best.heard,sequential?best.into:best.heard)<needed){observe({timeMs},'acquiring');return}
    if(!sequential&&best.v-stay<o.margin){observe({timeMs},'uncertain-relocation');return}
    const from=position
    position=best.word;lastMs=timeMs
    if(!sequential)epoch++
    const confidence=Math.max(0,Math.min(1,1-Math.exp(-(best.v-Math.max(filler,sequential?filler:stay)))))
    emit({type:'rehearsal-position',timeMs,position,word:words[position].word,confidence,per:0,epoch,source:sequential?'sequential':'relocated',from})
  }

  function process(evidence){
    for(const cell of evidence){
      const p=cell.posteriors
      if(!p||!Number.isSafeInteger(p.startFrame)||p.startFrame<0||!Number.isSafeInteger(p.nFrames)||p.nFrames<1||!Number.isFinite(cell.frameMs)||cell.frameMs<=0||
         !Number.isInteger(p.k)||p.k<1||p.k>40||p.ids?.length!==p.nFrames*p.k||p.probs?.length!==p.ids.length)continue
      for(let i=0;i<p.nFrames;i++){
        const frame=p.startFrame+i
        if(frame<=lastFrame)continue
        lastFrame=frame
        // Ignore malformed rows rather than poisoning alignment state.
        if(step(p,i*p.k)&&voice)decide((frame+1)*cell.frameMs)
      }
    }
  }
  return {process,close(){}}
}
