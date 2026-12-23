// Private rehearsal only. The pinned v3 model emits actual decoded phonemes.
// We compare a short suffix of that evidence against *all* positions of the
// verified passage, independently of the SDK's cumulative tracker bookmark.
// The canonical display is never reconstructed from recognition.
const unique=values=>[...new Set(values)]
const maxPhones=48
export function localisationWords(reference,declared,expectedCount){
  if(!declared)return null
  const words=[]
  for(const a of reference.ayahs){
    if(a.s!==declared.surah||a.a<declared.fromAyah||a.a>declared.toAyah)continue
    for(let i=0;i<a.w.length;i++){
      const connected=a.p.slice(a.o[i],a.o[i+1]??a.p.length).replaceAll('|','')
      const canonicalForms=[connected,...a.iso[i],...a.waqf[i],...(i===a.w.length-1&&a.we?[a.we]:[])].filter(Boolean)
      // Hamzat al-wasl at the beginning of an ayah is not pronounced
      // when the reciter connects from the preceding ayah. Only derive
      // this licensed phonetic variant where the verified word has ٱ.
      const joined=a.w[i].startsWith('ٱ')?canonicalForms.map(f=>f.replace(/^ء[aiu]/u,'')).filter(Boolean):[]
      const forms=unique([...canonicalForms,...joined])
      if(!forms.length||forms.some(f=>typeof f!=='string'||f.length>maxPhones))return null
      words.push({word:{surah:a.s,ayah:a.a,word:i+1},forms})
    }
  }
  return words.length===expectedCount?words:null
}
function phraseForms(words){
  let forms=['']
  for(const word of words)forms=unique(forms.flatMap(prefix=>word.forms.map(form=>prefix+form)).filter(form=>form.length<=maxPhones))
  return forms
}
// Semiglobal edit distance: the beginning of the acoustic suffix may be
// anywhere, but its end MUST consume the latest observed sound. Keeping the
// start index lets a confirmed relocation discard the previous context.
function suffixDistance(observed,expected){
  let previous=new Uint8Array(observed.length+1),next=new Uint8Array(previous.length)
  let starts=new Uint8Array(previous.length),nextStarts=new Uint8Array(previous.length)
  for(let j=0;j<previous.length;j++)starts[j]=j
  for(let i=1;i<=expected.length;i++){
    next[0]=i;nextStarts[0]=0
    for(let j=1;j<next.length;j++){
      const match=previous[j-1]+(expected[i-1]!==observed[j-1]?1:0),deletion=previous[j]+1,insertion=next[j-1]+1
      if(match<=deletion&&match<=insertion){next[j]=match;nextStarts[j]=starts[j-1]}
      else if(deletion<=insertion){next[j]=deletion;nextStarts[j]=starts[j]}
      else{next[j]=insertion;nextStarts[j]=nextStarts[j-1]}
    }
    ;[previous,next]=[next,previous];[starts,nextStarts]=[nextStarts,starts]
  }
  return {error:previous.at(-1),start:starts.at(-1)}
}
export function createPassageWideLocaliser(words){
  let phones=[],lastFrame=-1,lastEvaluated=-1
  // Two words usually suffice; identical refrains need more context. No
  // positional prior can break a tie between identical repeated phrases.
  const phrases=[2,3,4].map(length=>words.flatMap((_,end)=>end<length-1?[]:[{
    position:end,length,forms:phraseForms(words.slice(end-length+1,end+1)).filter(s=>s.length>=9)
  }]))
  function evaluate(){
    const observed=phones.map(p=>p.p).join('')
    if(observed.length<9)return null
    let ambiguousHeard=0
    for(const table of phrases){
      const ranked=[]
      for(const {forms,position,length} of table){
        let best=null
        for(const form of forms){
          if(form.length>observed.length+4)continue
          const {error,start}=suffixDistance(observed,form),heard=observed.length-start
          if(heard<7||heard<form.length-4)continue
          const rate=error/Math.max(form.length,heard)
          if(!best||rate<best.per||rate===best.per&&heard>best.heard)best={position,length,error,per:rate,heard,startFrame:phones[start].start,frame:phones.at(-1).end}
        }
        if(best)ranked.push(best)
      }
      ranked.sort((a,b)=>a.per-b.per||b.heard-a.heard)
      const best=ranked[0],rival=ranked[1]
      if(!best||best.heard<9||best.error>3||best.per>.20)continue
      if(rival&&rival.per-best.per<.09){
        ambiguousHeard=Math.max(ambiguousHeard,best.heard,rival.heard);continue
      }
      // Longer context must actually have been heard. Inserting/deleting
      // an unrecited preceding word cannot disambiguate identical refrains.
      if(ambiguousHeard&&best.heard<ambiguousHeard+3)continue
      const evidence=phones.slice(-best.heard),confidence=evidence.reduce((n,p)=>n+p.conf,0)/evidence.length
      if(confidence<.70||new Set(evidence.map(p=>p.p).filter(p=>/[\u0621-\u064a]/u.test(p))).size<3)continue
      // The last word must itself be heard: do not spend a longer phrase's
      // error budget on an upcoming, unrecited word.
      const last=words[best.position].forms.map(form=>({...suffixDistance(observed,form),length:form.length})).sort((a,b)=>a.error-b.error||b.length-a.length)[0]
      if(last.error>1||observed.length-last.start<Math.max(2,last.length-1))continue
      return {...best,confidence,word:words[best.position].word}
    }
    return null
  }
  function push(evidence){
    const results=[]
    for(const p of evidence.phonemes??[]){
      if(!Number.isSafeInteger(p.start)||!Number.isSafeInteger(p.end)||p.start<=lastFrame||p.end<p.start||!Number.isFinite(p.conf)||p.conf<0||p.conf>1)continue
      lastFrame=p.start
      // Age out old acoustic context, not the decoder. No silence or elapsed
      // time can itself cause a movement, including after the final word.
      phones=phones.filter(phone=>(p.start-phone.end)*evidence.frameMs<=12000)
      // Word boundaries come from the acoustic model, not silence. The
      // phoneme suffix can straddle absent or merged word boundaries.
      if(p.p==='|'){
        const latest=phones.at(-1)?.end
        if(latest!==undefined&&latest>lastEvaluated){lastEvaluated=latest;const result=evaluate();if(result)results.push({...result,timeMs:(p.end+1)*evidence.frameMs})}
      }
      else if(p.p==='~'){phones=[]}
      else if(typeof p.p==='string'&&p.p.length===1){phones.push(p);if(phones.length>maxPhones)phones.shift()}
    }
    return results
  }
  function commit(candidate){
    // Drop all earlier phonemes at every confirmed change of recitation run.
    phones=phones.filter(p=>p.start>=candidate.startFrame)
  }
  return {push,commit}
}
