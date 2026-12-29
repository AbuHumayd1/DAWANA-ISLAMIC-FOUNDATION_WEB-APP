import './HouseCup.css'
import LiveCampPresentation from '../components/operations/LiveCampPresentation'
import { useEffect, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { getOperationsData, postOperationsData, getScoringPrintUrl } from '../services/operationsApi'
import { scoringPath, scorePayload, submissionReference } from '../services/houseScoring'
import { checkInTime } from '../services/checkIn'
import ActivityAwardForm from '../components/operations/ActivityAwardForm'
import { activityScoringPath } from '../services/activityScoring'

export function HouseCup({rows}) {
 const leaders=rows.filter(row=>row.rank<=3)
 if(!leaders.length)return null
 return <section className="house-cup" aria-label="House Cup leaders"><div className="house-cup-heading"><div><span>THE HOUSE CUP</span><h2>Championship standings</h2></div></div><div className="house-cup-podium">{leaders.map(row=><article className={'house-cup-place house-cup-place--'+row.rank} key={row.house_id}><span>Rank {row.rank}</span><strong>{row.name}</strong><b>{row.net}</b><small>points</small></article>)}</div><p>Equal scores share ranks. The official combined leaderboard below includes every configured house.</p></section>
}
export function CombinedLeaderboard({ rows }) {
  return <><p className="score-caption">Combined house leaderboard — male and female houses</p>
    <div className="ops-table-wrap score-table-scroll" role="region" aria-label="Combined house leaderboard" tabIndex={0}><table className="ops-table score-leaderboard" aria-label="Combined house leaderboard">
    <colgroup><col className="score-rank-column" /><col /><col className="score-number-column" /><col className="score-number-column" /><col className="score-number-column" /></colgroup>
    <thead><tr><th scope="col">Rank</th><th scope="col">House</th><th scope="col" className="score-detail-column">Awarded</th><th scope="col" className="score-detail-column">Deducted</th><th scope="col">Net score</th></tr></thead>
    <tbody>{rows.map(row => <tr key={row.house_id}><td>{row.rank}</td><td><span className="score-house">{row.colour && <span className="score-swatch" style={{ backgroundColor: row.colour }} aria-hidden="true" />}<span>{row.name}</span></span>{!row.colour && <small className="score-colour-note">Colour not configured</small>}</td><td className="score-detail-column">{row.awarded}</td><td className="score-detail-column">{row.deducted}</td><td><strong>{row.net}</strong></td></tr>)}</tbody>
  </table></div>{!rows.length && <p>No participant houses configured for this edition. Ask an administrator to review the existing house setup.</p>}</>
}

export function ScoreHistory({ rows, canCorrect, busy, onReverse }) {
  return <div className="score-history">{rows.map(row => <article key={row.id} className="score-history-entry">
    <div><h3>#{row.id} · {row.house}</h3><p><strong>{row.entry_type === 'award' ? 'Award' : 'Deduction'}: {row.points}</strong> · {row.activity}</p>
      <p>{row.staff} · {checkInTime(row.time)}</p>{row.note && <p>{row.note}</p>}
      {row.reverses && <p>Correction: reverses entry #{row.reverses}.</p>}{row.reversed_by && <p>Reversed by entry #{row.reversed_by}. Original entry retained.</p>}</div>
    {canCorrect && !row.reverses && !row.reversed_by && <button type="button" className="ops-button ops-button-secondary" disabled={busy} onClick={() => onReverse(row)}>Reverse entry</button>}
  </article>)}{!rows.length && <p>No scoring entries yet. Every configured house starts at zero.</p>}</div>
}

function ScoreEntryForm({ houses, busy, onSave, allowAward }) {
  const [values, setValues] = useState({ house: '', entry_type: allowAward ? 'award' : 'deduction', points: '', activity: '', note: '' })
  const [error, setError] = useState('')
  const reference = useRef(null)
  const change = event => setValues(current => ({ ...current, [event.target.name]: event.target.value }))
  async function submit(event) {
    event.preventDefault(); setError('')
    try {
      const payload = scorePayload(values)
      reference.current = submissionReference(reference.current, payload)
      if (await onSave({ ...payload, request_id: reference.current.id })) {
        reference.current = null
        setValues(current => ({ ...current, points: '', activity: '', note: '' }))
      }
    } catch (failure) { setError(failure.message) }
  }
  return <section className="ops-panel"><h2>{allowAward ? "Adjust / Deduct Points" : "Disciplinary deductions"}</h2><p>{allowAward ? "For authorised non-routine adjustments and deductions only." : "Record an authorised disciplinary deduction."}</p>
    <form className="score-form" onSubmit={submit}><fieldset disabled={busy || !houses.length}>
      <label>House<select name="house" required value={values.house} onChange={change}><option value="">Choose a house</option>{houses.map(row => <option key={row.house_id} value={row.house_id}>{row.name}</option>)}</select></label>
      <label>Transaction type<select name="entry_type" value={values.entry_type} onChange={change}>{allowAward && <option value="award">Adjustment award</option>}<option value="deduction">Deduction</option></select></label>
      <label>Points<input name="points" type="number" min="1" max="2147483647" step="1" required value={values.points} onChange={change} /></label>
      <label>Activity or reason<input name="activity" required maxLength={200} value={values.activity} onChange={change} /></label>
      <label className="score-wide">Note (optional)<textarea name="note" rows={2} maxLength={1000} value={values.note} onChange={change} /></label>
      <button className="ops-button ops-button-primary" type="submit">{busy ? 'Saving…' : 'Record points'}</button>
    </fieldset>{error && <p role="alert">{error}</p>}</form></section>
}

function ReversalForm({ entry, busy, onSave, onCancel }) {
  const [reason, setReason] = useState('')
  const [error, setError] = useState('')
  const reference = useRef(null)
  async function submit(event) {
    event.preventDefault(); setError('')
    if (!reason.trim()) { setError('Explain why this entry needs reversing.'); return }
    const payload = { reason: reason.trim() }
    try {
      reference.current = submissionReference(reference.current, payload)
      await onSave(entry.id, { ...payload, request_id: reference.current.id })
    } catch (failure) { setError(failure.message) }
  }
  return <section className="ops-panel score-correction"><h2>Reverse entry #{entry.id}</h2><p>{entry.house}: {entry.entry_type} {entry.points} points for {entry.activity}. This adds equal opposing points and retains the original record. Record a new entry afterwards if a replacement is needed.</p>
    <form className="score-form" onSubmit={submit}><label>Reason for correction<textarea required maxLength={1000} rows={2} value={reason} disabled={busy} onChange={event => setReason(event.target.value)} /></label>
      <div className="score-actions"><button className="ops-button ops-button-primary" disabled={busy}>Confirm reversal</button><button type="button" className="ops-button ops-button-secondary" disabled={busy} onClick={onCancel}>Cancel</button></div>{error && <p role="alert">{error}</p>}</form>
  </section>
}

export default function HouseScoring({ user, mode = 'house' }) {
  const [params, setParams] = useSearchParams()
  const edition = mode === 'history' ? params.get('edition') || '' : '', page = Number(params.get('page') || 1)
  const [state, setState] = useState({ path: '', data: null, error: '' })
  const [refresh, setRefresh] = useState(0), [busy, setBusy] = useState(false)
  const [display,setDisplay]=useState(false)
  const [displayError,setDisplayError]=useState('')
  const displayRef=useRef(null)
  useEffect(()=>{if(!display)return;const timer=setInterval(()=>{if(!document.hidden)setRefresh(v=>v+1)},30000);const exit=e=>{if(e.key==='Escape'){if(document.fullscreenElement)document.exitFullscreen().catch(()=>{});setDisplay(false)}else if(e.key==='Tab'){const buttons=displayRef.current?.querySelectorAll('button');if(!buttons?.length)return;const first=buttons[0],last=buttons[buttons.length-1];if(e.shiftKey&&(document.activeElement===first||document.activeElement===displayRef.current)){e.preventDefault();last.focus()}else if(!e.shiftKey&&document.activeElement===last){e.preventDefault();first.focus()}}};document.addEventListener('keydown',exit);return()=>{clearInterval(timer);document.removeEventListener('keydown',exit)}},[display])
  useEffect(()=>{if(display){const trigger=document.activeElement;displayRef.current?.focus();return()=>trigger?.focus()}},[display])
  async function fullscreen(){try{if(document.fullscreenElement){await document.exitFullscreen()}else if(displayRef.current?.requestFullscreen){await displayRef.current.requestFullscreen()}else setDisplayError('Fullscreen is not supported on this browser. Use the presentation view.')}catch{setDisplayError('Fullscreen unavailable on this device.')}}
  const [notice, setNotice] = useState({ path: '', message: '' }), [correction, setCorrection] = useState(null)
  const posting = useRef(false), currentPath = useRef('')
  let path, pathError
  try { path = scoringPath(edition, page) } catch (failure) { pathError = failure.message }
  useEffect(() => { currentPath.current = path; return () => { currentPath.current = '' } }, [path])
  useEffect(() => {
    if (!path) return
    let live = true
    const controller = new AbortController()
    getOperationsData(path, { signal: controller.signal }).then(data => {
      if (live) setState({ path, data, error: '' })
    }).catch(failure => { if (live) setState({ path, data: null, error: failure.message }) })
    return () => { live = false; controller.abort() }
  }, [path, refresh])
  const error = pathError || (state.path === path ? state.error : '')
  const data = !error && state.path === path ? state.data : null
  function reload() { setRefresh(value => value+1) }
  function changePage(nextEdition, nextPage = 1) {
    setCorrection(null); setParams({ ...(mode === 'history' && nextEdition ? { edition: String(nextEdition) } : {}), page: String(nextPage) })
  }
  async function save(payload, entryId = null, activity = false) {
    if (posting.current || !data?.edition) return false
    posting.current = true; setBusy(true); setNotice({ path: '', message: '' })
    const submittedPath = path
    try {
      const endpoint = entryId ? `/scoring/${entryId}/reverse/?edition=${data.edition.id}` : activity ? activityScoringPath(data.edition.id) : scoringPath(data.edition.id)
      const result = await postOperationsData(endpoint, payload)
      if (currentPath.current === submittedPath) {
        setNotice({ path: submittedPath, message: result.created ? (entryId ? 'Entry reversed. The original remains in history.' : 'Points recorded.') : 'This submission was already saved. No duplicate was added.' })
        setCorrection(null); if (!(mode === 'individual' && activity)) reload()
      }
      return result
    } catch (failure) {
      if (currentPath.current === submittedPath) setNotice({ path: submittedPath, message: failure.message })
      if (activity) throw failure
      return false
    } finally { posting.current = false; setBusy(false) }
  }
  return <>
    <div className="ops-page-heading"><div><span className="ops-eyebrow">DIC camp activities</span><h1>{mode === 'individual' ? 'Individual Scoring' : mode === 'history' ? 'Scoring History' : 'House Scoring'}</h1><p>{mode === 'individual' ? 'Record verified camper achievements with approved points. Each individual award also credits the camper’s house.' : mode === 'history' ? 'Review recorded awards, deductions and accountable corrections.' : 'Combined house standings and verified collective awards.'}</p></div></div>
    {display && <section ref={displayRef} tabIndex={-1} className="house-cup-display" role="dialog" aria-modal="true" aria-label="House Cup presentation"><div className="house-cup-display-controls"><button type="button" className="ops-button ops-button-secondary" onClick={fullscreen}>Fullscreen</button><button type="button" className="ops-button ops-button-secondary" onClick={()=>{if(document.fullscreenElement)document.exitFullscreen().catch(()=>{});setDisplay(false)}}>Close presentation</button></div><h1>{data?.edition?.name || 'Darul Islam Camp'}</h1>{displayError&&<p role="status">{displayError}</p>}{error?<p role="alert">{error}</p>:data?.edition?<><LiveCampPresentation edition={data.edition} standings={<><HouseCup rows={data.leaderboard}/><CombinedLeaderboard rows={data.leaderboard}/><p>Authorised house totals · refreshes every 30 seconds</p></>} /></>:<p>Loading standings…</p>}</section>}
    <nav className="score-workspace-tabs" aria-label="Scoring workspace"><Link to="/dic/operations/individual-scoring" aria-current={mode === 'individual' ? 'page' : undefined}>Individual scoring</Link><Link to="/dic/operations/scoring" aria-current={mode === 'house' ? 'page' : undefined}>House scoring</Link><Link to="/dic/operations/scoring-history" aria-current={mode === 'history' ? 'page' : undefined}>History</Link></nav>
    <p role="status" aria-live="polite">{notice.path === path ? notice.message : ''}</p>
    {error ? <section className="ops-error" role="alert"><p>{error}</p><button className="ops-button" onClick={reload}>Retry</button><button className="ops-button" onClick={() => changePage('')}>Use current edition</button></section>
      : !data ? <p role="status" aria-busy="true">Loading house scores…</p> : <>
        <div className="ops-panel score-actions">{mode === "history" && <label className="score-edition">Historical edition<select value={data.edition?.id || ''} disabled={busy} onChange={event => changePage(event.target.value)}>
          {!data.edition && <option value="">No camp edition configured</option>}{data.editions.map(row => <option key={row.id} value={row.id}>{row.name} ({row.year})</option>)}
        </select></label>}<button className="ops-button ops-button-secondary" disabled={busy} onClick={reload}>Refresh</button>{mode === "house" && data.edition && <><a className="ops-button ops-button-secondary" href="#house-standings">Standings</a><button className="ops-button ops-button-secondary" type="button" onClick={()=>{setDisplayError('');setDisplay(true)}}>Presentation view</button></>}
          {data.edition && user.permissions.export_reports && <><a className="ops-button ops-button-secondary" target="_blank" rel="noopener noreferrer" href={getScoringPrintUrl(data.edition.id, 'leaderboard')}>Print leaderboard</a><a className="ops-button ops-button-secondary" target="_blank" rel="noopener noreferrer" href={getScoringPrintUrl(data.edition.id, 'history')}>Print history</a></>}
        </div>
        {data.edition ? <>
          <p className="campsite-context">{data.edition.name}</p>
          {data.leaderboard.length !== 8 && <p className="ops-callout" role="status">This edition has {data.leaderboard.length} participant houses configured; eight are expected. All configured participant houses are shown. Ask an administrator to review house setup.</p>}
          {mode === 'individual' && <details className="ops-help"><summary>Scoring guide</summary><p>Only eligible checked-in campers with one active house allocation can receive awards. Scoring opens on the camp start date.</p></details>}
          {user.permissions.record_scores && mode !== 'history' && <ActivityAwardForm key={`activity-${mode}-${data.edition.id}`} edition={data.edition.id} mode={mode} busy={busy} revision={refresh} onSave={payload => save(payload, null, true)} />}
          {mode === 'house' && <><HouseCup rows={data.leaderboard} /><section id="house-standings" className="ops-panel"><div className="house-cup-heading"><h2>Combined leaderboard</h2></div><CombinedLeaderboard rows={data.leaderboard} /><p className="ops-small-note">Scores include all recorded awards, deductions and opposing reversals.</p></section></>}
          {mode === 'house' && (user.permissions.record_scores ? <ScoreEntryForm key={data.edition.id} houses={data.leaderboard} busy={busy} allowAward={user.permissions.correct_scores || data.editions.some(row => row.id === data.edition.id && row.year !== 2026)} onSave={payload => save(payload)} /> : <p className="ops-small-note">You have read-only access to point entry.</p>)}
          {mode === 'individual' && !user.permissions.record_scores && <p className="ops-small-note">Your account has viewing access only; an authorized scoring officer must record awards.</p>}
          {correction?.edition === data.edition.id && user.permissions.correct_scores && mode === 'history' && <ReversalForm key={correction.entry.id} entry={correction.entry} busy={busy} onCancel={() => setCorrection(null)} onSave={(id, payload) => save(payload, id)} />}
          {mode === 'history' && <section className="ops-panel"><h2>Scoring ledger and corrections</h2><ScoreHistory rows={data.history} canCorrect={user.permissions.correct_scores} busy={busy} onReverse={entry => setCorrection({ edition: data.edition.id, entry })} />
            {data.count > 0 && <div className="checkin-pagination"><button className="ops-button ops-button-secondary" disabled={busy || page <= 1} onClick={() => changePage(data.edition.id, page-1)}>Previous</button><span>Page {page} of {Math.ceil(data.count / data.page_size)} · {data.count} entries</span><button className="ops-button ops-button-secondary" disabled={busy || page * data.page_size >= data.count} onClick={() => changePage(data.edition.id, page+1)}>Next</button></div>}
          </section>}
        </> : <section className="ops-panel"><p>No camp edition configured. Ask an administrator to review camp setup.</p></section>}
      </>}
  </>
}
