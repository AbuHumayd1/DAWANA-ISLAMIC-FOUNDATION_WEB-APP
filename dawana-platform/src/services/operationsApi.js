import { readApiResponse, readCsrfToken } from './apiResponse.js'
import { checkInPath } from './checkIn.js'
import { scoringPath } from './houseScoring.js'
import { reportingPath } from './reporting.js'

const apiBase = import.meta.env?.VITE_API_BASE_URL || '/api/v1'
const operationsBase = `${apiBase.replace(/\/$/, '')}/dic/operations`
let csrfToken
let competitionCsrfPrime = null
let csrfEpoch = 0
function clearCsrfToken() { csrfToken = undefined; competitionCsrfPrime = null; csrfEpoch++ }

// Memory only: emptied on sign-in, sign-out, any change and any refused request.
const pages = new Map()
let pageGeneration = 0
let checkInBootstrap = null
export const pageCacheGeneration = () => pageGeneration
export const recallPage = path => pages.get(path) || null
export function peekCheckInBootstrap(path) {
  if (checkInBootstrap && Date.now() - checkInBootstrap.at >= 15_000) checkInBootstrap = null
  return checkInBootstrap?.path === path ? checkInBootstrap.data : null
}
export function takeCheckInBootstrap(path) {
  const data = peekCheckInBootstrap(path)
  if (data) checkInBootstrap = null
  return data
}
export function rememberPage(path, data, generation = pageGeneration) {
  if (generation !== pageGeneration) return
  pages.delete(path)
  pages.set(path, data)
  if (pages.size > 30) pages.delete(pages.keys().next().value)
}
export const forgetPages = () => { pages.clear(); checkInBootstrap = null; pageGeneration += 1 }

export function getReportingExportUrl(values, format) {
  return operationsBase + reportingPath(values, format)
}

export function getAftercampReportUrl(edition, format = '') {
  if (!/^[1-9]\d*$/.test(String(edition)) || !['', 'docx', 'print'].includes(format)) {
    throw new Error('Choose a valid camp edition and report format.')
  }
  const params = new URLSearchParams({edition: String(edition)})
  if (format) params.set('export', format)
  return operationsBase + '/aftercamp-report/?' + params
}

export function getScoringPrintUrl(edition, report) {
  if (!['leaderboard', 'history'].includes(report)) throw new Error('Choose a scoring report.')
  return `${operationsBase}${scoringPath(edition)}&print=${report}`
}

export function getFeedbackExportUrl(edition, filters, format) {
  if (!/^[1-9]\d*$/.test(String(edition)) || !['csv','print'].includes(format)) throw new Error('Choose a valid feedback export.')
  const query=new URLSearchParams({ edition:String(edition), ...filters, export:format })
  return `${operationsBase}/feedback/?${query}`
}

export function getCheckInPrintUrl(edition, search = '') {
  return `${operationsBase}${checkInPath(edition, search)}&print=1`
}

async function request(path, options = {}) {
  const { notifySessionExpiry = true, ...fetchOptions } = options
  const method = (options.method || 'GET').toUpperCase()
  const headers = new Headers(options.headers || {})
  if (options.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json')
  }
  if (!['GET', 'HEAD', 'OPTIONS', 'TRACE'].includes(method)) {
    forgetPages()
    if (!csrfToken) {
      if (competitionCsrfPrime) await competitionCsrfPrime.catch(() => {})
      if (!csrfToken) await getCsrfToken()
    }
    headers.set('X-CSRFToken', csrfToken)
  }

  const response = await fetch(`${operationsBase}${path}`, {
    ...fetchOptions,
    method,
    headers,
    credentials: 'include',
  })
  if (!['GET', 'HEAD', 'OPTIONS', 'TRACE'].includes(method) || response.status === 401 || response.status === 403) forgetPages()
  if (response.status === 401 || response.status === 403) {
    clearCsrfToken()
    if (typeof window !== 'undefined') window.dispatchEvent(new Event('operations-private-cleared'))
  }
  options.signal?.throwIfAborted()
  if (!response.ok) {
    let error
    try { await readApiResponse(response) } catch (failure) { error = failure }
    options.signal?.throwIfAborted()
    const message = error.message
    if (notifySessionExpiry && (response.status === 401 || (response.status === 403 && /authentication credentials|CSRF/i.test(message)))) {
      window.dispatchEvent(new Event('operations-session-expired'))
    }
    throw error
  }
  return response
}

