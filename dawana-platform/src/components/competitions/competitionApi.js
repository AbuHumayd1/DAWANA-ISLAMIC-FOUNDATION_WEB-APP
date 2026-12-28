import { getOperationsData, postOperationsData } from '../../services/operationsApi.js'
import { readApiResponse } from '../../services/apiResponse.js'

const root = (import.meta.env?.VITE_API_BASE_URL || '/api/v1').replace(/\/$/, '')
const path = '/competitions'
export const getOfficial = (suffix, options) => getOperationsData(path + suffix, options)
export const postOfficial = (suffix, body, options) => postOperationsData(path + suffix, body, options)
export async function publicGame(suffix, token, body, signal) {
  const response = await fetch(root + '/dic/competitions' + suffix, {
    method: body ? 'POST' : 'GET',
    headers: { ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
    credentials: 'omit', cache: 'no-store', signal,
    ...(body ? { body: JSON.stringify(body) } : {}),
  })
  return readApiResponse(response)
}
export const eventPath = id => '/events/' + id + '/'
export function gameLink(id, token, projector = false) {
  return new URL('/dic/competition/' + (projector ? 'projector/' : 'play/') + id + '#' + token, window.location.origin).href
}
export function hifzParticipantLink(id,token) {
  return new URL('/dic/competition/participant/'+id+'#'+token, window.location.origin).href
}
export function joinLink(pin) {
  return new URL('/dic/competition/join?pin=' + encodeURIComponent(pin), window.location.origin).href
}

export function sharedJudgeLink(id, token) {
  return new URL('/dic/competition/judges/' + id + '#join=' + encodeURIComponent(token), window.location.origin).href
}
export function hifzReportUrl(id, edition, format, category='') {
  return root + '/dic/operations/competitions/events/' + id + '/results/?' +
    new URLSearchParams({edition, export:format, category})
}

export function judgeInviteLink(id, token) {
  return new URL('/dic/competition/judges/' + id + '#token=' + encodeURIComponent(token), window.location.origin).href
}

export function readJudgeInvite(id) {
  const params = new URLSearchParams(window.location.hash.slice(1))
  const key = 'dic-judge-invite:' + id
  if (params.has('token')) {
    const value = params.get('token')
    try {
      sessionStorage.setItem(key, value)
      window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search)
    } catch { /* Retain the fragment so browsers that block storage can still refresh. */ }
    return value
  }
  try { return sessionStorage.getItem(key) } catch { return null }
}

export function clearJudgeInvite(id) {
  try { sessionStorage.removeItem('dic-judge-invite:' + id) } catch { /* Storage may be unavailable. */ }
  if (new URLSearchParams(window.location.hash.slice(1)).has('token')) {
    window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search)
  }
}

let judgeCsrf
export async function judgeRequest(suffix, body, signal, invite) {
  if (invite) return publicGame('/judges/' + suffix, invite, body, signal)
  const endpoint = root + '/dic/competitions/judges/'
  const options = {credentials:'include', cache:'no-store', signal}
  if (body && !judgeCsrf) {
    const response = await fetch(endpoint+'csrf/', options)
    judgeCsrf = (await readApiResponse(response)).csrfToken
  }
  const response = await fetch(endpoint+suffix, {
    ...options,
    ...(body && {method:'POST',headers:{'Content-Type':'application/json','X-CSRFToken':judgeCsrf},
      body:JSON.stringify(body)}),
  })
  if (suffix.endsWith('login/') || suffix==='logout/' || response.status===403) judgeCsrf = null
  if (response.status===204) return null
  return readApiResponse(response)
}

// One cache per polling effect (event, scope and invitation). A network error
// invalidates the cache so that reconnection always obtains a full snapshot.
// POSTs are still sent immediately and reconciled by existing version guards.
export function createStatePoll(get) {
  let previous = null
  return async function poll(path) {
    const revision = previous?.sync_revision || 'full'
    try {
      const query = 'sync=' + encodeURIComponent(revision) + (previous?.tracking_base ?
        '&tracking_base=' + encodeURIComponent(previous.tracking_base) : '')
      const next = await get(path + (path.includes('?') ? '&' : '?') + query)
      if (next.unchanged === true) {
        if (!previous || next.sync_revision !== previous.sync_revision || !Number.isFinite(next.server_time) ||
            (Number.isFinite(previous.version) && (!Number.isFinite(next.version) || next.version < previous.version))) {
          throw new Error('Competition state changed. Reconnecting.')
        }
        previous = {...previous, server_time: next.server_time,
          ...('version' in next ? {version: next.version} : {})}
      } else if(next.tracking_only===true){
        if(!previous?.tracking_base||next.tracking_base!==previous.tracking_base||
           !next.sync_revision||!next.tracking||!Number.isFinite(next.server_time)||
           !Number.isFinite(next.version)||next.version<previous.version){
          throw new Error('Competition tracking changed. Reconnecting.')
        }
        previous={...previous,tracking:next.tracking,server_time:next.server_time,
          version:next.version,sync_revision:next.sync_revision}
      } else previous = next
      return previous
    } catch (failure) {
      previous = null
      throw failure
    }
  }
}

// Never slow active timed/recitation rounds. Hidden waiting/finished screens
// need fewer polls and immediately resume when visible.
export function competitionPollDelay(delay, game) {
  return typeof document !== 'undefined' && document.hidden &&
    ['ready','lobby','finished','draft'].includes(game?.phase)
    ? Math.max(delay, 4000) : delay
}
