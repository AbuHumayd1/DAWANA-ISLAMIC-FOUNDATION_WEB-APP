// Private rehearsal only. One streaming Viterbi alignment of the model's actual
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

  function step(row){
    const p=new Map(row),blank=Math.max(o.floor,(p.get(0)??0)+(p.get(1)??0))
    let top=blank,spoken=false
    for(const [id,v] of row)if(id>1&&v>top){top=v;spoken=true}
    const emission=id=>Math.log(id===0?blank:Math.max(o.floor,p.get(id)??0))
    // Where could a new word start from?
    exit.fill(NONE)
    for(const c of chains){
      for(const s of [c.end,c.end-1])if(score[s]>exit[c.word]){exit[c.word]=score[s];exitHeard[c.word]=heard[s]}
    }
    let anyExit=filler,anyState=NONE
    for(let w=0;w<exit.length;w++)if(exit[w]>anyExit)anyExit=exit[w]
    for(let s=0;s<n;s++)if(score[s]>anyState)anyState=score[s]
    // The latest exit anywhere at or after each word serves as a "go back" source.
    const later=new Float64Array(words.length+1).fill(NONE),earlier=new Float64Array(words.length+1).fill(NONE)
    for(let w=words.length-1;w>=0;w--)later[w]=Math.max(later[w+1],exit[w])
    for(let w=0;w<words.length;w++)earlier[w+1]=Math.max(earlier[w],exit[w])

    let best=NONE
    for(const c of chains){
      const w=c.word
      // Entry score into this word's first phone, and whether it continues.
      let enter=NONE,enterHeard=0
      const offer=(v,h)=>{if(v>enter){enter=v;enterHeard=h}}
      if(!started)offer(w===position?0:-o.back,0)
      else{
        if(w>0)offer(exit[w-1],exitHeard[w-1])
        offer(exit[w]-o.repeat,0)
        offer(later[w+1]-o.back,0)
        if(w>1)offer(earlier[w-1]-o.skip,0)
        offer(filler-(w===position||w===position+1?0:o.back),0)
        offer(anyState-o.abandon,0)
      }
      for(let s=c.start;s<=c.end;s++){
        const id=label[s],i=s-c.start
        let from=score[s],h=heard[s]
        const take=(v,count)=>{from=v;h=id?Math.min(255,count+1):count}
        if(i===1){if(enter>from)take(enter,enterHeard)
          if(score[s-1]>from)take(score[s-1],heard[s-1])}
        else if(i>0){
          if(score[s-1]>from)take(score[s-1],heard[s-1])
          // A blank may be skipped between two different phones.
          if(id&&label[s-2]!==id&&score[s-2]>from)take(score[s-2],heard[s-2])
        }
        next[s]=from+emission(id);nextHeard[s]=h
        if(next[s]>best)best=next[s]
      }
    }
    let nextFiller=Math.max(filler,anyExit-o.back,anyState-o.abandon)+Math.log(top)-(spoken?o.filler:0)
    if(nextFiller>best)best=nextFiller
    for(let s=0;s<n;s++)next[s]-=best
    filler=nextFiller-best
    ;[score,next]=[next,score];[heard,nextHeard]=[nextHeard,heard]
    started=true
  }

  function decide(timeMs){
    let best=null,stay=NONE
    for(const c of chains)for(let s=c.start;s<=c.end;s++){
      const v=score[s]
      if((c.word===position||c.word===position+1)&&v>stay)stay=v
      // A state only counts once it has consumed a phone of its own word.
      if(s>c.start&&(!best||v>best.v))best={v,word:c.word,heard:heard[s],into:(s-c.start+1)>>1,length:c.length}
    }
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
      if(!p||!Number.isInteger(p.k)||p.k<1||p.k>40||p.ids.length!==p.nFrames*p.k||p.probs.length!==p.ids.length)continue
      for(let i=0;i<p.nFrames;i++){
        const frame=p.startFrame+i
        if(frame<=lastFrame)continue
        lastFrame=frame
        const row=[]
        for(let j=0;j<p.k;j++)row.push([p.ids[i*p.k+j],p.probs[i*p.k+j]])
        step(row)
        // Decide only where something was actually voiced.
        if(row.some(([id,v])=>id>1&&v>.3))decide((frame+1)*cell.frameMs)
      }
    }
  }
  return {process,close(){}}
}
