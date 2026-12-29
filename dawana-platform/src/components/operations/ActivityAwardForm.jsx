import { useEffect, useRef, useState } from 'react'
import { getOperationsData } from '../../services/operationsApi'
import { submissionReference } from '../../services/houseScoring'
import { activityScoringPath, campToday, dailyAwardPayload, dailyAwardState, activityPayload, individualHouseRoster, individualAwardPayload } from '../../services/activityScoring'
import { checkInTime } from '../../services/checkIn'

const empty = () => ({ activity: '', date: campToday(), participants: [], house: '', note: '', participant: '', activities: [] })

export default function ActivityAwardForm({ edition, busy, onSave, mode = 'house', revision = 0 }) {
  const [options, setOptions] = useState(null), [error, setError] = useState(''), [values, setValues] = useState(empty)
  const [daily, setDaily] = useState(null), [refresh, setRefresh] = useState(0)
  const [feedback, setFeedback] = useState('')
  const reference = useRef(null)
  const rosterRef = useRef(null)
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
    if (!options?.ready || !options.storage_ready || busy) return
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
  }, [path, values.date, options, revision, busy])
  const individual = mode === 'individual'
  const activities = individual ? options?.individual || [] : options?.collective || []
  const rule = activities.find(row => row.code === values.activity)
  const beforeCamp = !!options && campToday() < options.start_date
  const afterCamp = !!options && campToday() > options.end_date
  const awards = daily?.date === values.date ? daily.awards : null
  const { houseTaken } = dailyAwardState(awards || [], rule?.code)
  const roster = individualHouseRoster(options?.members || [], values.house)
  const camper = roster.find(row => row.id === values.participant)
  useEffect(() => {
    const list = rosterRef.current
    const selected = list?.querySelector('[aria-pressed="true"]')
    if (!selected) return
    const bounds = list.getBoundingClientRect(), item = selected.getBoundingClientRect()
    if (item.bottom > bounds.bottom) list.scrollTop += item.bottom - bounds.bottom
    else if (item.top < bounds.top) list.scrollTop -= bounds.top - item.top
  }, [values.participant, values.house])
  const recorded = new Set((awards || []).filter(row => row.participant === values.participant).map(row => row.activity))
  const selectedPoints = activities.filter(row => values.activities.includes(row.code)).reduce((total, row) => total + row.points, 0)
  const change = (key, value) => setValues(current => ({ ...current, [key]: value }))
  const selectActivity = code => setValues(current => ({ ...current, activity: code, participants: [], house: '' }))
  function selectCamper(id) {
    reference.current = null
    setValues(current => ({ ...current, participant: id, activities: [], note: '' }))
    setFeedback('')
  }
  function chooseHouse(house) {
    reference.current = null
    setValues(current => ({ ...current, house, participant: '', activities: [], note: '' }))
    setFeedback('')
  }
  function nextCamper() {
    const index = roster.findIndex(row => row.id === values.participant)
    selectCamper(roster[index + 1]?.id || '')
  }
  async function submit(event) {
    event.preventDefault()
    if (submitting.current || !awards) return
    setError(''); setFeedback('')
    try {
      const payload = individual
        ? individualAwardPayload(values, activities, options.members, options.houses)
        : dailyAwardPayload(values, rule, options.members, options.houses, awards)
      // Permit an exact retry if a response was lost, but never intentionally
      // post already-awarded categories under a new request reference.
      if (individual && payload.activities.some(code => recorded.has(code)) &&
          reference.current?.signature !== JSON.stringify(payload)) throw new Error('Some selected activities were already awarded. Uncheck them and try again.')
      reference.current = submissionReference(reference.current, payload)
      submitting.current = true
      const result = await onSave({ ...payload, request_id: reference.current.id })
      if (result) {
        reference.current = null
        if (individual) {
          if (result.daily) { dailyRef.current = result.daily; setDaily(result.daily) }
          const next = roster[roster.findIndex(row => row.id === values.participant) + 1]
          setFeedback(`${camper.name}: ${result.created ? selectedPoints + ' points recorded.' : 'Submission already saved.'}${next ? '' : ' End of house list.'}`)
          setValues(current => ({ ...current, participant: next?.id || '', activities: [], note: '' }))
        } else {
          setFeedback('House award recorded.')
          setValues(current => ({ ...current, participants: [], house: '', note: '' }))
          setRefresh(current => current + 1)
        }
      } else setRefresh(current => current + 1)
    } catch (failure) { setFeedback(failure.message); setRefresh(current => current + 1) }
    finally { submitting.current = false }
  }
  return <section className="ops-panel activity-award-panel"><h2>{individual ? 'Individual activities' : 'House activities'}</h2>
    {error && <p role="alert" className="ops-error">{error} <button type="button" className="ops-button ops-button-secondary" onClick={() => setRefresh(current => current + 1)}>Retry</button></p>}
    {!options ? !error && <p role="status">Loading awards…</p> : !options.ready || !options.storage_ready ? <p role="status">{options.message || 'Activity scoring is awaiting its approved database setup.'}</p> : <>
      <form className="score-form" onSubmit={submit}><fieldset disabled={busy || beforeCamp}>
        <label className="score-wide">Award date<input type="date" required min={options.start_date} max={afterCamp ? options.end_date : campToday()} value={values.date} onChange={event => setValues(current => ({ ...current, date: event.target.value, participants: [], house: individual ? current.house : '', participant: '', activities: [], note: '' }))}/></label>
        {individual ? <>
          <label className="score-wide">House<select required value={values.house} onChange={event => chooseHouse(event.target.value)}>
            <option value="">Choose house</option>{options.houses.map(house => <option key={house.id} value={house.id}>{house.name}</option>)}
          </select></label>
          {values.house && <div className="score-wide individual-award-workspace">
            <div className="individual-award-roster">
              <h3>Choose a checked-in camper <small>{roster.length}</small></h3>
              <div className="daily-award-member-list" ref={rosterRef}>{roster.map(member => {
                const count = new Set((awards || []).filter(row => row.participant === member.id && activities.some(activity => activity.code === row.activity)).map(row => row.activity)).size
                return <button type="button" key={member.id} className="individual-award-member" aria-pressed={values.participant === member.id} onClick={() => selectCamper(member.id)}>
                  <span>{member.name}<small>{member.academic_class}</small></span><strong>{count}/{activities.length}</strong>
                </button>
              })}{!roster.length && <p>No eligible campers in this house.</p>}</div>
            </div>
            {camper && <div className="individual-award-selection">
              <h3>{camper.name}</h3>
              <fieldset className="daily-award-categories"><legend>Select all activities that apply</legend>
                {activities.map(activity => {
                  const selected = values.activities.includes(activity.code), awarded = recorded.has(activity.code)
                  return <label key={activity.code} className="daily-award-choice">
                    <input type="checkbox" checked={selected || awarded} disabled={!awards || (awarded && !selected)}
                      onChange={() => change('activities', selected ? values.activities.filter(code => code !== activity.code) : [...values.activities, activity.code])}/>
                    <span>{activity.name}{awarded && <small>Already recorded</small>}</span><strong>+{activity.points}</strong>
                  </label>
                })}
              </fieldset>
              <details className="individual-award-note"><summary>Add remark (optional)</summary><input aria-label="Remark" maxLength={600} value={values.note} onChange={event => change('note', event.target.value)}/></details>
              <div className="individual-award-actions">
                <button className="ops-button ops-button-primary" disabled={beforeCamp || !options.ready || !options.storage_ready || !awards || !values.activities.length}>
                  {busy ? 'Saving…' : `Save +${selectedPoints} & next`}
                </button>
                <button type="button" className="ops-button ops-button-secondary" disabled={!!values.activities.length} onClick={nextCamper}>Skip camper</button>
              </div>
            </div>}
          </div>}
        </> : <>
          <fieldset className="score-wide daily-award-categories"><legend>Choose an activity</legend>
            {activities.map(activity => {
              const awarded = awards?.some(row => row.activity === activity.code)
              return <label key={activity.code} className="daily-award-choice"><input type="radio" name="activity" required checked={values.activity === activity.code} onChange={() => selectActivity(activity.code)} disabled={!!awarded}/><span>{activity.name}{awarded && <small>Already awarded</small>}</span><strong>+{activity.points}</strong></label>
            })}
          </fieldset>
          {rule && <><label className="score-wide">Choose house<select required value={values.house} onChange={event => change('house', event.target.value)} disabled={houseTaken}><option value="">Select house</option>{options.houses.map(house => <option key={house.id} value={house.id}>{house.name}</option>)}</select></label>
            <label className="score-wide">Remark (optional)<input maxLength={600} value={values.note} onChange={event => change('note', event.target.value)}/></label>
            <button className="ops-button ops-button-primary" disabled={beforeCamp || !options.ready || !options.storage_ready || !awards || !values.house || houseTaken}>{busy ? 'Saving…' : 'Confirm award'}</button></>}
        </>}
      </fieldset></form>
      <p role="status" aria-live="polite">{feedback}</p>
      <div className="daily-award-summary"><h3>Daily awards</h3><p className="ops-small-note">{values.date} · Updates automatically</p>
        {!awards ? <p role="status">Checking awards…</p> : activities.map(activity => {
          const rows = awards.filter(row => row.activity === activity.code)
          return <details key={activity.code} ><summary>{activity.name} <strong>{rows.length ? (individual ? rows.length + ' awarded' : 'Awarded') : 'Not awarded'}</strong></summary>
            {rows.map(row => <p key={row.id}><b>{row.name}</b>{individual ? ' · ' + row.house : ''} · +{row.points}<small>{row.staff} · {checkInTime(row.time)}</small></p>)}</details>
        })}
      </div>
      {!individual && !!options.competition_awards?.length && <CompetitionResultAward options={options} date={values.date} busy={busy || beforeCamp} onSave={onSave}/>}
    </>}
  </section>
}

