// Immutable assets are verified before reuse. Versioned per-origin browser
// Cache Storage; never stores microphone audio, recognition events or IDs.
export const QURAN_MODELS=Object.freeze({
  lite:Object.freeze({id:'tilawa-v3-lite-c16-l256-int8',bytes:24869045,sha:'532f6195f75e4801ce4f99797de891debc5dc6bde27d9cfc4d9a8ab87409533a'}),
  full:Object.freeze({id:'tilawa-v3-full-c16-l256-int8',bytes:68114094,sha:'411d8e8b2767953c456bb0fe1daa937b7de8631f8e88e8fbed647c3b09c4f6b0'})
})
export const REFERENCE_SHA='9e9cdfa8e6cf394306b0980d9a0db33040aa187fbb1ad2c797271eaf555ed077'
export const modelAsset=tier=>QURAN_MODELS[tier]??QURAN_MODELS.lite
export const modelUrl=tier=>'https://tilawa.dev/v3/models/'+modelAsset(tier).id+'/1/model.onnx'
export const digest=async bytes=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),b=>b.toString(16).padStart(2,'0')).join('')
export async function verifiedReference(url,{signal,cacheApi=globalThis.caches,fetcher=globalThis.fetch,verify=digest}={}){
  let cache
  try{cache=await cacheApi?.open('dawana-hifz-reference-v3')}catch{/* private browsing */}
  const valid=async bytes=>await verify(bytes)===REFERENCE_SHA
  try{const cached=await cache?.match(url);if(cached){const bytes=await cached.arrayBuffer();if(await valid(bytes))return bytes;await cache.delete(url)}}catch{/* refetch */}
  const response=await fetcher(url,{signal,credentials:'same-origin',cache:'force-cache'})
  if(!response.ok)throw new Error('Reference unavailable.')
  const bytes=await response.arrayBuffer()
  if(!await valid(bytes)){
    // HTTP cache might contain corrupted bytes; reload once from origin.
    const retry=await fetcher(url,{signal,credentials:'same-origin',cache:'reload'})
    if(!retry.ok)throw new Error('Reference unavailable.')
    const fresh=await retry.arrayBuffer()
    if(!await valid(fresh))throw new Error('Reference integrity check failed.')
    try{await cache?.put(url,new Response(fresh))}catch{}
    return fresh
  }
  try{await cache?.put(url,new Response(bytes))}catch{}
  return bytes
}
