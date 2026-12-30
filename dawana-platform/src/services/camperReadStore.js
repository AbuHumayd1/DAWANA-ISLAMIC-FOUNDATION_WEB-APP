// A short-lived, in-memory store owned by one verified camper workspace.
// Never put private responses in localStorage, a service worker or the HTTP cache.
const empty = Object.freeze({data:null,error:'',updatedAt:0,pending:false})
export const emptyCamperRead = empty
export function createCamperReadStore(request, {now=Date.now, maxAge=30000}={}) {
  const records=new Map(), listeners=new Set(), inflight=new Map()
  let generation=0
  const publish=()=>listeners.forEach(fn=>fn())
  const clear=(reason="")=>{
    generation++
    for(const value of inflight.values())value.controller.abort()
    inflight.clear();const keys=[...records.keys()];records.clear();if(reason)for(const key of keys)records.set(key,{...empty,error:reason});publish()
  }
  function read(path, force=false) {
    if(!path)return Promise.resolve()
    if(inflight.has(path))return inflight.get(path).promise
    const prior=records.get(path)||empty
    if(!force&&prior.data&&now()-prior.updatedAt<maxAge)return Promise.resolve(prior.data)
    const controller=new AbortController(), version=generation
    const entry={controller,promise:null}
    const current=()=>version===generation&&!controller.signal.aborted
    entry.promise=Promise.resolve().then(()=>request(path,undefined,{signal:controller.signal})).then(data=>{
      if(current()){records.set(path,{data,error:'',pending:false,updatedAt:now()});publish()}
      return data
    }).catch(error=>{
      if(current()){
        if([401,403].includes(error.status))clear()
        records.set(path,{data:null,error:error.message,pending:false,updatedAt:0});publish()
      }
      return undefined
    }).finally(()=>{if(inflight.get(path)===entry)inflight.delete(path)})
    inflight.set(path,entry)
    records.set(path,{...prior,error:'',pending:true});publish()
    return entry.promise
  }
  return {read,clear,invalidate(path){const entry=inflight.get(path);entry?.controller.abort();inflight.delete(path);records.delete(path);publish()},subscribe(fn){listeners.add(fn);return()=>listeners.delete(fn)},snapshot:path=>records.get(path)||empty}
}
