import BulkExamMarks from "./BulkExamMarks.jsx"
import { useEffect, useRef, useState } from 'react'
import { getOperationsData, postOperationsData } from '../../services/operationsApi'
import { downloadExamReport } from '../../services/examReport'

const endpoint = '/exam-results/'
const message = (error, fallback) => error.status === 400 && error.message ? error.message : fallback

const DEFAULT_SCALE = { A: '70', B: '60', C: '50', D: '45', E: '40', F: '0' }
function sourceHeadingRanges(questions) {
  if (!questions.length || questions.some(q => !q.section)) return []
  const ranges = []
  for (const q of questions) {
    const last = ranges.at(-1)
    if (last && last.subject === q.section) last.end = q.number
    else ranges.push({ start: q.number, end: q.number, subject: q.section })
  }
  return ranges
}

function SubjectMapping({ paper, mapping, preview, load, change, busy, locked }) {
  const ranges = mapping?.ranges || []
  const update = (index, fields) => change({ ...mapping, ranges: ranges.map((r,i) => i === index ? { ...r, ...fields } : r) })
  return <section className="ed-subject-map" aria-label={'Subjects for ' + paper.title}>
    <div className="ed-bar"><strong>{paper.title}</strong><button className="ed-btn" disabled={busy} onClick={load}>{preview ? 'Refresh questions' : 'Review questions'}</button></div>
    {!locked && <button className="ed-btn" disabled={busy} onClick={()=>change({combined:true,label:'Combined CBT'})}>Use combined CBT only</button>}
    {mapping?.combined ? <label>Report label<input value={mapping.label} disabled={locked || busy} onChange={e=>change({...mapping,label:e.target.value})}/></label> : preview ? <>
      <small>Use canonical question numbers. Confirm every question belongs to one subject.</small>
      <details className="ed-question-preview"><summary>View {preview.questions.length} questions</summary>
        <ol>{preview.questions.map(q => <li key={q.id}><b>{q.number}.</b> {q.text} {q.section && <small> · {q.section}</small>}</li>)}</ol>
      </details>
      {!locked && sourceHeadingRanges(preview.questions).length > 0 && <button className="ed-btn" disabled={busy}
        onClick={() => change({ digest: preview.digest, ranges: sourceHeadingRanges(preview.questions) })}>Use imported headings</button>}
    </> : <small>{mapping?.digest ? 'Saved question assignment. Review to verify against the paper.' : 'Review this paper to assign its subjects.'}</small>}
    {ranges.map((range,index) => <div className="ed-subject-range" key={index}>
      <label>Subject<input aria-label={paper.title + ' subject ' + (index+1)} value={range.subject} placeholder="e.g. Fiqh" disabled={busy || locked} onChange={e => update(index,{subject:e.target.value})}/></label>
      <label>From<input type="number" inputMode="numeric" min="0" value={range.start} disabled={busy || locked} onChange={e => update(index,{start:e.target.value})}/></label>
      <label>To<input type="number" inputMode="numeric" min="0" value={range.end} disabled={busy || locked} onChange={e => update(index,{end:e.target.value})}/></label>
      {!locked && <button className="ed-btn" disabled={busy || ranges.length <= 1} onClick={() => change({...mapping,ranges:ranges.filter((_,i) => i !== index)})}>Remove</button>}
    </div>)}
    {preview && !locked && !mapping?.combined && <button className="ed-btn" disabled={busy} onClick={() => change({ ...mapping,
      ranges: [...ranges,{ start:'',end:'',subject:'' }] })}>+ Subject range</button>}
  </section>
}

