// Use at most two local WASM threads, only on the isolated private rehearsal.
// The ordinary competition and unsupported browsers keep the original
// single-thread runtime. No audio or hardware identifier is transmitted.
export function recognitionThreads({rehearsal=false,isolated=globalThis.crossOriginIsolated,cores=globalThis.navigator?.hardwareConcurrency,singleThread=false}={}){
  return rehearsal===true&&isolated===true&&!singleThread&&Number.isSafeInteger(cores)&&cores>=4?2:1
}
export function retrySingleThread(threads,signal){
  return threads===2&&signal?.aborted!==true
}
