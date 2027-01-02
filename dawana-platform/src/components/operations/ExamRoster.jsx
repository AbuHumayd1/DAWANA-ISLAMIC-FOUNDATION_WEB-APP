import PaperWizard from './PaperWizard.jsx'
import CombinedExamResults from './CombinedExamResults.jsx'
import { downloadExamReport } from '../../services/examReport.js'
import { examRead } from '../../services/examRead.js'
import './exam-roster.css'
import { useEffect, useRef, useState } from 'react'
import { getOperationsData, postOperationsData } from '../../services/operationsApi'

const workspace = 'https://madaar.pages.dev/app/exams'
const groupName = group => group ? group.year + ' · ' + group.name : 'Inactive class'
const formatRemaining = seconds => Math.floor(seconds / 60) + 'm ' + seconds % 60 + 's'

export default function ExamRoster() {
  const [uploading, setUploading] = useState(false)
  const [started, setStarted] = useState(false)
  const [combined, setCombined] = useState(false)
  const [reportSearch, setReportSearch] = useState('')
  const openReports = (name = '') => { setReportSearch(name); setCombined(true) }
  const [reportBusy, setReportBusy] = useState(false)
  const [allResultsYear, setAllResultsYear] = useState('')
  const [allResultsBusy, setAllResultsBusy] = useState(false)
  const [allResultsError, setAllResultsError] = useState('')
  const [index, setIndex] = useState(null)
  const [papers, setPapers] = useState(null)
  const [exam, choose] = useState('')
  const [paper, selectPaper] = useState('')
  const [group, selectGroup] = useState('')
  const [data, setData] = useState(null)
  const [retry, refresh] = useState(0)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [reinstating, setReinstating] = useState(null)
  const [reason, setReason] = useState('')
  const pending = useRef(null)
  const sessionDenied = useRef(false)
  useEffect(() => {
    const clear = () => { sessionDenied.current = true; pending.current?.abort(); setData(false); setIndex(false); setPapers(false); setCombined(false); setReportSearch(''); setReinstating(null); setReason(''); setAllResultsError(''); setAllResultsBusy(false); setMessage('Exam information unavailable. Try refreshing.') }
    window.addEventListener('operations-private-cleared', clear)
    window.addEventListener('operations-session-expired', clear)
    return () => {
      pending.current?.abort()
      window.removeEventListener('operations-private-cleared', clear)
      window.removeEventListener('operations-session-expired', clear)
    }
  }, [])
  useEffect(() => {
    if (sessionDenied.current) return
    const controller = new AbortController()
    const { signal } = controller
    setIndex(null)
    setPapers(null)
    function load(path, save, catalogue = false) {
      const fetchPage = () => getOperationsData(path, { signal })
      const result = catalogue
        ? examRead('catalogue', fetchPage, signal, () => setPapers('waking'))
        : fetchPage()
      result
        .then(payload => { if (!signal.aborted && !sessionDenied.current) save(payload) })
        .catch(() => { if (!signal.aborted && !sessionDenied.current) save(false) })
    }
    load('/exams/', setIndex)
    load('/exams/?catalogue=1', setPapers, true)
    return () => controller.abort()
  }, [retry])
  useEffect(() => {
    setData(null); setReinstating(null); setReason('')
    if (!exam || sessionDenied.current) return
    const controller = new AbortController()
    const { signal } = controller
    examRead('roster', () => getOperationsData('/exams/?exam=' + exam, { signal }), signal, () => setData('waking'))
      .then(payload => { if (!signal.aborted && !sessionDenied.current) setData(payload) })
      .catch(() => { if (!signal.aborted && !sessionDenied.current) setData(false) })
    return () => controller.abort()
  }, [exam, retry])

  const exams = index?.exams || []
  const classes = index?.classes || []
  const available = (papers?.papers || []).filter(row => !exams.some(e => e.exam === row.exam))
  const selected = available.find(row => String(row.exam) === paper)
  const target = classes.find(row => String(row.id) === group)
  const linked = exams.find(row => String(row.exam) === exam)
  const rows = data?.rows || []

  async function change(row, classId, action) {
    if (pending.current) return
    const label = groupName(classes.find(c => c.id === classId))
    const prompt = action === 'delete'
      ? 'Delete ' + row.title + '? This removes it from the camper portal and archives the unused exam in Madaar. Exams with started attempts cannot be deleted.'
      : action === 'open'
        ? 'Open exam access for ' + row.title + ' in ' + label + '? Madaar controls the start time.'
        : 'Close entry for ' + row.title + '? Existing campers retain exam and result access.'
    if (!window.confirm(prompt)) return
    const controller = new AbortController()
    pending.current = controller
    setBusy(true)
    setMessage('')
    try {
      await postOperationsData('/exams/', { action, exam: row.exam, group: classId, confirmed: true }, { signal: controller.signal })
      if (controller.signal.aborted) return
      choose(action === 'delete' ? '' : String(row.exam))
      selectGroup('')
      selectPaper('')
      setMessage(action === 'delete' ? 'Exam deleted. Upload a corrected paper when ready.' : action === 'open' ? 'Exam access opened for ' + label + '.' : 'New entry closed.')
    } catch (error) {
      if (!controller.signal.aborted) setMessage(error.status === 400 ? 'Change refused. An exam with attempts or manual candidates cannot be deleted.' : 'Change unconfirmed. Check the refreshed list before retrying.')
    } finally {
      if (!controller.signal.aborted) {
        pending.current = null
        setBusy(false)
        setData(null)
        refresh(n => n + 1)
      }
    }
  }
  async function printScores() {
    if (!linked || pending.current) return
    const controller = new AbortController()
    pending.current = controller
    setReportBusy(true); setMessage('')
    try {
      const report = await postOperationsData('/exams/', { action: 'print_scores', exam: linked.exam }, { signal: controller.signal })
      if (!controller.signal.aborted) downloadExamReport(report, linked.exam, 'scores')
    } catch {
      if (!controller.signal.aborted) setMessage('Could not prepare score PDF. Try again.')
    } finally {
      if (pending.current === controller) { pending.current = null; setReportBusy(false) }
    }
  }
  async function downloadAllResults(year) {
    if (!year || pending.current || sessionDenied.current) return
    const controller = new AbortController()
    pending.current = controller
    setAllResultsBusy(true); setAllResultsError('')
    try {
      const report = await postOperationsData('/exam-results/', { action: 'all_class_pdf', year: Number(year) }, { signal: controller.signal })
      if (!controller.signal.aborted && !sessionDenied.current) downloadExamReport(report, 'all-classes-' + year, 'results')
    } catch (error) {
      if (!controller.signal.aborted && !sessionDenied.current) {
        setAllResultsError(error.status === 400 || error.status === 503 ? error.message : 'Could not download all results. Try again.')
      }
    } finally {
      if (pending.current === controller) { pending.current = null; setAllResultsBusy(false) }
    }
  }
  async function holdResults() {
    if (!linked || pending.current || !window.confirm('Hold individual CBT scores from campers until cumulative results are released?')) return
    const controller = new AbortController()
    pending.current = controller
    setBusy(true); setMessage('')
    try {
      const result = await postOperationsData('/exams/', { action: 'result_policy', exam: linked.exam, operation: 'hold' }, { signal: controller.signal })
      if (!controller.signal.aborted && result.held) {
        setData(previous => ({ ...previous, held: true }))
        setMessage('Individual results held. Staff can still view and print grades.')
      }
    } catch {
      if (!controller.signal.aborted) setMessage('Could not confirm the setting. Refresh before retrying.')
    } finally {
      if (pending.current === controller) { pending.current = null; setBusy(false) }
    }
  }
  function chooseReinstatement(row) {
    setReinstating(row); setReason(''); setMessage('')
  }
  async function reinstateExam() {
    if (!linked || !reinstating || !reason || pending.current || !data?.held) return
    const controller = new AbortController()
    pending.current = controller
    setBusy(true); setMessage('')
    try {
      const outcome = await postOperationsData('/exams/', { action: 'reinstate', exam: linked.exam,
        entry: reinstating.entry, expected_attempt: reinstating.reinstatement.attempt,
        reason, confirmed: true }, { signal: controller.signal })
      if (!controller.signal.aborted) {
        setMessage('Exam reinstated. ' + formatRemaining(outcome.remaining_seconds) + ' restored. Open the hall if needed and have the camper enter again immediately.')
        setReinstating(null); setReason(''); refresh(n => n + 1)
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        setMessage(error.status === 400 ? error.message : 'Reinstatement unconfirmed. Refresh the roster before retrying.')
        setReinstating(null); setReason(''); refresh(n => n + 1)
      }
    } finally {
      if (pending.current === controller) { pending.current = null; setBusy(false) }
    }
  }
  const connecting = papers === null || papers === 'waking'
  const years = [...new Set(classes.map(c => c.year))].sort((a,b) => b-a)
  const exportYear = years.includes(Number(allResultsYear)) ? Number(allResultsYear) : years[0]
  const submitted = rows.filter(row => ['submitted', 'expired'].includes(row.state)).length
  return <section className="exam-desk">
    <div className="ed-bar ed-screen">
      <h1>Exams</h1>
      <div className="ed-actions">
        {!!classes.length && !combined && <button className="ed-btn ed-primary" onClick={() => openReports()}>Academic Report Centre</button>}
        {!!years.length && <div className="ed-actions">
          {years.length > 1 && <select aria-label="Results camp edition" value={exportYear} disabled={allResultsBusy}
            onChange={e => setAllResultsYear(e.target.value)}>{years.map(year => <option key={year} value={year}>DIC {year}</option>)}</select>}
          <button className="ed-btn" disabled={allResultsBusy || reportBusy || busy} onClick={() => downloadAllResults(exportYear)}>
            {allResultsBusy ? 'Preparing results…' : 'Download all results (PDF)'}
          </button>
        </div>}
        <span className="ed-status" role="status" data-state={connecting ? 'waiting' : papers ? 'ready' : 'error'}>
          {connecting ? 'Connecting to Madaar' : papers ? 'Madaar connected' : 'Madaar unavailable'}
        </span>
        <button className="ed-btn" disabled={busy || (connecting && index !== false)}
          onClick={() => { sessionDenied.current = false; setData(null); setMessage(''); refresh(n => n + 1) }}>
          <Icon name="refresh"/>Refresh
        </button>
      </div>
    </div>
    {allResultsError && <p className="ed-note ed-screen" role="alert">{allResultsError}</p>}
    {combined ? <CombinedExamResults classes={classes} initialClass={linked?.class} initialSearch={reportSearch} onClose={() => { setCombined(false); setReportSearch('') }}/> : <>
    <div className="ed-hero ed-screen">
      <PaperArt/>
      <h2>Create a class exam</h2>
      <p>Combine teachers’ papers, check the answers and publish here.</p>
      <div className="ed-actions">
        <button className="ed-btn ed-create" disabled={!classes.length} onClick={() => { setStarted(true); setUploading(!uploading) }}>
          <Icon name="upload"/>{uploading ? 'Hide upload' : 'Upload papers'}
        </button>
        <a className="ed-btn ed-upload" href={workspace} target="_blank" rel="noreferrer">
          Advanced setup in Madaar<Icon name="external"/>
        </a>
      </div>
    </div>
    <div className="ed-screen" hidden={!uploading}>
      {started && <PaperWizard groups={classes}
        send={(body, signal) => postOperationsData('/exams/', body, { signal })}
        onPublished={row => {
          setStarted(false)
          setUploading(false)
          choose(String(row.exam))
          setMessage(row.title + ' · ' + row.count + ' questions. Eligible campers can enter directly. Open the hall code when campers are seated.')
          refresh(n => n + 1)
        }}/>}
    </div>
    {message && <p className="ed-note ed-screen" role="status">{message}</p>}
    {index === null && <p role="status">Loading camp classes…</p>}
    {index === false && <p role="alert">Couldn’t load classes. Refresh to retry.</p>}
    {index && <div className="ed-grid ed-screen">
      <section className="ed-card">
        <h2><Icon name="class"/>Open exam access</h2>
        {!classes.length && <p>No active classes. Check Camp Classes before opening exam access.</p>}
        {!available.length && years.map(year => <div key={year}>
          <div className="ed-label">{year} classes</div>
          <div className="ed-tags">{classes.filter(c => c.year === year).map(c => <span key={c.id}>{c.name}</span>)}</div>
        </div>)}
        {connecting && <p className="ed-note" role="status">{papers === 'waking'
          ? 'Madaar is starting up. This can take about two minutes. We’ll check again automatically.'
          : 'Checking for available papers…'}</p>}
        {papers === false && <p role="alert">Couldn’t reach Madaar. Select Refresh to try again.</p>}
        {papers?.papers && !available.length && <p className="ed-note">{exams.length ? 'All available papers are linked.' : 'No papers ready yet.'} Enable Quick Exam access in Madaar, then refresh here.</p>}
        {!!available.length && <>
          <label>Paper<select disabled={busy} value={selected ? paper : ''} onChange={e => { selectPaper(e.target.value); selectGroup('') }}>
            <option value="">Choose a paper</option>
            {available.map(row => <option key={row.exam} value={row.exam}>{row.title} · #{row.exam}</option>)}
          </select></label>
          {selected && <p>{selected.questions} questions · {selected.minutes} minutes · {selected.status}
            {selected.status !== 'scheduled' && ' · Schedule in Madaar before starting'}</p>}
          <label>Camp class<select disabled={busy} value={target ? group : ''} onChange={e => selectGroup(e.target.value)}>
            <option value="">Choose a class</option>
            {classes.map(row => <option key={row.id} value={row.id}>{groupName(row)}</option>)}
          </select></label>
          <button className="ed-btn ed-primary" disabled={busy || !selected || !target} onClick={() => change(selected, target.id, 'open')}>Open exam access</button>
        </>}
      </section>
      <section className="ed-card">
        <h2><Icon name="chart"/>Exams and results</h2>
        {!exams.length ? <div className="ed-empty">
          <Icon name="paper"/><strong>No exams connected</strong>
          <p>Publish a class exam to track campers, submissions and published scores here.</p>
        </div> : <>
          <label>Exam<select aria-label="Exam" disabled={busy} value={linked ? exam : ''} onChange={e => { setMessage(''); setData(null); choose(e.target.value) }}>
            <option value="">Choose an exam</option>
            {exams.map(row => <option key={row.exam} value={row.exam}>{row.title} · {groupName(classes.find(c => c.id === row.class))} · #{row.exam}</option>)}
          </select></label>
          {linked && <>
            <div className="ed-actions">
              <a className="ed-btn" href={workspace + '/' + linked.exam} target="_blank" rel="noreferrer">Manage in Madaar<Icon name="external"/></a>
              {linked.open === false ? <><span>New entry closed</span>
                {papers?.papers?.some(p => p.exam === linked.exam) && <button className="ed-btn" disabled={busy} onClick={() => change(linked, linked.class, 'open')}>Reopen entry</button>}</>
                : <button className="ed-btn" disabled={busy} onClick={() => change(linked, linked.class, 'close')}>Close new entry</button>}
              {data?.can_delete && <button className="ed-btn ed-danger" disabled={busy}
                onClick={() => change(linked, linked.class, 'delete')}>Delete exam</button>}
            </div>
            {data?.rows && typeof data.held === 'boolean' && <div className="ed-result-policy">
              <strong>{data.held ? 'Individual results held' : 'Individual result release enabled'}</strong>
              {!data.held && <button className="ed-btn ed-primary" disabled={busy} onClick={holdResults}>Hold results</button>}
              <button className="ed-btn" onClick={() => openReports()}>Open academic report sheets</button>
            </div>}
            {data?.rows && linked && <SharedHall key={exam} exam={linked.exam} accessOpen={linked.open !== false} />}
            {data?.rows && linked.open !== false && <ExamOnlyAccess key={exam} row={linked} />}
            {data === 'waking' && <p role="status">Reconnecting to the exam register…</p>}
            {data === false && <p role="alert">Exam information unavailable. Try refreshing.</p>}
            {data === null && <p role="status">Checking exam entries…</p>}
          </>}
        </>}
      </section>
    </div>}
    {linked && data?.rows && <section className="ed-card ed-register">
      <div className="ed-bar"><div><h2>{data.title}</h2><p>{groupName(classes.find(c => c.id === linked.class))} · CBT register only</p></div>
        <button className="ed-btn ed-primary ed-screen" onClick={() => openReports()}>Full academic report sheets</button>
        <button className="ed-btn ed-screen" disabled={reportBusy} onClick={printScores}>{reportBusy ? "Preparing PDF…" : "Download CBT scores (staff)"}</button>
      </div>
      <div className="ed-counts">
        <span><strong>{rows.length}</strong>Entered</span>
        <span><strong>{submitted}</strong>Submitted</span>
        <span><strong>{rows.filter(row => row.result).length}</strong>Graded</span>
      </div>
      {reinstating && <section className="ed-screen ed-card" aria-label="Confirm reinstate exam">
        <div className="ed-bar"><div><h3>Reinstate {reinstating.name}</h3><p>{formatRemaining(reinstating.reinstatement.remaining_seconds)} remaining · saved answers retained</p></div><button type="button" className="ed-btn" disabled={busy} onClick={() => { setReinstating(null); setReason('') }}>Cancel</button></div>
        <div className="ed-actions" aria-label="Reason for early submission">{[['accidental_submit', 'Accidental submission'], ['accidental_exit', 'Accidental exit'], ['device_failure', 'Device failure']].map(([value, label]) => <button type="button" className={'ed-btn ' + (reason === value ? 'ed-primary' : '')} aria-pressed={reason === value} disabled={busy} key={value} onClick={() => setReason(value)}>{label}</button>)}</div>
        <p>Verify the camper is present and ready. Once confirmed, their remaining timer starts immediately.</p>
        <button type="button" className="ed-btn ed-primary" disabled={busy || !reason} onClick={reinstateExam}>Confirm &amp; reinstate</button>
      </section>}
      {!rows.length ? <p>No campers have entered yet.</p> : <table><thead><tr><th>Camper</th><th>Status</th><th>Score (staff)</th></tr></thead>
        <tbody>{rows.map(({ name, state, result, entry, reinstatement }, i) => <tr key={entry || i}>
          <td>{name}</td><td>{state.replaceAll('_', ' ')}</td><td>{result ? result.marks + ' / ' + result.total + ' · ' + result.percentage + '%' : '—'}
            <button className="ed-btn ed-primary ed-screen" onClick={() => openReports(name)}>Find academic report</button>
            {result && entry && <ReportButton exam={linked.exam} entry={entry}/>}
            {data.held && entry && reinstatement && <button type="button" className="ed-btn ed-screen" disabled={busy} onClick={() => chooseReinstatement({ name, entry, reinstatement })}>Reinstate exam</button>}</td>
        </tr>)}</tbody></table>}
    </section>}
    </>}
  </section>
}

const paths = {
  plus: 'M12 5v14M5 12h14',
  external: 'M6 18 18 6M7 6h11v11',
  upload: 'M12 15V3m-5 5 5-5 5 5M4 14v6h16v-6',
  refresh: 'M20 11a8 8 0 1 0-2 6M20 4v7h-7',
  help: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M9 9a3 3 0 1 1 5 2.2c-1.5 1-2 1.3-2 2.8m0 3h.01',
  down: 'm6 9 6 6 6-6',
  class: 'm2 9 10-5 10 5-10 5zM6 11v5q6 5 12 0v-5m4-2v7',
  chart: 'M4 3v17h17M9 15v-4m5 4V5m5 10V8',
  paper: 'M5 2h9l5 5v15H5zM14 2v6h5M9 12h6m-6 4h4',
}

function Icon({ name }) {
  return <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d={paths[name]}/></svg>
}

function PaperArt() {
  return <svg aria-hidden="true" className="ed-art" viewBox="0 0 330 230" fill="none">
    <g stroke="#9ad6b6" opacity=".23">{[72,94,116,138,160].map(r => <circle key={r} cx="185" cy="121" r={r}/>)}</g>
    <rect x="108" y="50" width="108" height="141" rx="9" transform="rotate(-12 162 120)" fill="#86bda4"/>
    <g transform="rotate(9 180 112)">
      <rect x="128" y="38" width="108" height="146" rx="9" fill="#fffdf2"/>
      <path d="M145 58h51" stroke="#18543e" strokeWidth="7" strokeLinecap="round"/>
      <path d="M143 71h75" stroke="#bfd2bf" strokeWidth="3"/>
      {[89,114,139].map(y => <g key={y} transform={'translate(150 '+y+')'}>
        <circle r="6" stroke="#3d8267" strokeWidth="2"/>
        <path d="M15 0h48m-48 7h33" stroke="#aec8bb" strokeWidth="3" strokeLinecap="round"/>
      </g>)}
      <path d="m146 88 4 4 9-11m-13 33 4 4 9-11" stroke="#1c7753" strokeWidth="3"/>
    </g>
    <g transform="rotate(34 228 137)">
      <rect x="218" y="69" width="18" height="111" rx="4" fill="#edbe5c"/>
      <path d="M218 177h18l-9 22z" fill="#f9dfae"/><path d="m224 192 3 7 3-7" fill="#192e26"/>
      <path d="M218 84h18" stroke="#ffeac2" strokeWidth="6"/><path d="M231 88v89" stroke="#c98932" strokeWidth="5"/>
    </g>
  </svg>
}

function SharedHall({ exam, accessOpen }) {
  const [hall, setHall] = useState(null)
  const [busy, setBusy] = useState('')
  const [message, setMessage] = useState('')
  const pending = useRef(null)

  async function run(operation) {
    if (pending.current) return
    const controller = new AbortController()
    pending.current = controller
    setBusy(operation)
    setMessage('')
    // Hide a code immediately on rotate/close until Madaar confirms the change.
    if (operation === 'rotate' || operation === 'close') setHall(null)
    try {
      const result = await postOperationsData('/exams/', { action: 'hall_code', exam, operation },
        { signal: controller.signal, reuseCsrf: true })
      if (!controller.signal.aborted) setHall(result)
    } catch (error) {
      if (!controller.signal.aborted) {
        setHall(null)
        setMessage(error.status === 400 && error.message ? error.message : 'Could not verify the hall code. Refresh code to check.')
      }
    } finally {
      if (pending.current === controller) { pending.current = null; setBusy('') }
    }
  }
  useEffect(() => {
    run('status')
    const clear = () => { pending.current?.abort(); pending.current = null; setBusy(''); setHall(null); setMessage('') }
    window.addEventListener('operations-session-expired', clear)
    window.addEventListener('operations-private-cleared', clear)
    window.addEventListener('pagehide', clear)
    return () => { pending.current?.abort(); pending.current = null; window.removeEventListener('operations-session-expired', clear); window.removeEventListener('operations-private-cleared', clear); window.removeEventListener('pagehide', clear) }
  }, [exam])
  useEffect(() => {
    if (!hall?.hall_open) return
    const remaining = Date.parse(hall.hall_expires_at) - Date.now()
    if (!Number.isFinite(remaining) || remaining <= 0) { setHall(null); return }
    const timer = setTimeout(() => { setHall(null); setMessage('Hall code expired. Open a new code if needed.') }, remaining)
    return () => clearTimeout(timer)
  }, [hall])
  const opened = hall?.hall_open === true && Date.parse(hall.hall_expires_at) > Date.now()
  return <section className="ed-hall ed-shared-hall ed-screen" aria-label="Shared hall code">
    <div className="ed-bar"><h3>Hall code</h3><span className="ed-hall-private">Admin only</span></div>
    {opened ? <><div className="ed-hall-code" aria-label="Current five-digit hall code">{hall.hall_code}</div>
      <p>Announce only to campers physically present. Expires {new Date(hall.hall_expires_at).toLocaleTimeString('en-NG', {hour:'2-digit',minute:'2-digit',timeZone:'Africa/Lagos'})} WAT.</p></>
      : <p>Check campers in the hall before announcing the code.</p>}
    <div className="ed-actions">
      {!opened && accessOpen && <button className="ed-btn ed-primary" disabled={Boolean(busy)} onClick={() => run('open')}>{busy === 'open' ? 'Opening…' : 'Open hall'}</button>}
      {opened && accessOpen && <button className="ed-btn" disabled={Boolean(busy)} onClick={() => run('rotate')}>New code</button>}
      {opened && <button className="ed-btn ed-danger" disabled={Boolean(busy)} onClick={() => run('close')}>Close hall</button>}
      <button className="ed-btn" disabled={Boolean(busy)} onClick={() => run('status')}>{busy === 'status' ? 'Checking…' : 'Refresh code'}</button>
    </div>
    {message && <p role="alert">{message}</p>}
  </section>
}

function ExamOnlyAccess({ row }) {
  const [active, setActive] = useState(Boolean(row.exam_only_enabled))
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const pending = useRef(null)
  const input = useRef(null)
  const url = 'https://madaar.pages.dev/take-exam/dic?exam=' + row.exam
  useEffect(() => {
    setActive(Boolean(row.exam_only_enabled))
  }, [row.exam_only_enabled])
  useEffect(() => {
    const clear = () => { pending.current?.abort(); pending.current = null; setActive(false); setBusy(false); setNotice('') }
    window.addEventListener('operations-private-cleared', clear)
    window.addEventListener('operations-session-expired', clear)
    window.addEventListener('pagehide', clear)
    return () => { pending.current?.abort(); window.removeEventListener('operations-private-cleared', clear); window.removeEventListener('operations-session-expired', clear); window.removeEventListener('pagehide', clear) }
  }, [row.exam])
  async function change() {
    if (pending.current) return
    if (!window.confirm(active ? 'Disable camper-ID exam entry?' : 'Enable camper-ID and hall-code entry? Verify camper IDs in person before announcing the code. Individual CBT results will be held.')) return
    const controller = new AbortController()
    pending.current = controller
    setBusy(true); setNotice('')
    try {
      const result = await postOperationsData('/exams/', { action: 'exam_only_access', exam: row.exam, operation: active ? 'disable' : 'enable', confirmed: true }, { signal: controller.signal, reuseCsrf: true })
      if (!controller.signal.aborted) setActive(result.enabled === true)
    } catch {
      if (!controller.signal.aborted) setNotice('Could not confirm the change. Refresh before trying again.')
    } finally {
      if (pending.current === controller) { pending.current = null; setBusy(false) }
    }
  }
  async function copy() {
    try { await navigator.clipboard.writeText(url); setNotice('Exam link copied.') }
    catch { input.current?.select(); setNotice('Select and copy the exam link.') }
  }
  return <section className="ed-hall ed-screen" aria-label="Exam-only entry">
    <h3>Exam-only entry</h3>
    <p>Camper ID + hall code. No portal password.</p>
    <button className={'ed-btn ' + (active ? '' : 'ed-primary')} disabled={busy} onClick={change}>{active ? 'Disable exam-only entry' : 'Enable exam-only entry'}</button>
    {active && <>
      <label>Exam link<input ref={input} value={url} readOnly onFocus={event => event.target.select()}/></label>
      <div className="ed-actions"><button className="ed-btn ed-primary" onClick={copy}>Copy exam-only link</button><a className="ed-btn" href={url} target="_blank" rel="noreferrer">Open link</a></div>
      <p>Open the hall above and verify IDs in person.</p>
    </>}
    {notice && <p role="status">{notice}</p>}
  </section>
}

function ReportButton({ exam, entry }) {
  const [state, set] = useState('')
  const pending = useRef(null)
  useEffect(() => () => pending.current?.abort(), [exam, entry])
  async function download() {
    const controller = new AbortController()
    pending.current = controller
    set('busy')
    try {
      const data = await postOperationsData('/exams/', { action: 'report', exam, entry }, { signal: controller.signal })
      if (!controller.signal.aborted) {
        downloadExamReport(data, exam, entry)
        set('')
      }
    } catch {
      if (!controller.signal.aborted) set('error')
    }
  }
  return <div className="ed-screen">
    <button className="ed-btn" disabled={state === 'busy'} onClick={download}>
      {state === 'busy' ? 'Preparing…' : 'CBT score PDF'}
    </button>
    {state === 'error' && <p role="alert">CBT score PDF unavailable. Refresh the register.</p>}
  </div>
}
