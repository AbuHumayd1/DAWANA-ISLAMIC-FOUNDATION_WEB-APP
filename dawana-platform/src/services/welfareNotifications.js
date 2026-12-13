import { useEffect, useState } from 'react'
import { participantRequest } from './participantApi.js'
import { getOperationsData } from './operationsApi.js'
import { participantSessionClosed, subscribeParticipantSessionClosed } from './participantSession.js'

const seen = new Map()
const eventName = 'dic-welfare-notifications-changed'
const keyFor = item => 'dic.welfare.seen.v1.' + String(item)
export function seenReplies(item) {
  if (!seen.has(item)) {
    let ids = []
    try { const value = JSON.parse(window.localStorage.getItem(keyFor(item)) || '[]'); if (Array.isArray(value)) ids = value.filter(id => typeof id === 'string') } catch {}
    seen.set(item, new Set(ids))
  }
  return seen.get(item)
}
export function markRepliesRead(item, ids) {
  if (!item || participantSessionClosed()) return
  const values = seenReplies(item)
  let changed = false
  for (const id of ids) if (typeof id === 'string' && !values.has(id)) { values.add(id); changed = true }
  if (!changed) return
  // Store only opaque receipt IDs, never messages, names, or session credentials.
  try { window.localStorage.setItem(keyFor(item), JSON.stringify([...values])) } catch {}
  window.dispatchEvent(new Event(eventName))
}
export function unreadReplyCount(ids, read) {
  return [...new Set(ids)].filter(id => !read.has(id)).length
}
function usePolling(enabled, scope, fetchCount, { participant = false } = {}) {
  const [state,setState] = useState(null)
  useEffect(() => {
    if (!enabled) return
    let closed = false, controller, timer
    const clear = () => { closed = true; controller?.abort(); clearTimeout(timer); setState(null) }
    const refresh = async () => {
      if (closed || document.hidden || (participant && participantSessionClosed())) return
      controller?.abort()
      const request = new AbortController()
      controller = request
      try {
        const count = await fetchCount(request.signal)
        if (!closed && !request.signal.aborted) setState({scope,count})
      } catch (error) {
        if (!closed && !request.signal.aborted && [401,403].includes(error.status || error.statusCode)) setState(null)
      } finally {
        if (!closed && controller === request) { clearTimeout(timer); timer = setTimeout(refresh,30000) }
      }
    }
    const visible = () => { if (!document.hidden) refresh() }
    const changed = () => refresh()
    const storage = event => { if (event.key?.startsWith('dic.welfare.seen.v1.')) { seen.clear(); refresh() } }
    const unsubscribe = participant ? subscribeParticipantSessionClosed(clear) : () => {}
    if (participant) window.addEventListener('participant-session-expired',clear)
    window.addEventListener(eventName,changed)
    window.addEventListener('storage',storage)
    document.addEventListener('visibilitychange',visible)
    refresh()
    return () => { closed=true; controller?.abort(); clearTimeout(timer); unsubscribe(); window.removeEventListener('participant-session-expired',clear); window.removeEventListener(eventName,changed); window.removeEventListener('storage',storage); document.removeEventListener('visibilitychange',visible) }
  },[enabled,scope,participant])
  return enabled && state?.scope === scope ? state.count : 0
}
export function useCamperReplyCount(item) {
  return usePolling(Boolean(item),item,async signal => {
    const data = await participantRequest('/welfare/notifications/?item_id='+encodeURIComponent(item),undefined,{signal})
    return unreadReplyCount(data.reply_ids || [],seenReplies(item))
  },{participant:true})
}
export function useNewComplaintCount(user) {
  const enabled = Boolean(user?.can_access_campsite && user?.permissions?.welfare)
  return usePolling(enabled,user,async signal => {
    const data = await getOperationsData('/welfare/notifications/',{signal})
    return Number(data.new_count) || 0
  })
}
export function refreshWelfareNotifications() { window.dispatchEvent(new Event(eventName)) }
