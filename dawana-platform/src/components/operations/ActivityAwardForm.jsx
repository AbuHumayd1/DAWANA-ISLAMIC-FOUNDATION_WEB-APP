import { useEffect, useRef, useState } from 'react'
import { getOperationsData } from '../../services/operationsApi'
import { submissionReference } from '../../services/houseScoring'
import { activityScoringPath, campToday, dailyAwardPayload, dailyAwardState } from '../../services/activityScoring'
import { checkInTime } from '../../services/checkIn'

const empty = () => ({ activity: '', date: campToday(), participants: [], house: '', note: '' })

export default function ActivityAwardForm({ edition, busy, onSave, mode = 'house', revision = 0 }) {
  const [options, setOptions] = useState(null), [error, setError] = useState(''), [values, setValues] = useState(empty)
  const [daily, setDaily] = useState(null), [refresh, setRefresh] = useState(0)
  const [memberSearch, setMemberSearch] = useState('')
  const reference = useRef(null)
  const dailyRef = useRef(null)
  const submitting = useRef(false)
  const path = activityScoringPath(edition)
  useEffect(() => {
    const controller = new AbortController()
    getOperationsData(path, { signal: controller.signal, cache: 'no-store' }).then(result => {
      if (controller.signal.aborted) return
      setOptions(result)
      setValues(current => ({ ...current, date: result.start_date > campToday() ? result.start_date : current.date < result.start_date ? result.start_date : current.date > result.end_date ? result.end_date : current.date }))
      dailyRef.current = result.daily
      setDaily(result.daily)
      setError('')
    }).catch(failure => { if (!controller.signal.aborted) { setError(failure.message); setOptions(null); setDaily(null) } })
    return () => controller.abort()
  }, [path, refresh, revision])
  // Small daily projection only; roster and ledger are not downloaded on each poll.
  // Abort on scope changes and never allow overlapping requests.
  useEffect(() => {
    if (!options?.ready || !options.storage_ready) return
    const controller = new AbortController()
    let pending = false, timer
    async function update() {
      if (controller.signal.aborted || pending || document.hidden) return
      pending = true
      try {
        const version = dailyRef.current?.date === values.date ? dailyRef.current.version : ''
        const data = await getOperationsData(path + '&summary=1&date=' + encodeURIComponent(values.date) + '&version=' + encodeURIComponent(version || ''), { signal: controller.signal, cache: 'no-store' })
        if (!controller.signal.aborted && !data.unchanged) { dailyRef.current = data; setDaily(data) }
      } catch (failure) {
        if (!controller.signal.aborted) {
          setError(failure.message)
          dailyRef.current = null
          setDaily(null)
          setOptions(null)
        }
      } finally { pending = false }
    }
    const visible = () => { if (!document.hidden) update() }
    update()
    timer = setInterval(update, 15000)
    window.addEventListener('focus', visible)
    document.addEventListener('visibilitychange', visible)
    return () => {
      controller.abort(); clearInterval(timer)
      window.removeEventListener('focus', visible)
      document.removeEventListener('visibilitychange', visible)
    }
  }, [path, values.date, options, revision])
  const individual = mode === 'individual'
  const activities = individual ? options?.individual || [] : options?.collective || []
  const rule = activities.find(row => row.code === values.activity)
  const beforeCamp = !!options && campToday() < options.start_date
  const afterCamp = !!options && campToday() > options.end_date
  const awards = daily?.date === values.date ? daily.awards : null
  const { taken, houseTaken } = dailyAwardState(awards || [], rule?.code)
  const memberMatches = options ? options.members.filter(row => {
    const query = memberSearch.trim().toLocaleLowerCase()
    return !query || [row.name, row.house_name, row.academic_class].some(value => String(value || '').toLocaleLowerCase().includes(query))
  }) : []
  const change = (key, value) => setValues(current => ({ ...current, [key]: value }))
  const selectActivity = code => setValues(current => ({ ...current, activity: code, participants: [], house: '' }))
  async function submit(event) {
    event.preventDefault()
    if (submitting.current || !awards) return
    setError('')
    try {
      const payload = dailyAwardPayload(values, rule, options.members, options.houses, awards)
      reference.current = submissionReference(reference.current, payload)
      submitting.current = true
      if (await onSave({ ...payload, request_id: reference.current.id })) {
        reference.current = null
        setValues(current => ({ ...current, participants: [], house: '', note: '' }))
        setMemberSearch('')
        setRefresh(current => current + 1)
      } else setRefresh(current => current + 1)
    } catch (failure) { setError(failure.message) }
    finally { submitting.current = false }
  }
  const selectedCount = values.participants.length
  return <section className="ops-panel activity-award-panel"><h2>{individual ? 'Individual activities' : 'House activities'}</h2>
    {error && <p role="alert" className="ops-error">{error} <button type="button" className="ops-button ops-button-secondary" onClick={() => setRefresh(current => current + 1)}>Retry</button></p>}
    {!options ? !error && <p role="status">Loading awards…</p> : !options.ready || !options.storage_ready ? <p role="status">{options.message || 'Activity scoring is awaiting its approved database setup.'}</p> : <>
      <form className="score-form" onSubmit={submit}><fieldset disabled={busy || beforeCamp}>
        <label className="score-wide">Award date<input type="date" required min={options.start_date} max={afterCamp ? options.end_date : campToday()} value={values.date} onChange={event => setValues(current => ({ ...current, date: event.target.value, participants: [], house: '' }))}/></label>
        <fieldset className="score-wide daily-award-categories"><legend>Choose an activity</legend>
          {activities.map(activity => {
            const awarded = !individual && awards?.some(row => row.activity === activity.code)
            return <label key={activity.code} className="daily-award-choice"><input type="radio" name="activity" required checked={values.activity === activity.code} onChange={() => selectActivity(activity.code)} disabled={!!awarded}/><span>{activity.name}{awarded && <small>Already awarded</small>}</span><strong>+{activity.points}</strong></label>
          })}
        </fieldset>
        {rule && individual && <div className="score-wide daily-award-recipients">
          <label>Choose a checked-in camper<input type="search" placeholder="Search name, house or class" value={memberSearch} onChange={event => setMemberSearch(event.target.value)}/></label>
          <p className="ops-small-note">{selectedCount} selected · Up to 50 campers</p>
          <div className="daily-award-member-list">{memberMatches.map(member => {
            const awarded = taken.has(member.id)
            const selected = values.participants.includes(member.id)
            return <label key={member.id} className="daily-award-choice"><input type="checkbox" checked={selected} disabled={awarded || (!selected && selectedCount >= 50)}
              onChange={() => change('participants', selected ? values.participants.filter(id => id !== member.id) : [...values.participants, member.id])}/>
              <span>{member.name}<small>{[member.house_name, member.academic_class].filter(Boolean).join(' · ')}{awarded ? ' · Awarded' : ''}</small></span></label>
          })}{!memberMatches.length && <p>No matching eligible campers.</p>}</div>
        </div>}
        {rule && !individual && <label className="score-wide">Choose house<select required value={values.house} onChange={event => change('house', event.target.value)} disabled={houseTaken}><option value="">Select house</option>{options.houses.map(house => <option key={house.id} value={house.id}>{house.name}</option>)}</select></label>}
        {rule && <><label className="score-wide">Remark (optional)<input maxLength={600} value={values.note} onChange={event => change('note', event.target.value)}/></label>
          <button className="ops-button ops-button-primary" disabled={beforeCamp || !options.ready || !options.storage_ready || !awards || (individual ? !selectedCount || values.participants.some(id => taken.has(id)) : !values.house || houseTaken)}>{busy ? 'Saving…' : 'Confirm award'}</button></>}
      </fieldset></form>
      <div className="daily-award-summary"><h3>Daily awards</h3><p className="ops-small-note">{values.date} · Updates automatically</p>
        {!awards ? <p role="status">Checking awards…</p> : activities.map(activity => {
          const rows = awards.filter(row => row.activity === activity.code)
          return <details key={activity.code} ><summary>{activity.name} <strong>{rows.length ? (individual ? rows.length + ' awarded' : 'Awarded') : 'Not awarded'}</strong></summary>
            {rows.map(row => <p key={row.id}><b>{row.name}</b>{individual ? ' · ' + row.house : ''} · +{row.points}<small>{row.staff} · {checkInTime(row.time)}</small></p>)}</details>
        })}
      </div>
    </>}
  </section>
}
