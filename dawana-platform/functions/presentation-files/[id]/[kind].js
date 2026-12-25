// Use manual redirects and reject all 3xx responses: Cloudflare runtimes prior
// to 2026-12-22 do not implement redirect:'error'. Never follow a redirect.
// Public-only edge delivery. Authentication and publication state are checked by
// Django on every request. The short-lived R2 signing URL never reaches clients.
export async function onRequestGet({params,env}) {
  const {id,kind}=params
  const headers={'Cache-Control':'private, no-store, max-age=0','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','Content-Security-Policy':"sandbox; default-src 'none'"}
  const fail=(code)=>new Response('Presentation unavailable',{status:code,headers})
  if(!/^[a-f0-9-]{36}$/i.test(id)||!['original','pdf','cover'].includes(kind))return fail(404)
  if(!env.DIC_PRESENTATIONS_EDGE_SECRET)return fail(503)
  try {
    const auth=await fetch('https://api.dawanaislamicfoundation.org/api/v1/dic/presentations/public/'+id+'/edge/'+kind+'/',{headers:{'X-Presentation-Edge':env.DIC_PRESENTATIONS_EDGE_SECRET},redirect:'manual',cache:'no-store'})
    if(!auth.ok)return fail(auth.status===404?404:503)
    const data=await auth.json()
    const url=new URL(data.url)
    if(url.protocol!=='https:'||!(/^[a-f0-9]{32}\.r2\.cloudflarestorage\.com$/.test(url.hostname))||url.username||url.password||url.port||!/^\/dawana-production-private\/camp-presentations\/[a-f0-9]{32}\.(pdf|ppt|pptx|jpg)$/.test(url.pathname))return fail(503)
    const allowed={'application/pdf':'.pdf','application/vnd.ms-powerpoint':'.ppt','application/vnd.openxmlformats-officedocument.presentationml.presentation':'.pptx','image/jpeg':'.jpg'}
    if(!Object.hasOwn(allowed,data.mime))return fail(503)
    const object=await fetch(url,{redirect:'manual',cache:'no-store'})
    if(!object.ok)return fail(404)
    const size=Number(object.headers.get('Content-Length'))
    if(!Number.isSafeInteger(size)||size<1||size>20*1024*1024)return fail(503)
    return new Response(object.body,{status:200,headers:{...headers,'Content-Type':data.mime,'Content-Disposition':(kind==='original'?'attachment':'inline')+'; filename="presentation'+allowed[data.mime]+'"'}})
  }catch{return fail(503)}
}
