// Local rehearsal only. No audio, transcript, scores or identity retained.
import {p95} from './voiceRehearsalProjection.js'
export function createWordMetrics(){
 const candidates=new Map(),recognised=new Set(),painted=new Set(),gaps=[],latencies=[]
 let last=null,skipped=0,stalls=0,longestGap=null
 const append=(a,n)=>{a.push(n);if(a.length>400)a.shift()}
 return {
  candidate(e){
   if(!Number.isSafeInteger(e.position)||e.position<0||e.position>=400||!Number.isFinite(e.audioEventAt))return
   recognised.add(e.position);candidates.set(e.position,e.audioEventAt)
  },
  paint(position,commitAt,frameAt){
   if(!Number.isSafeInteger(position)||position<0||position>=400||!Number.isFinite(frameAt)||!Number.isFinite(commitAt)||frameAt<commitAt)return
   if(last&&last.position===position)return
   painted.add(position)
   if(last){
    const gap=frameAt-last.at
    if(gap<0)return
    append(gaps,gap)
    longestGap=Math.max(longestGap??0,gap)
    if(gap>1000)stalls++
    skipped+=Math.max(0,position-last.position-1)
   }
   const evidence=candidates.get(position)
   if(Number.isFinite(evidence)&&frameAt>=evidence&&frameAt-evidence<=30000)append(latencies,frameAt-evidence)
   last={position,at:frameAt}
  },
  summary(){return {hostP95:p95(latencies),gapP95:p95(gaps),recognised:recognised.size,painted:painted.size,skipped,stalls,longestGap}}
 }
}