function GradeRow({ row, components, busy, save, pdf, marks, change, release, withdraw, remarks, checked, select, history }) {
  const dirty = components.some(c => String(marks[c.id] ?? '') !== String(row.oral_marks[c.id] ?? ''))
  const valid = components.every(c => marks[c.id] == null || marks[c.id] === '' ||
    (Number.isFinite(Number(marks[c.id])) && Number(marks[c.id]) >= 0 && Number(marks[c.id]) <= Number(c.total)))
  const cbt = row.result.components.filter(c => c.kind === 'CBT')
  return <article className="ed-grade-row">
    <div className="ed-grade-person"><label><input type="checkbox" checked={checked} onChange={select} disabled={busy}/> <strong>{row.name}</strong></label><small>{row.camper_id} · {row.house}</small><small>{Object.values(row.cbt_states || {}).join(" · ")}</small>
      <small>{row.released ? 'Released' : row.result.marks != null ? 'Complete' : 'Pending marks'}{row.historical ? ' · Previous class' : ''}{row.previous_released ? ' · Previous report remains published' : ''}</small>
    </div>
    <div className="ed-grade-scores">
      {cbt.map((c,i) => <div key={i}><small>{c.subject || c.name}{c.subject ? " · CBT" : ""}</small><strong>{c.marks ?? '—'} / {c.total ?? '—'}</strong></div>)}
      {components.map(c => <label key={c.id}>{c.name} <small>/ {c.total}</small>
        <input type="number" inputMode="decimal" min="0" max={c.total} step=".01" disabled={busy || row.released || row.protected_manual?.includes(c.id)}
          aria-label={row.name + ' — ' + c.name} value={marks[c.id] ?? ''} onChange={e => change(c.id, e.target.value)} placeholder="—"/>
      </label>)}
    </div>
    <div className="ed-grade-total">
      <strong className="ed-overall-score">{row.result.percentage != null ? (row.result.score ?? row.result.percentage) + ' / 100' : '—'}{row.result.grade && ' · ' + row.result.grade}</strong>
      {row.class_position != null && <small>Class position: {row.result.position ?? row.class_position}</small>}
      {row.result.import_review?.warnings?.map((warning,i)=><small key={i} role="status">{warning}</small>)}
      {row.result.marks != null && <small>Raw: {row.result.marks} / {row.result.total}</small>}
      {row.result.subjects?.length > 0 && <div className="ed-mini-subjects">{row.result.subjects.map(subject =>
        <small key={subject.name}>{subject.name}: {subject.score ?? '—'} / 100{subject.grade && ' · ' + subject.grade}</small>)}</div>}
      <div className="ed-actions">
        {!!components.length && !row.released && <button className="ed-btn ed-primary" disabled={busy || !dirty || !valid}
          onClick={() => save(row.participant, Object.fromEntries(components.map(c => [c.id, marks[c.id] === '' || marks[c.id] == null ? null : marks[c.id]])))}>Save marks</button>}
        <button className="ed-btn" disabled={busy || dirty} onClick={() => pdf(row.participant)}>{row.released ? "Academic report PDF" : "Preview academic report"}</button>
        {row.ready && !row.released && <button className="ed-btn" disabled={busy || dirty} onClick={() => release(row.participant)}>Release</button>}
        {row.released && <button className="ed-btn" disabled={busy || dirty} onClick={() => withdraw(row.participant)}>Withdraw</button>}
        {(row.released || row.has_history || row.previous_released) && <button className="ed-btn" disabled={busy || dirty} onClick={()=>history(row)}>Publication history</button>}
        {!row.released && <button className="ed-btn" disabled={busy || dirty} onClick={() => remarks(row)}>Remarks</button>}
      </div>
    </div>
  </article>
}

