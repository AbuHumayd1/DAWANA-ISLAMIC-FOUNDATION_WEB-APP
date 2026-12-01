const DAY=86400000
export function campMidnight(value){
 if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value))return null
 const utc=Date.parse(value+'T00:00:00Z')
 if(!Number.isFinite(utc)||new Date(utc).toISOString().slice(0,10)!==value)return null
 return utc-3600000
}
export function campClock(edition,now=Date.now()){
 const start=campMidnight(edition?.camp_start_date),end=campMidnight(edition?.camp_end_date)
 if(start===null||end===null||end<start)return null
 const total=Math.floor((end-start)/DAY)+1
 if(now<start){const seconds=Math.max(0,Math.ceil((start-now)/1000));return {stage:'before',total,days:Math.floor(seconds/86400),hours:Math.floor(seconds/3600)%24,minutes:Math.floor(seconds/60)%60,seconds:seconds%60}}
 if(now>=end+DAY)return {stage:'after',total,day:total}
 const day=Math.floor((now-start)/DAY)+1
 return {stage:day===total?'final':day===1?'arrival':'during',day,total}
}
