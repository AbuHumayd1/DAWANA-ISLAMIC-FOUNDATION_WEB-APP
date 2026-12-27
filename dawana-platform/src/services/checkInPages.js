// Short-lived, component-local snapshots. Never persisted to browser storage.
// The Operations session generation invalidates all cached and in-flight reads
// after logout, permission denial, mutation or tab blur.
export function createCheckInPageReader(fetchPage, getGeneration, now = Date.now) {
  const ttl = 15_000
  const pages = new Map()
  let generation = getGeneration(), pending = null
  const cancel = () => { pending?.controller.abort(); pending = null }
  const clear = () => { cancel(); pages.clear(); generation = getGeneration() }
  function sync() { if (generation !== getGeneration()) clear() }
  function peek(path) {
    sync()
    const entry = pages.get(path)
    if (!entry || now() - entry.at >= ttl) { pages.delete(path); return null }
    return entry.data
  }
  function read(path) {
    const cached = peek(path)
    if (cached) return Promise.resolve(cached)
    if (pending?.path === path) return pending.promise
    cancel()
    const controller = new AbortController(), epoch = generation
    const request = { path, controller, promise: null }
    pending = request
    request.promise = fetchPage(path, { signal: controller.signal, cache: 'no-store' }).then(data => {
      controller.signal.throwIfAborted()
      if (epoch !== getGeneration()) throw new DOMException('Session data changed', 'AbortError')
      pages.delete(path)
      pages.set(path, { data, at: now() })
      if (pages.size > 3) pages.delete(pages.keys().next().value)
      return data
    }).finally(() => { if (pending === request) pending = null })
    return request.promise
  }
  return { peek, read, clear, cancel }
}

// Preserve the visible page only when moving within the same exact scope.
// A history/edition/search change must never retain unrelated participant rows.
export function sameCheckInScope(a, b) {
  if (!a || !b) return false
  const scope = path => { const query = new URLSearchParams(path.split('?')[1]); query.delete('page'); query.sort(); return query.toString() }
  return scope(a) === scope(b)
}