export default function CombinedExamResults({ classes, initialClass, initialSearch = '', onClose }) {
  const [group, chooseGroup] = useState(initialClass ? String(initialClass) : '')
  const [data, setData] = useState(null)
  const [selected, setSelected] = useState([])
  const [oral, setOral] = useState([])
  const [configuration, configure] = useState(false)
  const [mappings,setMappings] = useState({})
  const [previews,setPreviews] = useState({})
  const [scale,setScale] = useState(DEFAULT_SCALE)
  const [reviewed,setReviewed] = useState(false)
  const [revising,setRevising] = useState(false)
  const [busy, wait] = useState('')
  const [error, warn] = useState('')
  const [notice, setNotice] = useState('')
  const [search, setSearch] = useState(initialSearch)
  const [checked,setChecked] = useState([])
  const [bulkOpen,setBulkOpen] = useState(false)
  const [statusFilter,setStatusFilter] = useState('all')
  const [publicationHistory,setPublicationHistory] = useState(null)
  const [gradingMode,setGradingMode] = useState('subjects')
  const [subjectWeights,setSubjectWeights] = useState({})
  const [assessmentWeights,setAssessmentWeights] = useState({})
  const [componentWeights,setComponentWeights] = useState({})
  const [paperMaxima,setPaperMaxima] = useState({})
  const [drafts, setDrafts] = useState({})
  const [deniedUI, setDeniedUI] = useState(false)
  const pending = useRef(null)
  const denied = useRef(false)

  function hydrate(payload) {
    setData(payload)
    setChecked([])
    setPublicationHistory(null)
    setGradingMode(payload.grading_mode || "subjects"); setSubjectWeights(payload.subject_weights || {}); setAssessmentWeights(payload.assessment_weights || {}); setComponentWeights(payload.component_weights || {}); setPaperMaxima(payload.paper_maxima || {})
    setDrafts({})
    setSelected(payload.version ? payload.selected : payload.papers.filter(p=>payload.suggested_mappings?.[p.exam]).map(p=>p.exam))
    setOral(payload.oral_components.map(c => ({ ...c, subject:c.subject || c.name, kind:c.kind || 'Oral' })))
    setMappings(payload.version ? (payload.paper_mappings || {}) : (payload.suggested_mappings || {}))
    setPreviews({})
    setScale(payload.grade_scale || DEFAULT_SCALE)
    setReviewed(false)
    setRevising(false)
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
      setData(null); setPublicationHistory(null); setSelected([]); setOral([]); setMappings({}); setPreviews({}); setReviewed(false); setScale(DEFAULT_SCALE); setRevising(false); setDrafts({}); setSearch(''); wait(''); warn(''); setNotice('')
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
  useEffect(()=>{
    if (!group || !data?.version || configuration || bulkOpen || hasDrafts || busy || deniedUI) return
    const controller=new AbortController()
    let inFlight=false
    const tick=async()=>{
      if(inFlight || pending.current || document.hidden || denied.current) return
      inFlight=true
      try {
        const latest=await getOperationsData(endpoint+'?group='+group,{signal:controller.signal})
        if(!controller.signal.aborted && !denied.current) {
          if(latest.version===data.version) setData(latest)
          else {setNotice('The gradebook changed. Refresh to review the latest results.')}
        }
      } catch { /* Keep last private review; explicit refresh/release revalidates. */ }
      finally {inFlight=false}
    }
    const timer=setInterval(tick,60000)
    window.addEventListener('focus',tick)
    return ()=>{controller.abort();clearInterval(timer);window.removeEventListener('focus',tick)}
  },[group,data?.version,configuration,bulkOpen,hasDrafts,busy,deniedUI])
  const refresh = () => call('Refreshing', signal => getOperationsData(endpoint + '?group=' + group, { signal }), hydrate, 'Gradebook unavailable. Try again.')
  const changeMapping = (exam, value) => { setReviewed(false); setMappings(old => ({ ...old, [exam]: value })) }
  const loadPaper = exam => call('Reviewing questions', signal => getOperationsData(endpoint + '?group=' + group + '&paper=' + exam, { signal }), payload => {
    setPreviews(old => ({ ...old, [exam]: payload }))
    setReviewed(false)
    setMappings(old => ({ ...old, [exam]: old[exam]?.digest === payload.digest ? old[exam] : {
      digest: payload.digest, ranges: sourceHeadingRanges(payload.questions).length ? sourceHeadingRanges(payload.questions) : [{start: payload.questions[0].number, end: payload.questions.at(-1).number, subject:''}] } }))
  }, 'Question list unavailable. Try Review questions again.')
  const saveConfig = () => call('Saving', async signal => {
    const paper_mappings = Object.fromEntries(selected.map(exam => [exam, mappings[exam].combined ? mappings[exam] : { digest:mappings[exam].digest,
      ranges:mappings[exam].ranges.map(r => ({...r,start:Number(r.start),end:Number(r.end)})) }]))
    const weights=Object.fromEntries([...selected.map(exam=>'paper:'+exam),...oral.map(c=>'manual:'+c.name)].map(key=>[key,componentWeights[key]]))
    await command({ action: 'configure', papers: selected, oral, subject_mode:true, grade_scale:scale,
      paper_mappings, mapping_confirmed:reviewed, revise:revising, grading_mode:gradingMode, subject_weights:subjectWeights, assessment_weights:assessmentWeights, component_weights:weights, paper_maxima:Object.fromEntries(selected.map(exam=>[exam,paperMaxima[exam]])) }, signal)
    return getOperationsData(endpoint + '?group=' + group, { signal })
  }, payload => { hydrate(payload); configure(false); setNotice('Assessment components saved. Individual CBT results held.') }, 'Could not confirm settings. Refresh before retrying.')
  const save = (participant, marks) => call('Saving', async signal => {
    await command({ action:'save_marks', participant, marks }, signal)
    return getOperationsData(endpoint + '?group=' + group, { signal })
  }, payload => { hydrate(payload); setNotice('Marks saved.') }, 'Could not save marks. Check the gradebook before retrying.')
  const pdf = participant => call('Preparing PDF', signal => command({ action: 'pdf', ...(participant ? { participant } : {}) }, signal),
    payload => downloadExamReport(payload, 'combined-' + group, participant), 'Could not prepare the report. Try again.')
  const release = participant => call('Preparing release', async signal => {
    const latest = await getOperationsData(endpoint + '?group=' + group, { signal })
    signal.throwIfAborted()
    hydrate(latest)
    if (latest.unavailable.length) throw new Error('Check that all selected papers are held and available.')
    const ready = latest.rows.filter(r => r.ready && !r.released && (!participant || r.participant === participant))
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

  const exportReports = action => call('Preparing download', signal => command({action, ...(checked.length ? {participants:checked} : {})},signal), payload => {
    if(action === 'pdf_bundle') downloadExamReport(payload,'academic-reports-' + group)
    else {
      const url = URL.createObjectURL(new Blob([Uint8Array.from(atob(payload.xlsx), c => c.charCodeAt(0))], {type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'}))
      const link = document.createElement('a'); link.href=url; link.download=payload.filename; document.body.append(link); link.click(); link.remove(); setTimeout(()=>URL.revokeObjectURL(url),1000)
    }
  }, 'Could not download reports.')
  const withdraw = participant => {
    const reason = window.prompt('Withdraw this report from the camper portal. Enter the reason:')
    if (!reason || !window.confirm('Withdraw the released report?')) return
    call('Withdrawing', async signal => {
      await command({action:'withdraw',participants:[participant],reason,confirmed:true},signal)
      return getOperationsData(endpoint + '?group=' + group,{signal})
    },payload=>{hydrate(payload);setNotice('Report withdrawn.')},'Could not withdraw report.')
  }
  const history = row => call('Publication history',signal=>getOperationsData(endpoint+'?group='+group+'&history='+row.participant,{signal}),payload=>setPublicationHistory({name:row.name,events:payload.events}), 'Publication history unavailable.')
  const remarks = row => {
    const text=window.prompt('Academic remarks (leave blank for automatic remarks)',row.result.remarks || '')
    if(text === null) return
    call('Saving remarks',async signal=>{
      await command({action:'remarks',participant:row.participant,remarks:text},signal)
      return getOperationsData(endpoint + '?group=' + group,{signal})
    },hydrate,'Could not save remarks.')
  }
  const countReady = data?.rows.filter(row => !row.released && row.ready).length || 0
  const countReleased = data?.rows.filter(row => row.released).length || 0
  const countPending = data ? data.rows.length-countReady-countReleased : 0
  const completeRows = (data?.rows || []).filter(r=>!r.historical && r.result.percentage!=null)
  const classAverage = completeRows.length ? (completeRows.reduce((sum,r)=>sum+Number(r.result.percentage),0)/completeRows.length).toFixed(2) : null
  const subjectAverages = new Map()
  for(const row of data?.rows || []) if(!row.historical) for(const item of row.result.subjects || []) if(item.score!=null) {
    const values=subjectAverages.get(item.name)||[];values.push(Number(item.score));subjectAverages.set(item.name,values)
  }
  const valid = selected.length + oral.length > 0 && selected.length + oral.length <= 12 && reviewed &&
    oral.every(c => c.name.trim() && c.subject.trim() && Number(c.total) > 0 && Number(c.total) <= 10000) &&
    selected.every(exam => mappings[exam]?.combined ? mappings[exam].label.trim() : mappings[exam]?.digest && mappings[exam].ranges.length && mappings[exam].ranges.every(r =>
      r.subject.trim() && r.start !== '' && r.end !== '' && Number.isInteger(Number(r.start)) && Number.isInteger(Number(r.end)) && Number(r.end) >= Number(r.start))) &&
    (gradingMode !== 'weighted' || (selected.every(exam=>Number(paperMaxima[exam])>0) &&
      [...selected.map(exam=>'paper:'+exam),...oral.map(c=>'manual:'+c.name)].every(key=>Number(componentWeights[key])>0) &&
      Math.round([...selected.map(exam=>'paper:'+exam),...oral.map(c=>'manual:'+c.name)].reduce((sum,key)=>sum+Number(componentWeights[key]),0)*100)===10000))
  const addAssessment = (subject='', kind='Oral') => {
    const original = subject ? kind + ' ' + subject : ''
    let name = original
    for (let number=2; oral.some(c => c.name.toLowerCase() === name.toLowerCase()); number++) name = original + ' ' + number
    setOral([...oral,{name,subject,kind,total:''}]); setReviewed(false)
  }
  const patchAssessment = (index,fields) => { setOral(oral.map((c,j) => index === j ? {...c,...fields} : c)); setReviewed(false) }
  const presetClass = String(data?.class || '').toLowerCase().replace(/[^a-z]/g,'')
  const preset = Number(data?.year) === 2026 ? {dawah:[90,30,20],tahdheebupper:[70,50,0],tahdheeblower:[50,50,0]}[presetClass] : null
  const usePreset = () => {
    if (!preset || data.papers.length !== 1 || data.version) return
    const exam = data.papers[0].exam
    setSelected([exam]); setMappings(old=>({...old,[exam]:old[exam] || {combined:true,label:'Combined CBT'}}))
    setOral([{name:'Qur’an Oral',subject:'Qur’an',kind:'Oral',total:'100'},...(preset[2]?[{name:'Fiqh Oral',subject:'Fiqh',kind:'Oral',total:'50'}]:[])])
    setGradingMode('weighted'); setPaperMaxima({[exam]:String(preset[0])})
    setComponentWeights({['paper:'+exam]:'50','manual:Qur’an Oral':String(preset[1]),...(preset[2]?{'manual:Fiqh Oral':String(preset[2])}:{})}); setReviewed(false)
  }
  const legacyDraft = data && data.version > 0 && !data.subject_mode && !data.locked
  const mappingLocked = data?.has_published && data?.subject_mode
  if (deniedUI) return null
  return <section className="ed-card ed-gradebook">
    <div className="ed-bar"><h2>Academic Report Centre</h2><button className="ed-btn" onClick={() => { if (!hasDrafts || window.confirm('Discard unsaved marks?')) onClose() }}>Back to exams</button></div>
    <label>Camp class<select value={group} disabled={Boolean(busy)} onChange={event => {
      if (hasDrafts && !window.confirm('Discard unsaved marks?')) return
      setDrafts({}); setPreviews({}); setMappings({}); setReviewed(false); pending.current?.abort(); pending.current = null; setData(null); warn(''); setNotice(''); setSearch('')
      chooseGroup(event.target.value)
    }}><option value="">Choose class</option>{classes.map(c => <option key={c.id} value={c.id}>{c.year} · {c.name}</option>)}</select></label>
    {group && !data && <div className="ed-actions"><span>{error || 'Preparing gradebook…'}</span>
      {error && <button className="ed-btn" onClick={refresh}>Refresh</button>}</div>}
    {data && <>
      <div className="ed-grade-counts">
        <span><strong>{data.rows.filter(r=>!r.historical).length}</strong>Campers</span>
        <span><strong>{data.rows.filter(r=>Object.keys(r.cbt_states || {}).length && Object.values(r.cbt_states).every(v=>v==='completed')).length}</strong>CBT complete</span>
        <span><strong>{data.rows.filter(r=>data.oral_components.length && data.oral_components.every(c=>r.oral_marks[c.id]!=null)).length}</strong>Oral complete</span>
        <span><strong>{countReady}</strong>Ready</span><span><strong>{countPending}</strong>Incomplete</span><span><strong>{countReleased}</strong>Released</span>
      </div>
      <details className="ed-grade-scale"><summary>Class performance {classAverage!=null && `· ${classAverage} / 100`}</summary>
        <small>Overall average of {completeRows.length} complete reports</small>
        <ul>{[...subjectAverages].map(([name,values])=><li key={name}>{name}: {(values.reduce((a,b)=>a+b,0)/values.length).toFixed(2)} / 100 · {values.length} graded</li>)}</ul>
      </details>
      <div className="ed-actions">
        {(!data.locked || revising) && <button className="ed-btn" disabled={Boolean(busy) || hasDrafts} onClick={() => { configure(!configuration); if (revising) setRevising(false) }}>{configuration ? 'Hide setup' : 'Assessment setup'}</button>}
        {data.locked && !revising && <button className="ed-btn" disabled={Boolean(busy) || hasDrafts} onClick={() => {setRevising(true);configure(true);setReviewed(false)}}>Add later assessment</button>}
        <button className="ed-btn" disabled={Boolean(busy) || hasDrafts} onClick={refresh}>Refresh grades</button>
        <button className="ed-btn" disabled={Boolean(busy) || hasDrafts || !data.version} onClick={() => pdf()}>Download class PDF</button>
        <button className="ed-btn" disabled={Boolean(busy) || hasDrafts || !data.version} onClick={()=>exportReports('pdf_bundle')}>Download {checked.length ? 'selected' : 'all'} reports</button>
        <button className="ed-btn" disabled={Boolean(busy) || hasDrafts || !data.version} onClick={()=>exportReports('xlsx')}>Excel results</button>
        <button className="ed-btn ed-primary" disabled={Boolean(busy) || hasDrafts || !countReady || legacyDraft || revising} onClick={()=>release()}>Review &amp; release results</button>
        {hasDrafts && <button className="ed-btn" disabled={Boolean(busy)} onClick={() => setDrafts({})}>Discard unsaved marks</button>}
      </div>
      {data.unavailable.length > 0 && <p className="ed-note" role="alert">Selected CBT papers unavailable or results not held: {data.unavailable.join(', ')}. No scores assumed.</p>}
      {legacyDraft && <p className="ed-note">Assign subjects to the existing draft before releasing a school report. Saved marks remain intact.</p>}
      {data.has_published && !data.locked && <p className="ed-note">Revision in progress. Previously published results stay visible until you release each completed revision.</p>}
      {configuration && (!data.locked || revising) && <section className="ed-grade-config">
        {revising && <p className="ed-note">Add a new assessment for a revised report. Existing published marks and results remain unchanged until explicit release.</p>}
        {preset && !data.version && data.papers.length===1 && <button className="ed-btn" onClick={usePreset}>Use DIC 2026 class weights</button>}
        <h3>CBT subjects</h3>
        {data.papers.length ? <div className="ed-grade-checks">{data.papers.map(paper => <label key={paper.exam}>
          <input type="checkbox" checked={selected.includes(paper.exam)} disabled={Boolean(busy) || data.has_published}
            onChange={e => {setReviewed(false);setSelected(e.target.checked ? [...selected, paper.exam] : selected.filter(id => id !== paper.exam));if(e.target.checked && !previews[paper.exam]) loadPaper(paper.exam)}}/>{paper.title}
        </label>)}</div> : <small>No CBT papers linked to this class.</small>}
        {selected.map(exam => { const paper=data.papers.find(p=>p.exam===exam);return paper && <SubjectMapping key={exam} paper={paper} mapping={mappings[exam]}
          preview={previews[exam]} load={()=>loadPaper(exam)} change={value=>changeMapping(exam,value)} busy={Boolean(busy)} locked={mappingLocked}/> })}
        <div className="ed-bar"><h3>Oral &amp; written assessments</h3><button className="ed-btn" disabled={Boolean(busy) || selected.length + oral.length >= 12} onClick={() => addAssessment()}>+ Add assessment</button></div>
        <div className="ed-actions ed-quick-oral">{["Fiqh","Hadith","Qur’an"].map(subject => <button key={subject} className="ed-btn" disabled={Boolean(busy) || selected.length + oral.length >= 12}
          onClick={() => addAssessment(subject)}>+ Oral {subject}</button>)}</div>
        {oral.map((component,i) => {
          const old = data.oral_components.some(c => c.id === component.id && (c.added_revision ?? 0) <= (data.published_revision ?? -1)) && data.has_published
          return <div key={component.id || i} className="ed-oral-field ed-manual-assessment">
            <label>Subject<input aria-label={'Assessment subject ' + (i+1)} maxLength="80" placeholder="Qur’an" value={component.subject} disabled={Boolean(busy) || old && data.subject_mode}
              onChange={e => patchAssessment(i,{subject:e.target.value})}/></label>
            <label>Type<select value={component.kind} disabled={Boolean(busy) || old && data.subject_mode} aria-label={'Assessment type ' + (i+1)}
              onChange={e => patchAssessment(i,{kind:e.target.value})}><option>Oral</option><option>Written</option><option>Practical</option><option>Manual</option></select></label>
            <label>Assessment name<input aria-label={'Oral assessment ' + (i+1)} maxLength="80" placeholder="Oral recitation" value={component.name} disabled={Boolean(busy) || old}
              onChange={e => patchAssessment(i,{name:e.target.value})}/></label>
            <label>Maximum marks<input type="number" min=".01" step=".01" max="10000" value={component.total} disabled={Boolean(busy) || old}
              onChange={e => patchAssessment(i,{total:e.target.value})}/></label>
            <button className="ed-btn" aria-label={'Remove oral assessment ' + (i+1)} disabled={Boolean(busy) || old} onClick={() => {setOral(oral.filter((_,j) => i !== j));setReviewed(false)}}>Remove</button>
          </div>
        })}
        <details className="ed-grade-scale"><summary>Grade boundaries</summary>
          <div>{Object.keys(DEFAULT_SCALE).map(letter=><label key={letter}>{letter}<input type="number" min="0" max="100" step=".01" value={scale[letter]} disabled={Boolean(busy) || letter === 'F' || mappingLocked}
            onChange={e=>{setScale({...scale,[letter]:e.target.value});setReviewed(false)}}/></label>)}</div>
          <label>Overall grading<select value={gradingMode} disabled={mappingLocked} onChange={e=>{setGradingMode(e.target.value);setReviewed(false)}}><option value="subjects">Equal or weighted subject average</option><option value="raw">Legacy raw marks</option><option value="weighted">Assessment percentages (total 100%)</option></select></label>
          {gradingMode === 'weighted' && <div>
            {selected.map(exam=><div key={exam}><strong>{data.papers.find(p=>p.exam===exam)?.title}</strong><label>Maximum marks<input type="number" min=".01" step=".01" value={paperMaxima[exam]||''} disabled={mappingLocked} onChange={e=>{setPaperMaxima(old=>({...old,[exam]:e.target.value}));setReviewed(false)}}/></label><label>Weight (%)<input type="number" min=".01" max="100" step=".01" value={componentWeights['paper:'+exam]||''} disabled={mappingLocked} onChange={e=>{setComponentWeights(old=>({...old,['paper:'+exam]:e.target.value}));setReviewed(false)}}/></label></div>)}
            {oral.map((c,i)=><label key={i}>{c.name || 'Assessment'} weight (%)<input type="number" min=".01" max="100" step=".01" value={componentWeights['manual:'+c.name]||''} disabled={mappingLocked} onChange={e=>{setComponentWeights(old=>({...old,['manual:'+c.name]:e.target.value}));setReviewed(false)}}/></label>)}
          </div>}
          {gradingMode === 'subjects' && [...new Set([...Object.values(mappings).flatMap(m=>(m.ranges||[]).map(r=>r.subject)),...oral.map(c=>c.subject)].filter(Boolean).map(v=>v.normalize("NFKC").replace(/[’‘]/g,"'").toLowerCase()))].map(subject=><div key={subject}><strong>{subject}</strong>
            <label>Subject weight<input type="number" min=".01" step=".01" value={subjectWeights[subject] ?? '1'} disabled={mappingLocked} onChange={e=>{setSubjectWeights(old=>({...old,[subject]:e.target.value}));setReviewed(false)}}/></label>
            {['CBT','Oral','Written','Practical','Manual'].map(kind=><label key={kind}>{kind} weight (optional)<input type="number" min=".01" step=".01" value={assessmentWeights[subject]?.[kind] ?? ''} disabled={mappingLocked} onChange={e=>{setAssessmentWeights(old=>{const next={...(old[subject]||{})};if(e.target.value)next[kind]=e.target.value;else delete next[kind];const all={...old};if(Object.keys(next).length)all[subject]=next;else delete all[subject];return all});setReviewed(false)}}/></label>)}
          </div>)}
        </details>
        <label className="ed-mapping-confirm"><input type="checkbox" checked={reviewed} disabled={Boolean(busy)} onChange={e=>setReviewed(e.target.checked)}/>I confirm the subject assignments and grade scale.</label>
        <p>Individual CBT scores stay private. Release the completed combined report when ready.</p>
        <button className="ed-btn ed-primary" disabled={!valid || Boolean(busy)} onClick={saveConfig}>{revising ? 'Start revised report' : 'Save assessments'}</button>
      </section>}
      {publicationHistory && <section className="ed-grade-config"><div className="ed-bar"><strong>{publicationHistory.name} · Publication history</strong><button className="ed-btn" onClick={()=>setPublicationHistory(null)}>Close</button></div>
        {publicationHistory.events.length ? publicationHistory.events.map((event,i)=><p key={i}>{event.reference || 'Previous report'} · Released {event.released_at}{event.withdrawn_at && ` · Withdrawn ${event.withdrawn_at} · ${event.reason}`}</p>):<p>No issued report history.</p>}
      </section>}
      {data.version > 0 && <>
        <BulkExamMarks group={Number(group)} version={data.version} components={data.oral_components} roster={data.rows.filter(r=>!r.historical).map(({participant,name,house,camper_id})=>({participant,name,house,camper_id}))} disabled={Boolean(busy) || hasDrafts || configuration} onSaved={refresh} onOpenChange={setBulkOpen}/>
        <label>Find camper<input type="search" placeholder="Name, ID or house" value={search} onChange={e => setSearch(e.target.value)}/></label>
        <label>Status<select value={statusFilter} onChange={e=>setStatusFilter(e.target.value)}><option value="all">All</option><option value="ready">Ready</option><option value="pending">Incomplete</option><option value="released">Released</option></select></label>
        <div className="ed-grade-rows">{data.rows.filter(row => [row.name,row.camper_id,row.house].some(value=>String(value||'').toLowerCase().includes(search.trim().toLowerCase())) && (statusFilter==='all'||statusFilter==='ready'&&row.ready&&!row.released||statusFilter==='released'&&row.released||statusFilter==='pending'&&!row.released&&!row.ready)).map(row =>
          <GradeRow key={group + ':' + row.participant + ':' + (row.released ? 'released' : 'draft')} row={row} components={data.oral_components} busy={Boolean(busy)} save={save} pdf={pdf} release={release} withdraw={withdraw} remarks={remarks} history={history} checked={checked.includes(row.participant)} select={()=>setChecked(old=>old.includes(row.participant)?old.filter(id=>id!==row.participant):[...old,row.participant])}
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
