import { useEffect, useRef, useState } from 'react'
import { downloadExamReport } from '../../services/examReport.js'
import { participantRequest, primeParticipantCsrf } from '../../services/participantApi'
import { subscribeParticipantSessionClosed, participantSessionClosed } from '../../services/participantSession'
import { useCamperRead } from './CamperReadContext'
import './CamperExams.css'

const endpoint = '/exams/'

function currentTheme(button) {
  const theme = button.closest('[data-theme]')?.dataset.theme || document.documentElement.dataset.theme
  return ['light', 'dark'].includes(theme) ? theme :
    window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

function ExamIcon() {
  return <svg aria-hidden="true" viewBox="0 0 24 24" width="23" height="23" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
    <path d="M6 3h8l4 4v14H6zM14 3v5h4M9 12h6M9 16h6"/>
  </svg>
}

function ExamEntry({ item, row, csrf }) {
  const [data, setData] = useState(null)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [visible, setVisible] = useState(false)
  const [denied, setDenied] = useState(false)
  const pending = useRef(null)

  useEffect(() => {
    const clear = () => {
      pending.current?.abort()
      setData(null)
      setVisible(false)
      setDenied(true)
    }
    const dispose = subscribeParticipantSessionClosed(clear)
    window.addEventListener('participant-session-expired', clear)
    window.addEventListener('participant-private-denied', clear)
    return () => {
      pending.current?.abort()
      dispose()
      window.removeEventListener('participant-session-expired', clear)
      window.removeEventListener('participant-private-denied', clear)
    }
  }, [])

  async function run(action, theme) {
    if (pending.current || denied || participantSessionClosed()) return
    const controller = new AbortController()
    pending.current = controller
    setBusy(action)
    setError('')
    if (action === 'status') setVisible(true)
    try {
      const csrfToken = await csrf.current?.catch(() => null)
      controller.signal.throwIfAborted()
      // Only the launch request is needed to enter. Its server guard remains authoritative.
      const response = await participantRequest(endpoint, { item, exam: row.exam, action },
        { signal: controller.signal, csrfToken })
      if (controller.signal.aborted || participantSessionClosed()) return
      if (action === 'report') return downloadExamReport(response, row.exam)
      if (action === 'launch') {
        const url = new URL(response.url)
        if (url.protocol !== 'https:' || url.pathname !== '/take-exam/portal') throw new Error()
        url.searchParams.set('theme', theme)
        window.location.assign(url.href)
      } else setData(response)
    } catch (failure) {
      if (!controller.signal.aborted) {
        if ([401,403].includes(failure.status)) { setData(null); setDenied(true) }
        else setError(failure.status === 400 && failure.message
          ? failure.message : action === 'launch' ? 'Could not open the exam. Try again.' : 'Could not check results. Try again.')
      }
    } finally {
      if (pending.current === controller) { pending.current = null; setBusy('') }
    }
  }

  if (denied) return null
  const submitted = ['submitted', 'expired'].includes(data?.state)
  const canEnter = !submitted
  const resume = data?.availability?.can_resume || row.open === false
  return <article className="cp-exam-entry" aria-busy={Boolean(busy)}>
    <div className="cp-exam-entry-main">
      <div className="cp-exam-icon"><ExamIcon/></div>
      <div className="cp-exam-copy"><h3>{row.title}</h3><small>{row.open === false ? 'Entry closed · existing attempts only' : 'Enter with your hall code'}{data?.minutes ? ' · ' + data.minutes + ' min' : ''}</small></div>
      <div className="cp-exam-actions">
        {canEnter && <button className="cp-exam-primary" disabled={Boolean(busy)}
          onClick={event => run('launch', currentTheme(event.currentTarget))}>{busy === 'launch' ? 'Opening…' : resume ? 'Resume exam' : 'Enter exam'}</button>}
        <button className="cp-exam-secondary" disabled={Boolean(busy)} onClick={() => visible ? setVisible(false) : run('status')} aria-expanded={visible}>{visible ? 'Hide status' : row.results_held ? 'Check status' : 'Results'}</button>
      </div>
    </div>
    {visible && <div className="cp-exam-result">
      {data?.result && !row.results_held ? <><strong>{data.result.marks} / {data.result.total} · {data.result.percentage}% · {data.result.grade}</strong>
        <button className="cp-exam-secondary" disabled={Boolean(busy)} onClick={() => run('report')}>{busy === 'report' ? 'Preparing…' : 'Download report'}</button></>
        : <><span role="status">{busy === 'status' && !data ? 'Checking results…' : submitted ? (row.results_held ? 'Submitted · see Final assessment result above after release' : 'Submitted · awaiting result release') : data?.availability?.message || (data ? 'No published result yet.' : '')}</span>
          <button className="cp-exam-secondary" disabled={Boolean(busy)} onClick={() => run('status')}>Refresh results</button></>}
    </div>}
    {error && <p className="cp-exam-error" role="alert">{error}</p>}
  </article>
}

export default function CamperExams({ item }) {
  const state = useCamperRead(endpoint + '?item=' + encodeURIComponent(item), { poll: 60000 })
  const csrf = useRef(null)
  useEffect(() => {
    const controller = new AbortController()
    // Warm CSRF in parallel with local exam-list GET. The token is scoped to
    // this mounted camper, never cached in storage or reused after logout.
    const warm = () => { csrf.current = primeParticipantCsrf(AbortSignal.any([controller.signal, AbortSignal.timeout(10000)])).catch(() => null) }
    const clear = () => { csrf.current = null; controller.abort() }
    if (!participantSessionClosed()) warm()
    const dispose = subscribeParticipantSessionClosed(clear)
    window.addEventListener('participant-private-denied', clear)
    window.addEventListener('participant-session-expired', clear)
    return () => { clear(); dispose(); window.removeEventListener('participant-private-denied', clear); window.removeEventListener('participant-session-expired', clear) }
  }, [item])
  const exams = state.data?.exams
  const combined = state.data?.combined
  const [reportBusy, setReportBusy] = useState(false)
  const [reportError, setReportError] = useState('')
  const reportPending = useRef(null)
  useEffect(() => {
    const clear = () => { reportPending.current?.abort(); reportPending.current = null; setReportError(''); setReportBusy(false) }
    const dispose = subscribeParticipantSessionClosed(clear)
    window.addEventListener('participant-private-denied', clear)
    window.addEventListener('participant-session-expired', clear)
    return () => { dispose(); clear(); window.removeEventListener('participant-private-denied', clear); window.removeEventListener('participant-session-expired', clear) }
  }, [item])
  async function combinedPDF() {
    if (reportPending.current || participantSessionClosed()) return
    const controller = new AbortController()
    reportPending.current = controller
    setReportBusy(true); setReportError('')
    try {
      const csrfToken = await csrf.current?.catch(() => null)
      controller.signal.throwIfAborted()
      const response = await participantRequest(endpoint, { item, action: 'combined_report' }, { signal: controller.signal, csrfToken })
      if (!controller.signal.aborted && !participantSessionClosed()) downloadExamReport(response, 'academic-report')
    } catch {
      if (!controller.signal.aborted) setReportError('Unable to download the report. Try again.')
    } finally {
      if (reportPending.current === controller) { reportPending.current = null; setReportBusy(false) }
    }
  }
  return <section className="cp-card cp-exams" id="exams" aria-labelledby="cp-exams-heading">
    <div className="cp-exam-heading"><h2 id="cp-exams-heading">Exams</h2></div>
    {combined && <article className="cp-exam-entry cp-final-result">
      <h3>Final assessment result</h3>
      {combined.state === 'released' && combined.result ? <>
        <small>{combined.result.year} · {combined.result.class}</small>
        {combined.current_pending && <p>Your new class result is still awaiting release.</p>}
        {combined.revision_pending && <p>A revised report is awaiting release. Your last published result is shown below.</p>}
        <div className="cp-final-summary"><div><small>Overall score</small><strong className="cp-final-score">{combined.result.score ?? combined.result.percentage} / 100</strong></div>
          {combined.result.grade && <div className="cp-final-grade"><small>Grade</small><strong>{combined.result.grade}</strong></div>}</div>
        <small>{combined.result.position != null && <>Class position: {combined.result.position} · </>}Raw marks: {combined.result.marks} / {combined.result.total}</small>
        {combined.result.subjects ? <div className="cp-result-breakdown">
          {combined.result.subjects.map((subject,i) => <div key={i}><span>{subject.name}<small>{subject.marks} / {subject.total} raw</small></span>
            <strong>{subject.score} / 100 · {subject.grade}</strong></div>)}</div>
          : <div className="cp-result-breakdown">{combined.result.components.map((component,i) =>
            <div key={i}><span>{component.name}</span><strong>{component.marks} / {component.total}</strong></div>)}</div>}
        {combined.result.remarks && <p>{combined.result.remarks}</p>}
        <button className="cp-exam-primary" disabled={reportBusy} onClick={combinedPDF}>{reportBusy ? 'Preparing…' : 'Download academic report sheet'}</button>
      </> : <p>Results will appear after they are released.</p>}
      {reportError && <p role="alert">{reportError}</p>}
    </article>}
    {state.error ? <div className="cp-exam-empty"><span role="alert">Exams unavailable.</span><button className="cp-exam-secondary" onClick={state.retry}>Retry</button></div>
      : !exams ? <div className="cp-exam-skeleton" role="status" aria-label="Preparing exams"><span/><span/></div>
      : !exams.length ? <p className="cp-exam-empty">No exams for your class yet.</p>
      : exams.map(row => <ExamEntry key={item + ':' + row.exam} item={item} row={row} csrf={csrf}/>)}
  </section>
}
