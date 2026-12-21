import { getOperationsData, postOperationsData } from '../../services/operationsApi.js'
import { readApiResponse } from '../../services/apiResponse.js'

const root = (import.meta.env?.VITE_API_BASE_URL || '/api/v1').replace(/\/$/, '')
const path = '/competitions'
export const getOfficial = (suffix, options) => getOperationsData(path + suffix, options)
export const postOfficial = (suffix, body) => postOperationsData(path + suffix, body)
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

let judgeCsrf
export async function judgeRequest(suffix, body, signal) {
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