// Warm the current session's CSRF token in parallel with the initial host
// state read, not in the first click's critical path. If a click comes during
// warming, request() waits for the same GET; failure falls back to the normal
// fetch. Explicit refresh/sign-out invalidates any late warm-up response.
export function primeCompetitionCsrf(signal) {
  if (csrfToken) return Promise.resolve()
  if (competitionCsrfPrime) return competitionCsrfPrime
  const epoch = csrfEpoch
  const pending = fetch(`${operationsBase}/auth/csrf/`, {
    credentials: 'include', cache: 'no-store', signal,
  }).then(readCsrfToken).then(token => {
    if (epoch === csrfEpoch && !signal?.aborted && !csrfToken) csrfToken = token
  }).finally(() => {
    if (competitionCsrfPrime === pending) competitionCsrfPrime = null
  })
  competitionCsrfPrime = pending
  return pending
}

export async function getCsrfToken() {
  competitionCsrfPrime = null
  csrfEpoch++
  const response = await fetch(`${operationsBase}/auth/csrf/`, {
    credentials: 'include',
    cache: 'no-store',
  })
  csrfToken = await readCsrfToken(response)
  return csrfToken
}

export async function changeOperationsPassword(current_password, new_password, confirm_password) {
  await getCsrfToken()
  const apiRoot = apiBase.replace(/\/$/, '')
  const response = await fetch(`${apiRoot}/dic/staff/auth/password/change/`, {
    method: 'POST', credentials: 'include', cache: 'no-store',
    headers: { 'Content-Type': 'application/json', 'X-CSRFToken': csrfToken },
    body: JSON.stringify({ current_password, new_password, confirm_password }),
  })
  return readApiResponse(response)
}

export async function getOperationsUser({ checkIn, signal } = {}) {
  forgetPages()
  const generation = pageCacheGeneration()
  const query = checkIn ? '?bootstrap=check-in&' + checkIn.split('?')[1] : ''
  const options = { notifySessionExpiry: false, cache: 'no-store', signal }
  let payload
  try {
    payload = await readApiResponse(await request('/auth/me/' + query, options))
  } catch (error) {
    // A failing list must not prevent authentication of the rest of Operations.
    // Never retry a denied/aborted session as though it were a server failure.
    if (!checkIn || signal?.aborted || (error.status && error.status < 500)) throw error
    payload = await readApiResponse(await request('/auth/me/', options))
  }
  const { check_in_bootstrap: bootstrap, ...profile } = payload
  // Consume the bootstrap only once and only in the same session generation.
  // Older backends will simply return the profile, triggering the ordinary GET.
  if (checkIn && !signal?.aborted && generation === pageGeneration && profile.can_access_campsite && Array.isArray(bootstrap?.results)) {
    checkInBootstrap = { path: checkIn, data: bootstrap, at: Date.now() }
  }
  return profile
}

export async function signIn(username, password) {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event('operations-private-cleared'))
  await getCsrfToken()
  const response = await request('/auth/login/', {
    notifySessionExpiry: false,
    method: 'POST',
    body: JSON.stringify({ username, password }),
  })
  await getCsrfToken()
  return readApiResponse(response)
}

export async function signOut() {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event('operations-private-cleared'))
  await request('/auth/logout/', { method: 'POST' })
  clearCsrfToken()
}

export async function getOperationsData(path, options = {}) {
  const response = await request(path, options)
  return readApiResponse(response)
}

export async function postOperationsData(path, body, options = {}) {
  // High-frequency competition commands can reuse the current authenticated session's
  // CSRF token. A missing token is still fetched by request(), and a rejected
  // token is discarded. Never replay a potentially committed mutation.
  const { reuseCsrf = false, ...requestOptions } = options
  if (!reuseCsrf) await getCsrfToken()
  try {
    const response = await request(path, { ...requestOptions, method: 'POST', body: JSON.stringify(body) })
    return readApiResponse(response)
  } catch (error) {
    if (error.status === 401 || error.status === 403) clearCsrfToken()
    throw error
  }
}

export async function downloadIDBatch(enrollmentIds) {
  const response = await request('/id-printing/export/', {
    method: 'POST', body: JSON.stringify({ enrollment_ids: enrollmentIds }),
  })
  const blob = await response.blob()
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = response.headers.get('Content-Disposition')?.match(/filename="([^"]+)"/)?.[1] || 'dic-id-cards.pdf'
  document.body.append(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export async function downloadOperationsReport({ report, format, filters = {} }) {
  const params = new URLSearchParams({ report, format, ...filters })
  const response = await request(`/reports/download/?${params}`)
  const blob = await response.blob()
  const disposition = response.headers.get('Content-Disposition') || ''
  const filename = disposition.match(/filename="([^"]+)"/)?.[1] || `dic-${report}.${format}`
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.append(link)
  link.click()
  link.remove()
  URL.revokeObjectURL(url)
}
