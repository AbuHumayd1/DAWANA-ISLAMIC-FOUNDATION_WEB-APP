// Static public build assets only. Never cache navigation, API, media or private records.
const CACHE = 'dic-camper-static-v1'
const staticAsset = url => url.origin === self.location.origin && /^\/assets\/[\w.-]+-[\w-]{6,}\.(js|css|woff2)$/.test(url.pathname) && !url.search
self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', event => event.waitUntil((async () => {
  for (const key of await caches.keys()) if (key.startsWith('dic-camper-static-') && key !== CACHE) await caches.delete(key)
  await self.clients.claim()
})()))
self.addEventListener('fetch', event => {
  const request = event.request
  if (request.method !== 'GET' || request.mode === 'navigate' || !staticAsset(new URL(request.url))) return
  event.respondWith((async () => {
    const cache = await caches.open(CACHE)
    const cached = await cache.match(request)
    if (cached) return cached
    const response = await fetch(request)
    if (response.ok && response.type === 'basic' && /(?:javascript|text\/css|font\/woff2)/i.test(response.headers.get('content-type') || '') && !/private|no-store/i.test(response.headers.get('cache-control') || '')) {
      await cache.put(request,response.clone()).catch(()=>{})
      const keys = await cache.keys()
      for (const key of keys.slice(0,Math.max(0,keys.length-100))) await cache.delete(key)
    }
    return response
  })())
})