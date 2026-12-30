import { examRead } from '../../services/examRead.js'
import './exam-roster.css'
import { useEffect, useRef, useState } from 'react'
import { getOperationsData, postOperationsData } from '../../services/operationsApi'

const workspace = 'https://madaar.pages.dev/app/exams'
const groupName = group => group ? group.year + ' · ' + group.name : 'Inactive class'

export default function ExamRoster() {
  const [index, setIndex] = useState(null)
  const [papers, setPapers] = useState(null)
  const [exam, choose] = useState('')
  const [paper, selectPaper] = useState('')
  const [group, selectGroup] = useState('')
  const [data, setData] = useState(null)
  const [retry, refresh] = useState(0)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const pending = useRef(null)
  useEffect(() => () => pending.current?.abort(), [])
  useEffect(() => {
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
        .then(payload => { if (!signal.aborted) save(payload) })
        .catch(() => { if (!signal.aborted) save(false) })
    }
    load('/exams/', setIndex)
    load('/exams/?catalogue=1', setPapers, true)
    return () => controller.abort()
  }, [retry])
  useEffect(() => {
    setData(null)
    if (!exam) return
    const controller = new AbortController()
    const { signal } = controller
    examRead('roster', () => getOperationsData('/exams/?exam=' + exam, { signal }), signal, () => setData('waking'))
      .then(payload => { if (!signal.aborted) setData(payload) })
      .catch(() => { if (!signal.aborted) setData(false) })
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
    const prompt = action === 'open'
      ? 'Open registration for ' + row.title + ' in ' + label + '? This fixes the class for this paper. Madaar controls the start time.'
      : 'Close registration for ' + row.title + '? Registered campers retain exam and result access.'
    if (!window.confirm(prompt)) return
    const controller = new AbortController()
    pending.current = controller
    setBusy(true)
    setMessage('')
    try {
      await postOperationsData('/exams/', { action, exam: row.exam, group: classId }, { signal: controller.signal })
      if (controller.signal.aborted) return
      choose(String(row.exam))
      selectGroup('')
      selectPaper('')
      setMessage(action === 'open' ? 'Registration opened for ' + label + '.' : 'Registration closed.')
    } catch {
      if (!controller.signal.aborted) setMessage('Change unconfirmed. Check the refreshed list before retrying.')
    } finally {
      if (!controller.signal.aborted) {
        pending.current = null
        setBusy(false)
        setData(null)
        refresh(n => n + 1)
      }
    }
  }
  return <section className="operations-panel">
    <h1>Exams</h1>
    <div className="exam-tools">
      <div className="exam-actions">
        <a className="button" href={workspace + '/new'} target="_blank" rel="noreferrer">Create exam in Madaar ↗</a>
        <a href={workspace} target="_blank" rel="noreferrer">Upload to an existing exam ↗</a>
        <button type="button" disabled={busy} onClick={() => { setData(null); setMessage(''); refresh(n => n + 1) }}>Refresh</button>
      </div>
      <details><summary>How to add teachers’ papers</summary>
        <ol>
          <li>In Madaar, choose Daarul Islam Camp and select Quick Exam when creating each class paper. The delivery method is fixed.</li>
          <li>Open Questions → Upload questions. Add one .docx at a time to the same exam. Review the answers or attach a separate .docx, .xlsx or .csv key. Approve and attach each batch.</li>
          <li>Enable Quick Exam access, return here and refresh. Choose the paper and class to open registration.</li>
          <li>Review and schedule in Madaar before campers start. Release results there when ready.</li>
        </ol>
      </details>
      {message && <p role="status">{message}</p>}
      {index === null && <p role="status">Checking classes…</p>}
      {index === false && <p role="alert">Couldn’t load classes. Refresh to retry.</p>}
      {index && <>
        <h2>New registration</h2>
        {!available.length && <p>{classes.length ? "Available classes · " + classes.map(groupName).join(" · ") : "No active classes. Check Camp Classes before opening registration."}</p>}
        {papers === null && <p role="status">Checking Madaar…</p>}
        {papers === false && <p role="alert">Couldn’t reach Madaar. Refresh to retry.</p>}
        {papers === 'waking' && <p role="status">Madaar is starting up. Checking again automatically…</p>}
        {papers?.papers && !available.length && <p>No new papers ready for registration. Upload a paper in Madaar and enable Quick Exam access, then refresh.</p>}
        {!!available.length && <>
          <div className="exam-actions">
            <label>Paper<select disabled={busy} value={paper} onChange={e => { selectPaper(e.target.value); selectGroup('') }}>
              <option value="">Choose a paper</option>
              {available.map(row => <option key={row.exam} value={row.exam}>{row.title} · #{row.exam}</option>)}
            </select></label>
            <label>Camp class<select disabled={busy} value={group} onChange={e => selectGroup(e.target.value)}>
              <option value="">Choose a class</option>
              {classes.map(row => <option key={row.id} value={row.id}>{groupName(row)}</option>)}
            </select></label>
            <button className="button" disabled={busy || !selected || !target} onClick={() => change(selected, target.id, 'open')}>Open registration</button>
          </div>
          {selected && <p>{selected.questions} questions · {selected.minutes} minutes · {selected.status}
            {selected.status !== 'scheduled' && ' · Schedule in Madaar before starting'}</p>}
        </>}
        <h2>Registrations and results</h2>
        {!exams.length ? <p>No exams connected.</p> : <div className="exam-actions">
          <label>Exam<select disabled={busy} value={exam} onChange={e => { setMessage(''); setData(null); choose(e.target.value) }}>
            <option value="">Choose an exam</option>
            {exams.map(row => <option key={row.exam} value={row.exam}>{row.title} · {groupName(classes.find(c => c.id === row.class))}</option>)}
          </select></label>
          {linked && <>
            <a href={workspace + '/' + linked.exam} target="_blank" rel="noreferrer">Manage in Madaar ↗</a>
            {linked.open === false ? <><span>Registration closed</span>
              {papers?.papers?.some(p => p.exam === linked.exam) && <button disabled={busy} onClick={() => change(linked, linked.class, 'open')}>Reopen registration</button>}</>
              : <button disabled={busy} onClick={() => change(linked, linked.class, 'close')}>Close registration</button>}
          </>}
        </div>}
      </>}
    </div>
    {data === 'waking' && <p role="status">Reconnecting to the exam register…</p>}
    {data === false && <p role="alert">Exam information unavailable. Try refreshing.</p>}
    {exam && data === null && <p role="status">Checking registrations…</p>}
    {data?.rows && <>
      <h2>{data.title}</h2>
      <p>{rows.length} registered · {rows.filter(row => ['submitted','expired'].includes(row.state)).length} submitted · {rows.filter(row => row.result).length} results released</p>
      <button onClick={() => window.print()}>Print or save PDF</button>
      <div style={{ overflowX: 'auto' }}><table><thead><tr><th>Camper</th><th>Status</th><th>Published score</th></tr></thead>
        <tbody>{rows.map(({ name, state, result }, i) => <tr key={i}>
          <td>{name}</td><td>{state.replaceAll('_', ' ')}</td><td>{result ? result.marks + ' / ' + result.total + ' · ' + result.percentage + '%' : '—'}</td>
        </tr>)}</tbody></table></div>
    </>}
  </section>
}
