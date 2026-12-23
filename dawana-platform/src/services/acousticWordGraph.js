// Private rehearsal: a bounded, passage-constrained multi-hypothesis word
// graph. Acoustic alternatives come from the pinned CTC model's actual
// frame posteriors, not an expected word or a generated transcript.
// One acoustic stream; every word can start a new hypothesis. Paths link
// consecutive canonical words, preserving competing positions until evidence
// distinguishes them. No pause or forward-only position prior.
const MAX_PHONES=48, MAX_FRAMES=300, MAX_DEPTH=3
const consonant=p=>/^[ء-يں]$/u.test(p)
const mean=xs=>xs.reduce((a,b)=>a+b,0)/Math.max(1,xs.length)
const rank=(a,b)=>a.rate-b.rate||b.support-a.support
function alternatives(phone,frames,chars){
  const values=new Map([[phone.p,phone.conf]])
  // CTC alternatives are evaluated only within this actual emitted token
  // run. A weak alternative cannot supply a whole unobserved word.
  for(let i=phone.start;i<=phone.end;i++){
    const row=frames.get(i)
    if(!row)continue
    for(const [id,p] of row){
      const token=chars[id]
      if(token&&token!=='|'&&token!=='~')values.set(token,Math.max(values.get(token)??0,p))
    }
  }
  return values
}
function substitution(phone,label){
  if(phone.p===label)return 0
  const p=phone.alt.get(label)??0
  // Relative cost preserves acoustic rankings and penalises alternatives;
  // a missing label has no support and cannot be treated as an exact match.
  return p>=.12?Math.min(.9,.28+Math.max(0,Math.log((phone.conf+.05)/(p+.05)))*.24):1
}
// Suffix edit alignment also records the start. All alternatives are actual
// model emissions; insertions/deletions are errors, never displayed words.
function wordMatch(phones,form){
  if(substitution(phones.at(-1),form.at(-1))>=.95)return null
  const offset=Math.max(0,phones.length-form.length-2)
  phones=phones.slice(offset)
  const n=phones.length
  let prev=new Float32Array(n+1),cur=new Float32Array(n+1)
  let starts=new Uint8Array(n+1),cs=new Uint8Array(n+1)
  for(let j=0;j<=n;j++)starts[j]=j
  for(let i=1;i<=form.length;i++){
    cur[0]=i;cs[0]=0
    for(let j=1;j<=n;j++){
      const d=prev[j-1]+substitution(phones[j-1],form[i-1]),del=prev[j]+1,ins=cur[j-1]+1
      if(d<=del&&d<=ins){cur[j]=d;cs[j]=starts[j-1]}
      else if(del<=ins){cur[j]=del;cs[j]=starts[j]}
      else{cur[j]=ins;cs[j]=cs[j-1]}
    }
    ;[prev,cur]=[cur,prev];[starts,cs]=[cs,starts]
  }
  const start=starts[n],heard=n-start,cost=prev[n]
  if(!heard||heard<form.length-2||heard>form.length+2||cost>2.2)return null
  // Verify the suffix itself contains an audible last canonical phone.
  // A deletion at the end is not permission to highlight the next word.
  if(substitution(phones[n-1],form.at(-1))>=.95)return null
  return {heard,cost,start:start+offset,rate:cost/Math.max(heard,form.length),support:Math.min(heard,form.length)}
}
// Constrained CTC Viterbi: blank/repeat/advance transitions over the actual
// posterior frames. Compare relative to unconstrained frame likelihood, not
// raw confidence or a synthesized transcript. This is used to rank the phone
// graph variants; unrepresented frames cannot invent a candidate.
export function ctcWordCost(frames,labels,from,to){
  if(!labels.length||from>to||to-from>MAX_FRAMES)return null
  let prior=new Float32Array(labels.length*2+1).fill(Infinity),next=new Float32Array(prior.length)
  prior[0]=0
  let rows=0
  for(let f=from;f<=to;f++){
    const row=frames.get(f);if(!row?.length)return null
    const probs=new Map(row),blank=(probs.get(0)??0)+(probs.get(1)??0),best=Math.max(blank,...row.map(x=>x[1]),.00001)
    for(let j=0;j<prior.length;j++){
      const label=j%2?labels[(j-1)/2]:0
      const p=label===0?blank:probs.get(label)??0
      let v=Math.min(prior[j],j>0?prior[j-1]:Infinity)
      if(j>1&&label!==0&&label!==labels[(j-3)/2])v=Math.min(v,prior[j-2])
      next[j]=label!==0&&p<.08?Infinity:v+Math.max(0,Math.log(best/Math.max(.0001,p)))
    }
    ;[prior,next]=[next,prior];rows++
  }
  const cost=Math.min(prior.at(-1),prior.at(-2));return Number.isFinite(cost)?cost/Math.max(1,labels.length):null
}
export function createAcousticWordGraph(words,inventory,{ctc=true,partialRelocalisation=false}={}){
  const chars=inventory?.vocab?.map(v=>v.char)??[],ids=new Map(chars.map((c,i)=>[c,i]))
  let phones=[],frames=new Map(),matches=new Map(),serial=0,lastFrame=-1,lastBoundary=-1,currentMatches=[]
  const forms=words.map(w=>[...new Set(w.forms)].filter(f=>f.length>=2&&f.length<=24))
  const ending=new Map()
  for(let position=0;position<forms.length;position++)for(const form of forms[position]){const end=form.at(-1);if(!ending.has(end))ending.set(end,[]);ending.get(end).push({position,form})}
  function addPosterior(p){
    if(!p||!Number.isInteger(p.k)||p.k<1||p.k>40||p.ids.length!==p.nFrames*p.k||p.probs.length!==p.ids.length)return
    for(let i=0;i<p.nFrames;i++){
      const row=[]
      for(let j=0;j<p.k;j++){const k=i*p.k+j;row.push([p.ids[k],p.probs[k]])}
      frames.set(p.startFrame+i,row)
    }
    const end=p.startFrame+p.nFrames
    for(const f of frames.keys())if(f<end-MAX_FRAMES)frames.delete(f)
  }
  function append(p){
    const item={...p,seq:++serial,alt:alternatives(p,frames,chars)}
    phones.push(item)
    phones=phones.filter(x=>p.end-x.end<MAX_FRAMES).slice(-MAX_PHONES)
    const first=phones[0].seq
    for(const seq of matches.keys())if(seq<first)matches.delete(seq)
    const window=phones.slice(-28),options=[],cache=new Map()
    const grouped=new Map()
    for(const [token,prob] of item.alt)if(token===item.p||prob>=.12)for(const {position,form} of ending.get(token)??[]){
      if(!grouped.has(position))grouped.set(position,[])
      grouped.get(position).push(form)
    }
    for(const [position,candidateForms] of grouped){
      const byDepth=new Map()
      for(const form of candidateForms){
        let result=cache.get(form)
        if(!cache.has(form)){
          result=wordMatch(window,form)
          if(result&&ctc&&result.cost>0){
            const first=window[result.start],preceding=phones.find(x=>x.seq===first.seq-1)
            const from=Math.max(preceding?preceding.end+1:0,first.start-8)
            const v=ctcWordCost(frames,[...form].map(x=>ids.get(x)),from,p.end)
            if(v!==null&&v<.65)result={...result,cost:Math.min(result.cost,v*form.length*.45),support:form.length,ctc:v}
            else if(v!==null)result={...result,ctc:v}
          }
          cache.set(form,result)
        }
        if(!result||result.cost>form.length*.32)continue
        const seq=window[result.start].seq,startFrame=window[result.start].start
        const wordPhones=window.slice(result.start)
        const acousticCost=result.cost+(result.ctc===undefined?0:Math.min(3,result.ctc)*.02*result.support)
        const path={position,depth:1,cost:acousticCost,support:result.support,rate:acousticCost/result.support,seq,startFrame,wordStart:startFrame,frame:p.end,confidence:mean(wordPhones.map(x=>x.conf)),consonants:new Set(wordPhones.map(x=>x.p).filter(consonant))}
        const candidates=[path]
        // Word boundaries may be omitted or merged by CTC. Link using
        // actual token adjacency, not a required greedy boundary marker.
        for(const prior of matches.get(seq-1)??[]){
          if(prior.position!==position-1||prior.depth>=MAX_DEPTH||p.end-prior.startFrame>=MAX_FRAMES)continue
          const cost=prior.cost+path.cost,support=prior.support+path.support
          candidates.push({...path,depth:prior.depth+1,cost,support,rate:cost/support,seq:prior.seq,startFrame:prior.startFrame,
            confidence:(prior.confidence*prior.support+path.confidence*path.support)/support,consonants:new Set([...prior.consonants,...path.consonants])})
        }
        for(const c of candidates){
          const existing=byDepth.get(c.depth)
          if(!existing||rank(c,existing)<0)byDepth.set(c.depth,c)
        }
      }
      options.push(...byDepth.values())
    }
    currentMatches=options
    matches.set(serial,options)
  }
  function select(){
    // Compare equal-depth paths; don't let a short exact word beat a much
    // longer near-exact contextual phrase, or use prior position to break
    // acoustically identical repeats.
    for(let depth=MAX_DEPTH;depth>=1;depth--){
      const ranked=currentMatches.filter(c=>c.depth===depth&&c.rate<=.24&&c.confidence>=.55&&c.support>= (depth===1?5:depth===2?8:11)&&c.consonants.size>= (depth===1?3:3)).sort(rank)
      const best=ranked[0], rival=ranked.find(c=>c.position!==best?.position)
      if(!best||depth===1&&(best.rate>.12||best.support<6))continue
      if(rival&&rival.rate-best.rate<.09)continue
      return best
    }
    return null
  }
  // Backward recovery can be delayed by a missing greedy phoneme or a late
  // boundary. A partial current word may establish a new location only
  // after a supported preceding word plus a distinct, actually observed
  // prefix. Every label in the prefix must have CTC posterior support;
  // no expected suffix is matched and no guessed word is advanced.
  function partial(){
    const end=phones.at(-1),opts=[],cache=new Map()
    if(!end||end.conf<.65||!ctc)return null
    for(const previous of phones.slice(-9,-1)){
      if(end.end-previous.end>75)continue
      for(const prior of matches.get(previous.seq)??[]){
        const position=prior.position+1
        if(position>=words.length||prior.rate>.10||prior.support<4||prior.confidence<.65||end.end-prior.startFrame>=MAX_FRAMES)continue
        const from=prior.frame+1
        for(const form of forms[position])for(let n=4;n<=Math.min(8,form.length-1);n++){
          const prefix=form.slice(0,n)
          if(substitution(end,prefix.at(-1))>=.95||new Set([...prefix].filter(consonant)).size<2)continue
          const labels=[...prefix].map(x=>ids.get(x));if(labels.some(x=>!Number.isInteger(x)))continue
          const support=prior.support+n;if(support<9)continue
          const key=from+':'+prefix
          let v=cache.get(key);if(!cache.has(key)){v=ctcWordCost(frames,labels,from,end.end);cache.set(key,v)}
          if(v===null||v>.35)continue
          const cost=prior.cost+v*n*.45
          opts.push({...prior,position,depth:Math.min(MAX_DEPTH,prior.depth+1),support,cost,rate:cost/support,
            wordStart:from,frame:end.end,confidence:Math.min(prior.confidence,end.conf),partial:true})
        }
      }
    }
    for(let depth=MAX_DEPTH;depth>=2;depth--){
     const ranked=opts.filter(c=>c.depth===depth&&c.rate<=.12).sort(rank)
     const best=ranked[0],rival=ranked.find(c=>c.position!==best?.position)
     if(!best||rival&&rival.rate-best.rate<.09)continue
     return best
    }
    return null
  }
  function push(e){
    addPosterior(e.posteriors)
    const out=[]
    for(const p of e.phonemes??[]){
      if(!Number.isSafeInteger(p.start)||!Number.isSafeInteger(p.end)||p.start<=lastFrame||p.end<p.start||!Number.isFinite(p.conf)||p.conf<0||p.conf>1)continue
      lastFrame=p.start
      if(p.p==='~'){phones=[];matches.clear();currentMatches=[];continue}
      if(p.p==='|'){
        if(serial===lastBoundary||!phones.length)continue
        lastBoundary=serial
        const winner=select()
        if(winner)out.push({...winner,word:words[winner.position].word,timeMs:(p.end+1)*e.frameMs})
      }else if(typeof p.p==='string'&&p.p.length===1){
        append(p)
        if(partialRelocalisation){
          const candidate=partial()
          if(candidate)out.push({...candidate,word:words[candidate.position].word,timeMs:(p.end+1)*e.frameMs})
        }
      }
    }
    return out
  }
  function commit(candidate){
    // Keep only hypotheses associated with the newly heard run. Acoustic
    // alternative frames remain bounded and cannot be replayed as updates.
    for(const [seq,paths] of matches)if(seq<candidate.seq)matches.delete(seq);else matches.set(seq,paths.filter(x=>x.startFrame>=candidate.startFrame))
    phones=phones.filter(p=>p.start>=candidate.startFrame)
  }
  return {push,commit}
}
