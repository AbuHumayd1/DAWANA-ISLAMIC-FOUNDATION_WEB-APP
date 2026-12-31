import { useEffect, useRef, useState } from 'react'
import { getOperationsData, postOperationsData } from '../../services/operationsApi'
import { downloadExamReport } from '../../services/examReport'

const endpoint = '/exam-results/'
const message = (error, fallback) => error.status === 400 && error.message ? error.message : fallback

function rowTotal(result, marks, components) {
  const scores = result.components.filter(component => component.kind === 'CBT').concat(
    components.map(c => ({ name: c.name, kind: 'Oral', marks: marks[c.id] ?? null, total: c.total })))
  if (!scores.length || scores.some(c => c.marks == null || c.total == null)) return { ...result, components: scores, marks: null, total: null }
  const sum = field => scores.reduce((total, c) => total + Math.round(Number(c[field]) * 100), 0) / 100
  return { ...result, components: scores, marks: String(sum('marks')), total: String(sum('total')) }
}

function GradeRow({ row, components, busy, save, pdf, marks, change }) {
  const dirty = components.some(c => String(marks[c.id] ?? '') !== String(row.oral_marks[c.id] ?? ''))
  const valid = components.every(c => marks[c.id] == null || marks[c.id] === '' ||
    (Number.isFinite(Number(marks[c.id])) && Number(marks[c.id]) >= 0 && Number(marks[c.id]) <= Number(c.total)))
  const cbt = row.result.components.filter(c => c.kind === 'CBT')
  return <article className="ed-grade-row">
    <div className="ed-grade-person"><strong>{row.name}</strong>
      <small>{row.released ? 'Released' : row.result.marks != null ? 'Complete' : 'Pending marks'}{row.historical ? ' · Previous class' : ''}</small>
    </div>
    <div className="ed-grade-scores">
      {cbt.map((c,i) => <div key={i}><small>{c.name}</small><strong>{c.marks ?? '—'} / {c.total ?? '—'}</strong></div>)}
      {components.map(c => <label key={c.id}>{c.name} <small>/ {c.total}</small>
        <input type="number" inputMode="decimal" min="0" max={c.total} step=".01" disabled={busy || row.released}
          aria-label={row.name + ' — ' + c.name} value={marks[c.id] ?? ''} onChange={e => change(c.id, e.target.value)} placeholder="—"/>
      </label>)}
    </div>
    <div className="ed-grade-total">
      <strong>{row.result.marks != null ? row.result.marks + ' / ' + row.result.total : '—'}</strong>
      <div className="ed-actions">
        {!!components.length && !row.released && <button className="ed-btn ed-primary" disabled={busy || !dirty || !valid}
          onClick={() => save(row.participant, Object.fromEntries(components.map(c => [c.id, marks[c.id] === '' || marks[c.id] == null ? null : marks[c.id]])))}>Save marks</button>}
        <button className="ed-btn" disabled={busy || dirty} onClick={() => pdf(row.participant)}>PDF</button>
      </div>
    </div>
  </article>
}

