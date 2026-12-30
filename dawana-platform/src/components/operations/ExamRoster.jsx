import { useEffect, useState } from 'react'
import { getOperationsData } from '../../services/operationsApi'

export default function ExamRoster() {
  const [exams, setExams] = useState([])
  const [exam, choose] = useState('')
  const [data, setData] = useState(null)
  const [retry, refresh] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    setData(null)
    getOperationsData('/exams/' + (exam ? '?exam=' + exam : ''), { signal: controller.signal })
      .then(payload => {
        if (controller.signal.aborted) return
        if (!exam) setExams(payload.exams)
        setData(payload)
      }).catch(() => { if (!controller.signal.aborted) setData(false) })
    return () => controller.abort()
  }, [exam, retry])
  const rows = data?.rows || []
  return <section className="operations-panel">
    <h1>Exams</h1>
    <label>Exam <select value={exam} onChange={e => { setData(null); choose(e.target.value) }}>
      <option value="">Choose an exam</option>
      {exams.map(row => <option key={row.exam} value={row.exam}>{row.title}</option>)}
    </select></label>
    <button className="button" onClick={() => refresh(retry + 1)}>Refresh</button>
    {data === false && <p role="alert">Exam information unavailable. Try refreshing.</p>}
    {data === null && <p role="status">Checking exams…</p>}
    {data?.exams?.length === 0 && <p>No exams connected.</p>}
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