// Keep the existing manually assessed competition-result lane separate from
// the eight observable routine awards. No extra routine monitoring is required.
function CompetitionResultAward({options, date, busy, onSave}) {
  const [values, setValues] = useState({activity:'', house:'', slot:'', note:'', marks:{}, verified:false, exemptions:{}, attendees:[], reading_target:''})
  const [message, setMessage] = useState('')
  const reference = useRef(null)
  const submitting = useRef(false)
  const change = (key, value) => setValues(current => ({...current, [key]:value}))
  const rule = options.competition_awards.find(row => row.code === values.activity)
  async function submit(event) {
    event.preventDefault()
    if (submitting.current) return
    setMessage('')
    try {
      const payload = activityPayload({...values, date}, rule, options.members, options.houses)
      reference.current = submissionReference(reference.current, payload)
      submitting.current = true
      if (await onSave({...payload, request_id:reference.current.id})) {
        reference.current = null
        setMessage('Competition points recorded.')
        setValues(current => ({...current, house:'', verified:false}))
      }
    } catch (error) { setMessage(error.message) }
    finally { submitting.current = false }
  }
  return <details className="ops-help"><summary>Verified competition results</summary>
    <p>Separate from daily activities. Record official assessment results only.</p>
    <form className="score-form" onSubmit={submit}><fieldset disabled={busy}>
      <label>Competition<select required value={values.activity} onChange={event => change('activity',event.target.value)}><option value="">Select competition</option>{options.competition_awards.map(row => <option key={row.code} value={row.code}>{row.name} (+{row.points})</option>)}</select></label>
      <label>Winning house<select required value={values.house} onChange={event => change('house',event.target.value)}><option value="">Select house</option>{options.houses.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}</select></label>
      {rule && <>
        <label>Official result reference<input required maxLength={80} pattern="[a-z0-9][a-z0-9_-]{0,79}" value={values.slot} onChange={event => change('slot',event.target.value)} /></label>
        <label>Verification note<input required maxLength={600} value={values.note} onChange={event => change('note',event.target.value)} /></label>
        <div className="score-wide"><p>Enter participating houses' official marks. Tied winners receive the approved points.</p>{options.houses.map(row => <label key={row.id}>{row.name}<input type="number" step="0.01" min="0" max="99999999.99" value={values.marks[row.id] ?? ''} onChange={event => change('marks',{...values.marks,[row.id]:event.target.value})}/></label>)}</div>
        <label className="score-wide activity-check"><input type="checkbox" required checked={values.verified} onChange={event=>change('verified',event.target.checked)}/>I verified the official result.</label>
        <button className="ops-button ops-button-primary">Confirm competition award</button>
      </>}
    </fieldset></form><p role="status" aria-live="polite">{message}</p>
  </details>
}
