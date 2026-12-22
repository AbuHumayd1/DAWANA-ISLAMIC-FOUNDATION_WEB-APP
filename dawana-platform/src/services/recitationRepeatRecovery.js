// Only the private rehearsal uses this acoustic-boundary re-arm. Never gate
// input or move a word on silence: every chunk still reaches the model. After
// an evidenced end, a real quiet-to-speech boundary clears decoder history
// (without stopping capture or changing passage, scores or display).
export function createRepeatRecovery(finalWord,declared=null){
  let atEnd=false,quietMs=0,processedMs=0,offsetMs=0
  const same=(a,b)=>a&&b&&a.surah===b.surah&&a.ayah===b.ayah&&a.word===b.word
  const inside=w=>w&&declared&&w.surah===declared.surah&&w.ayah>=declared.fromAyah&&w.ayah<=declared.toAyah
  function observe(event){
    const candidate=event?.observed?.[0]
    if(event?.type!=='position'||event.state!=='locked'||event.hold||
       event.observed.length!==1||!Number.isFinite(candidate.confidence)||candidate.confidence<.65||candidate.confidence>1||
       !Number.isFinite(candidate.per)||candidate.per<0||candidate.per>.08)return
    if(same(candidate.word,finalWord)&&!event.spanHold)atEnd=true
    // A wrong/outside word following the end must not disarm recovery. Stay
    // available until a clearly earlier in-passage multi-word lock arrives.
    else if(atEnd&&candidate.confidence>=(event.spanHold ? .90 : .80)&&inside(candidate.word)&&inside(candidate.span?.start)&&
      same(candidate.word,candidate.span?.end)&&!same(candidate.span.start,candidate.word)){atEnd=false;quietMs=0}
  }
  function before(samples,rate){
    if(!finalWord)return false
    let energy=0
    for(const sample of samples)energy+=sample*sample
    const db=10*Math.log10(energy/samples.length+1e-12)
    const duration=samples.length/rate*1000
    const reset=atEnd&&db>-45&&quietMs>=240
    if(reset){offsetMs=processedMs;quietMs=0}
    quietMs=atEnd&&db<=-45?quietMs+duration:0
    processedMs+=duration
    return reset
  }
  function translate(event){return {...event,timeMs:event.timeMs+offsetMs}}
  return {observe,before,translate}
}
