export function checkInPath(edition = '', search = '', page = 1, view = 'active') {
  if (edition && !/^[1-9]\d*$/.test(String(edition))) throw new Error('Choose a valid camp edition.')
  if (!Number.isInteger(page) || page < 1) throw new Error('Choose a valid page.')
  if (search.length > 200) throw new Error('Search must be 200 characters or fewer.')
  if (!['active', 'history'].includes(view)) throw new Error('Choose active or history.')
  const query = new URLSearchParams({ page: String(page) })
  if (view !== 'active') query.set('view', view)
  if (edition) query.set('edition', edition)
  if (search.trim()) query.set('search', search.trim())
  return `/check-in/?${query}`
}

export function checkInTime(value) {
  return value ? new Intl.DateTimeFormat('en-NG', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Africa/Lagos' }).format(new Date(value)) : ''
}

// Patch only the selected row from the confirmed server response. Totals
// describe the entire edition, not the filtered/paginated results.
export function applyConfirmedCheckIn(data, participantId, checkIn) {
  const row = data.results.find(item => item.participant_id === participantId)
  if (!row || row.check_in) return data
  const totals = data.totals ? {
    ...data.totals,
    checked_in: data.totals.checked_in + 1,
    not_yet_arrived: Math.max(0, data.totals.not_yet_arrived - 1),
  } : data.totals
  return { ...data, totals, results: data.results.map(item =>
    item === row ? { ...item, check_in: checkIn } : item) }
}

// Only a direct visit to this route may request a check-in bootstrap.
export function initialCheckInPath(pathname, params) {
  if (pathname.replace(/\/$/, '') !== '/dic/operations/check-in') return null
  const query = new URLSearchParams(params)
  const view = query.get('view') || 'active'
  try {
    return checkInPath(view === 'history' ? query.get('edition') || '' : '', query.get('search') || '', Number(query.get('page') || 1), view)
  } catch { return null }
}
