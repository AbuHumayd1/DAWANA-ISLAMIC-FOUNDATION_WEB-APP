export function activityScoringPath(edition) {
  if (!/^[1-9]\d*$/.test(String(edition))) throw new Error('Choose a camp edition.')
  return `/scoring/activities/?edition=${edition}`
}

export function camperScoringPath(item, page = 1) {
  if (!/^[1-9]\d*$/.test(String(item)) || !Number.isInteger(page) || page < 1) throw new Error('Choose a camper and history page.')
  return `/scoring/?item=${item}&page=${page}`
}

export function campToday(now = new Date()) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Lagos', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now).map(part => [part.type, part.value]))
  return `${parts.year}-${parts.month}-${parts.day}`
}

export function activityPayload(values, rule, members, houses) {
  if (!rule || !values.date || !values.verified) throw new Error('Choose an activity and date, and verify completion.')
  const payload = { activity: rule.code, date: values.date, slot: values.slot || '', verified: true, note: values.note.trim() }
  if (rule.kind === 'individual') {
    if (!members.some(row => row.id === values.participant)) throw new Error('Choose an eligible camper.')
    payload.participant = values.participant
    if (rule.code === 'MIL05') payload.reading_target = values.reading_target.trim()
  } else {
    if (!houses.some(row => row.id === Number(values.house))) throw new Error('Choose a house.')
    payload.house = Number(values.house)
    const roster = members.filter(row => row.house === payload.house)
    const participation = ['participation', 'prayer_target'].includes(rule.mode)
    payload.exemptions = participation ? roster.filter(row => values.exemptions[row.id] !== undefined).map(row => ({ participant: row.id, reason: values.exemptions[row.id].trim() })) : []
    if (payload.exemptions.some(row => !row.reason)) throw new Error('Document each approved exemption.')
    payload.attendees = !participation || rule.mode === 'prayer_target' ? [] : roster.filter(row => values.attendees.includes(row.id) && values.exemptions[row.id] === undefined).map(row => row.id)
    if (['inspection', 'competition'].includes(rule.mode)) {
      payload.results = houses.filter(row => values.marks[row.id] !== undefined && values.marks[row.id] !== '').map(row => ({ house: row.id, marks: values.marks[row.id] }))
      if (!payload.results.length) throw new Error('Record the verified official assessment marks.')
    }
  }
  return payload
}

export function participationPreview(members, attendees, exemptions) {
  const eligible = new Set(members.map(row => row.id))
  const excluded = new Set(Object.keys(exemptions).filter(id => eligible.has(id)))
  const numerator = new Set(attendees.filter(id => eligible.has(id) && !excluded.has(id))).size
  const denominator = eligible.size - excluded.size
  return { numerator, denominator, percentage: denominator ? numerator * 100 / denominator : null }
}

// The UI projects active claims only; the authoritative edition mutex still
// decides each award and protects against stale screens and concurrent officials.
export function dailyAwardState(awards, activity) {
  const rows = awards.filter(row => row.activity === activity)
  return { taken: new Set(rows.map(row => row.participant).filter(Boolean)), houseTaken: rows.some(row => row.kind === 'collective') }
}

export function dailyAwardPayload(values, rule, members, houses, awards) {
  if (!rule || rule.mode !== 'daily_award' || !values.date) throw new Error('Choose an activity and date.')
  const { taken, houseTaken } = dailyAwardState(awards, rule.code)
  const payload = { activity: rule.code, date: values.date, verified: true, note: values.note.trim() }
  if (rule.kind === 'individual') {
    const people = [...new Set(values.participants)].sort()
    if (!people.length || people.length !== values.participants.length || people.length > 50 || people.some(id => taken.has(id) || !members.some(row => row.id === id))) throw new Error('Choose distinct eligible campers who have not received this award.')
    if (people.length === 1) payload.participant = people[0]
    else payload.participants = people
  } else {
    if (houseTaken || !houses.some(row => row.id === Number(values.house))) throw new Error('Choose an eligible house for an unawarded activity.')
    payload.house = Number(values.house)
  }
  return payload
}

// Roster order is stable and local to the selected house. UUIDs, not names,
// identify campers even when two have the same name.
export function individualHouseRoster(members, house) {
  return members.filter(row => row.house === Number(house)).sort((a, b) =>
    a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
}

export function individualAwardPayload(values, activities, members, houses) {
  if (!values.date || !houses.some(row => row.id === Number(values.house))) throw new Error('Choose a house and date.')
  if (!individualHouseRoster(members, values.house).some(row => row.id === values.participant)) throw new Error('Choose a camper in this house.')
  const selected = [...new Set(values.activities)].sort()
  if (!selected.length || selected.length !== values.activities.length || selected.length > 4 ||
      selected.some(code => !activities.some(rule => rule.code === code && rule.kind === 'individual' && rule.mode === 'daily_award'))) {
    throw new Error('Choose the activities that apply.')
  }
  return { activities: selected, participant: values.participant, house: Number(values.house), date: values.date, verified: true, note: values.note.trim() }
}
