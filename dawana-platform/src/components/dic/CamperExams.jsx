import { downloadExamReport } from '../../services/examReport.js'
import { examRead } from '../../services/examRead.js'
import { useEffect, useRef, useState } from 'react'
import { participantRequest } from '../../services/participantApi'

const endpoint = '/exams/'
const date = value => new Date(value).toLocaleString('en-NG', { dateStyle: 'medium', timeStyle: 'short' })

function Exam({ item, exam, name }) {
  const [data, setData] = useState(null)
  const [waking, setWaking] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)
  const pending = useRef(null)

  async function run(action) {
    if (pending.current) return
    const controller = new AbortController()
    pending.current = controller
    setBusy(true)
    setWaking(false)
    setError(false)
    try {
      const send = () => participantRequest(endpoint, { item, exam, action }, { signal: controller.signal })
      const response = action === 'status'
        ? await examRead('status', send, controller.signal, () => { setData(null); setWaking(true) })
        : await send()
      if (controller.signal.aborted) return
      if (action === 'report') return downloadExamReport(response, exam)
      if (action === 'launch') {
        const url = new URL(response.url)
        if (url.protocol !== 'https:' || url.pathname !== '/take-exam/portal') throw new Error()
        window.location.assign(url.href)
      } else setData(response)
    } catch {
      if (!controller.signal.aborted) { setError(true); setData(null) }
    } finally {
      if (pending.current === controller) { pending.current = null; setBusy(false) }
    }
  }
  useEffect(() => {
    run('status')
    const refresh = () => { if (!document.hidden) run('status') }
    window.addEventListener('pageshow', refresh)
    document.addEventListener('visibilitychange', refresh)
    const timer = setInterval(refresh, 60000)
    return () => {
      pending.current?.abort()
      pending.current = null
      window.removeEventListener('pageshow', refresh)
      document.removeEventListener('visibilitychange', refresh)
      clearInterval(timer)
    }
  }, [exam, item])

  if (error) return <p role="alert">Exam unavailable. <button className="cp-text-button" onClick={() => run('status')}>Try again</button></p>
  if (!data) return <p role="status">{waking ? 'Madaar is starting up. Checking again automatically…' : 'Checking exam access…'}</p>
  const { state, result, availability } = data
  const canEnter = availability?.can_resume || availability?.can_start
  const submitted = ['submitted', 'expired'].includes(state)
  return <article aria-busy={busy}>
    <h3>{data.title}</h3>
    <p>{name} · {data.minutes} minutes</p>
    {data.starts && <p>Opens {date(data.starts)}</p>}
    {data.ends && <p>Closes {date(data.ends)}</p>}
    {state === 'open' ? <>
        {canEnter ? <><p>Use your camper account. Show your live hall code to the invigilator before starting.</p>
          <button className="button" disabled={busy} onClick={() => run('launch')}>Start exam</button></>
          : <p>{availability?.message || 'Exam not yet open.'}</p>}
      </> : state === 'closed' ? <p>Exam access closed</p>
      : <>
        {result ? <p role="status"><strong>{result.marks} / {result.total} · {result.percentage}% · {result.grade}</strong></p>
          : <p>{submitted ? 'Submitted · Awaiting result release' : state === 'registered' ? 'Ready for hall check' : state.replaceAll('_', ' ')}</p>}
        {result && <button type="button" className="button" disabled={busy} onClick={() => run('report')}>Download report sheet (PDF)</button>}
        {canEnter && <p>In the hall, show your ID and the live code on your device to the invigilator.
          Stay on the exam screen once you start. Repeated interruptions can submit your answers automatically.</p>}
        {canEnter ? <button className="button" disabled={busy} onClick={() => run('launch')}>
          {availability?.can_resume ? "Resume exam" : "Start exam"}
        </button> : !submitted && <p>{availability?.message || 'Please check with your supervisor.'}</p>}
      </>}
    <button type="button" className="cp-text-button" disabled={busy} onClick={() => run('status')}>Refresh</button>
  </article>
}

export default function CamperExams({ item, name }) {
  const [open, setOpen] = useState(true)
  const [exams, setExams] = useState(null)
  const [selected, select] = useState(null)
  const [retry, setRetry] = useState(0)
  useEffect(() => {
    if (!open) return
    const controller = new AbortController()
    participantRequest(endpoint + '?item=' + item, undefined, { signal: controller.signal })
      .then(data => { if (!controller.signal.aborted) setExams(data.exams) })
      .catch(() => { if (!controller.signal.aborted) setExams(false) })
    return () => controller.abort()
  }, [item, retry, open])
  if (!open) return <section className="cp-card"><div className="cp-card-title">
    <h2>Exams</h2><button className="cp-text-button" onClick={() => setOpen(true)}>My exams &amp; results →</button>
  </div></section>
  return <section className="cp-card" id="exams">
    <div className="cp-card-title"><h2>Exams</h2><button className="cp-text-button" onClick={() => {
      setOpen(false); setExams(null); select(null)
    }}>Close</button></div>
    {exams === false ? <button className="cp-text-button" onClick={() => setRetry(retry + 1)}>Retry exams</button>
      : !exams ? <p>Checking your class…</p>
      : !exams.length ? <p>No exams listed for your class yet.</p>
      : selected ? <><button className="cp-text-button" onClick={() => select(null)}>All exams</button>
        <Exam key={selected} item={item} exam={selected} name={name} /></>
      : exams.map(row => <p key={row.exam}><button className="cp-text-button" onClick={() => select(row.exam)}>{row.title} →</button></p>)}
  </section>
}