export default function CombinedExamResults({ classes, initialClass, onClose }) {
  const [group, chooseGroup] = useState(initialClass ? String(initialClass) : '')
  const [data, setData] = useState(null)
  const [selected, setSelected] = useState([])
  const [oral, setOral] = useState([])
  const [configuration, configure] = useState(false)
  const [busy, wait] = useState('')
  const [error, warn] = useState('')
  const [notice, setNotice] = useState('')
  const [search, setSearch] = useState('')
  const [drafts, setDrafts] = useState({})
  const [deniedUI, setDeniedUI] = useState(false)
  const pending = useRef(null)
  const denied = useRef(false)

  function hydrate(payload) {
    setData(payload)
    setDrafts({})
    setSelected(payload.selected)
    setOral(payload.oral_components)
    configure(payload.version === 0)
  }
  async function call(label, run, done, fallback) {
    if (pending.current || denied.current) return
    const controller = new AbortController()
    pending.current = controller
    wait(label); warn(''); setNotice('')
    try {
      const result = await run(controller.signal)
      if (!controller.signal.aborted && !denied.current) done(result)
    } catch (failure) {
      if (!controller.signal.aborted && !denied.current) warn(message(failure, fallback))
    } finally {
      if (pending.current === controller) { pending.current = null; wait('') }
    }
  }
  useEffect(() => {
    const clear = () => {
      denied.current = true
      setDeniedUI(true)
      pending.current?.abort()
      pending.current = null
      setData(null); setSelected([]); setOral([]); setDrafts({}); setSearch(''); wait(''); warn(''); setNotice('')
    }
    window.addEventListener('operations-private-cleared', clear)
    window.addEventListener('operations-session-expired', clear)
    window.addEventListener('pagehide', clear)
    return () => {
      pending.current?.abort()
      window.removeEventListener('operations-private-cleared', clear)
      window.removeEventListener('operations-session-expired', clear)
      window.removeEventListener('pagehide', clear)
    }
  }, [])
  useEffect(() => {
    if (!group || denied.current) return
    const controller = new AbortController()
    pending.current = controller
    getOperationsData(endpoint + '?group=' + group, { signal: controller.signal }).then(payload => {
      if (!controller.signal.aborted && !denied.current) hydrate(payload)
    }).catch(failure => {
      if (!controller.signal.aborted && !denied.current) warn(message(failure, 'Could not open this gradebook. Try Refresh.'))
    }).finally(() => {
      if (pending.current === controller) { pending.current = null; wait('') }
    })
    return () => { controller.abort(); if (pending.current === controller) pending.current = null }
  }, [group])

  const command = (body, signal) => postOperationsData(endpoint, { group: Number(group), version: data.version, ...body }, { signal })
  const hasDrafts = Object.keys(drafts).length > 0
  const refresh = () => call('Refreshing', signal => getOperationsData(endpoint + '?group=' + group, { signal }), hydrate, 'Gradebook unavailable. Try again.')
  const saveConfig = () => call('Saving', async signal => {
    await command({ action: 'configure', papers: selected, oral }, signal)
    return getOperationsData(endpoint + '?group=' + group, { signal })
  }, payload => { hydrate(payload); configure(false); setNotice('Assessment components saved. Individual CBT results held.') }, 'Could not confirm settings. Refresh before retrying.')
  const save = (participant, marks) => call('Saving', signal => command({ action: 'save_marks', participant, marks }, signal), payload => {
    setData(current => ({ ...current, version: payload.version, rows: current.rows.map(row => row.participant === participant ?
      { ...row, oral_marks: payload.oral_marks, result: rowTotal(row.result, payload.oral_marks, current.oral_components) } : row) }))
    setDrafts(previous => { const next = { ...previous }; delete next[participant]; return next })
    setNotice('Marks saved.')
  }, 'Could not save marks. Check the gradebook before retrying.')
  const pdf = participant => call('Preparing PDF', signal => command({ action: 'pdf', ...(participant ? { participant } : {}) }, signal),
    payload => downloadExamReport(payload, 'combined-' + group, participant), 'Could not prepare the report. Try again.')
  const release = () => call('Preparing release', async signal => {
    const latest = await getOperationsData(endpoint + '?group=' + group, { signal })
    signal.throwIfAborted()
    hydrate(latest)
    if (latest.unavailable.length) throw new Error('Check that all selected papers are held and available.')
    const ready = latest.rows.filter(r => r.ready && !r.released)
    const incomplete = latest.rows.filter(r => !r.ready && !r.released).length
    if (!ready.length) return { cancelled: true, detail: 'No complete results to release yet.' }
    if (!window.confirm('Publish ' + ready.length + ' completed results to the camper portals? ' +
        incomplete + ' incomplete result(s) will stay private. Released marks cannot be silently edited.')) {
      return { cancelled: true }
    }
    const result = await postOperationsData(endpoint, { group: Number(group), version: latest.version, action: 'release',
      confirmed: true, previews: Object.fromEntries(ready.map(r => [r.participant, r.preview])) }, { signal })
    const saved = await getOperationsData(endpoint + '?group=' + group, { signal })
    return { saved, count: result.released }
  }, output => {
    if (output.cancelled) { setNotice(output.detail || 'Release cancelled.'); return }
    hydrate(output.saved); setNotice(output.count + ' results released.')
  }, 'Could not release results. Refresh to verify before retrying.')

  const countReady = data?.rows.filter(row => !row.released && row.result.marks != null).length || 0
  const countReleased = data?.rows.filter(row => row.released).length || 0
  const countPending = data ? data.rows.length-countReady-countReleased : 0
  const valid = selected.length + oral.length > 0 && selected.length + oral.length <= 12 &&
    oral.every(c => c.name.trim() && Number(c.total) > 0 && Number(c.total) <= 10000)
  if (deniedUI) return null
  return <section className="ed-card ed-gradebook">
    <div className="ed-bar"><h2>Combined results</h2><button className="ed-btn" onClick={() => { if (!hasDrafts || window.confirm('Discard unsaved marks?')) onClose() }}>Back to exams</button></div>
    <label>Camp class<select value={group} disabled={Boolean(busy)} onChange={event => {
      if (hasDrafts && !window.confirm('Discard unsaved marks?')) return
      setDrafts({}); pending.current?.abort(); pending.current = null; setData(null); warn(''); setNotice(''); setSearch('')
      chooseGroup(event.target.value)
    }}><option value="">Choose class</option>{classes.map(c => <option key={c.id} value={c.id}>{c.year} · {c.name}</option>)}</select></label>
    {group && !data && <div className="ed-actions"><span>{error || 'Preparing gradebook…'}</span>
      {error && <button className="ed-btn" onClick={refresh}>Refresh</button>}</div>}
    {data && <>
      <div className="ed-grade-counts">
        <span><strong>{countReady}</strong>Ready</span><span><strong>{countPending}</strong>Incomplete</span><span><strong>{countReleased}</strong>Released</span>
      </div>
      <div className="ed-actions">
        {!data.locked && <button className="ed-btn" disabled={Boolean(busy) || hasDrafts} onClick={() => configure(!configuration)}>{configuration ? 'Hide setup' : 'Assessment setup'}</button>}
        <button className="ed-btn" disabled={Boolean(busy) || hasDrafts} onClick={refresh}>Refresh grades</button>
        <button className="ed-btn" disabled={Boolean(busy) || hasDrafts || !data.version} onClick={() => pdf()}>Download class PDF</button>
        <button className="ed-btn ed-primary" disabled={Boolean(busy) || hasDrafts || !countReady} onClick={release}>Review &amp; release results</button>
        {hasDrafts && <button className="ed-btn" disabled={Boolean(busy)} onClick={() => setDrafts({})}>Discard unsaved marks</button>}
      </div>
      {data.unavailable.length > 0 && <p className="ed-note" role="alert">Selected CBT papers unavailable or results not held: {data.unavailable.join(', ')}. No scores assumed.</p>}
      {configuration && !data.locked && <section className="ed-grade-config">
        <h3>Include CBT papers</h3>
        {data.papers.length ? <div className="ed-grade-checks">{data.papers.map(paper => <label key={paper.exam}>
          <input type="checkbox" checked={selected.includes(paper.exam)} disabled={Boolean(busy)}
            onChange={e => setSelected(e.target.checked ? [...selected, paper.exam] : selected.filter(id => id !== paper.exam))}/>{paper.title}
        </label>)}</div> : <small>No CBT papers linked to this class.</small>}
        <div className="ed-bar"><h3>Oral assessments</h3><button className="ed-btn" disabled={Boolean(busy) || selected.length + oral.length >= 12} onClick={() => setOral([...oral, { name: '', total: '' }])}>+ Add oral</button></div>
        {oral.map((component,i) => <div key={component.id || i} className="ed-oral-field">
          <label>Name<input aria-label={'Oral assessment ' + (i+1)} maxLength="80" placeholder="Qur’an" value={component.name} disabled={Boolean(busy)}
            onChange={e => setOral(oral.map((c,j) => i === j ? { ...c, name: e.target.value } : c))}/></label>
          <label>Maximum marks<input type="number" min=".01" step=".01" max="10000" value={component.total} disabled={Boolean(busy)}
            onChange={e => setOral(oral.map((c,j) => i === j ? { ...c, total: e.target.value } : c))}/></label>
          <button className="ed-btn" aria-label={'Remove oral assessment ' + (i+1)} disabled={Boolean(busy)} onClick={() => setOral(oral.filter((_,j) => i !== j))}>Remove</button>
        </div>)}
        <p>Individual CBT results will be held. Campers receive only their released combined marks.</p>
        <button className="ed-btn ed-primary" disabled={!valid || Boolean(busy)} onClick={saveConfig}>Save assessments</button>
      </section>}
      {data.version > 0 && <>
        <label>Find camper<input type="search" placeholder="Camper name" value={search} onChange={e => setSearch(e.target.value)}/></label>
        <div className="ed-grade-rows">{data.rows.filter(row => row.name.toLowerCase().includes(search.trim().toLowerCase())).map(row =>
          <GradeRow key={group + ':' + row.participant + ':' + (row.released ? 'released' : 'draft')} row={row} components={data.oral_components} busy={Boolean(busy)} save={save} pdf={pdf}
            marks={drafts[row.participant] || row.oral_marks} change={(id, value) => setDrafts(previous => ({
              ...previous, [row.participant]: { ...(previous[row.participant] || row.oral_marks), [id]: value }
            }))}/>)}</div>
      </>}
    </>}
    {busy && <small role="status">{busy}…</small>}
    {error && data && <p role="alert" className="ed-note">{error}</p>}
    {notice && <p role="status" className="ed-note">{notice}</p>}
  </section>
}
