import {useEffect, useRef, useState} from 'react'
import {postOperationsData} from '../../services/operationsApi.js'
import './bulk-exam-marks.css'

const endpoint = '/exam-results/bulk/'
const MAX_BYTES = 512 * 1024
function readBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).split(',')[1])
    reader.onerror = () => reject(new Error('Could not read this file.'))
    reader.readAsDataURL(file)
  })
}

function downloadWorkbook(payload) {
  const bytes = Uint8Array.from(atob(payload.xlsx), c => c.charCodeAt(0))
  const url = URL.createObjectURL(new Blob([bytes], {type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'}))
  const link = document.createElement('a')
  link.href = url
  link.download = 'dic-class-marks.xlsx'
  document.body.append(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export default function BulkExamMarks({group, version, components, onSaved, disabled = false}) {
  const [open, setOpen] = useState(false)
  const [selected, setSelected] = useState([])
  const [upload, setUpload] = useState(null)
  const [preview, setPreview] = useState(null)
  const [pending, setPending] = useState('')
  const [message, setMessage] = useState('')
  const fileInput = useRef(null)
  const generation = useRef(0)
  const request = useRef(null)
  const componentKey = (components || []).map(c => c.id).join(':')
  const current = (components || []).filter(c => selected.includes(c.id))
  function invalidate() {
    generation.current++
    request.current?.abort()
    request.current = null
    setPreview(null)
    setUpload(null)
    setPending('')
    setMessage('')
    if (fileInput.current) fileInput.current.value = ''
  }
  useEffect(() => {
    invalidate()
    setSelected((components || []).map(c => c.id))
    setOpen(false)
    // Component IDs and the authoritative gradebook version bind every preview.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [group, version, componentKey])
  useEffect(() => {
    const clear = () => { invalidate(); setOpen(false); setSelected([]) }
    window.addEventListener('operations-private-cleared', clear)
    window.addEventListener('operations-session-expired', clear)
    window.addEventListener('pagehide', clear)
    return () => {
      generation.current++
      request.current?.abort()
      window.removeEventListener('operations-private-cleared', clear)
      window.removeEventListener('operations-session-expired', clear)
      window.removeEventListener('pagehide', clear)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  async function call(action, fields = {}) {
    if (disabled || pending || !current.length) return
    const epoch = generation.current
    const controller = new AbortController()
    request.current = controller
    setPending(action)
    setMessage('')
    if (action === 'preview') setPreview(null)
    try {
      const response = await postOperationsData(endpoint, {
        group, version, action, components: current.map(c => c.id), ...fields,
      }, {signal: controller.signal})
      if (epoch !== generation.current) return
      if (action === 'template') downloadWorkbook(response)
      if (action === 'preview') setPreview(response)
      if (action === 'save') {
        invalidate()
        setOpen(false)
        onSaved?.(response)
      }
    } catch (error) {
      if (epoch === generation.current) setMessage(error?.message || 'Could not process the marks. Try again.')
    } finally {
      if (epoch === generation.current) {setPending(''); request.current = null}
    }
  }
  async function choose(event) {
    const file = event.target.files?.[0]
    invalidate()
    if (!file) return
    const ext = file.name.split('.').pop()?.toLowerCase()
    if (!['csv', 'xlsx'].includes(ext) || file.size > MAX_BYTES) {
      setMessage('Use an Excel .xlsx or UTF-8 CSV file up to 512 KB.')
      return
    }
    const epoch = generation.current
    setPending('reading')
    try {
      const content = await readBase64(file)
      if (epoch !== generation.current) return
      const fields = {format: ext, content}
      setUpload(fields)
      setPending('')
      // call receives the same selected assessment snapshot; a changed
      // selection, class or version invalidates the in-flight request.
      await call('preview', fields)
    } catch {
      if (epoch === generation.current) {
        setPending('')
        setMessage('Could not read this file. Choose it again.')
      }
    }
  }
  if (!version || !components?.length) return null
  return <section className="ed-bulk-marks" aria-label="Bulk manual marks">
    <div className="ed-bar"><h3>Bulk oral / written marks</h3>
      <button type="button" className="ed-btn" disabled={disabled || Boolean(pending)} aria-expanded={open}
        onClick={() => {if(open) invalidate(); setOpen(!open)}}>{open ? 'Close upload' : 'Upload marks'}</button></div>
    {open && <div className="ed-bulk-body">
      <p className="ed-note">Select assessments, download the template or use a name-and-score sheet. Blank cells keep existing marks; 0 records zero. No results are published here.</p>
      <fieldset className="ed-bulk-select" disabled={disabled || Boolean(pending)}><legend>Assessments to import</legend>
        {components.map(c => <label key={c.id}><input type="checkbox" checked={selected.includes(c.id)}
          onChange={e => { invalidate(); setSelected(old => e.target.checked ? [...old,c.id] : old.filter(id => id !== c.id)) }}/>{c.name} / {c.total}</label>)}
      </fieldset>
      <div className="ed-actions">
        <button className="ed-btn" type="button" disabled={disabled || !!pending || !current.length} onClick={() => call('template')}>{pending==='template'?'Preparing…':'Download class template'}</button>
        <label className="ed-btn">Choose Excel / CSV
          <input ref={fileInput} type="file" accept=".csv,.xlsx" disabled={disabled || !!pending || !current.length} onChange={choose} aria-label="Choose marks file"/>
        </label>
      </div>
      {pending && pending!=='template' && <p role="status">{pending==='save'?'Saving marks…':'Checking spreadsheet…'}</p>}
      {message && <p className="ed-note" role="alert">{message}</p>}
      {preview && <>
        <p role="status"><strong>{preview.rows.length} campers · {preview.cells} changed marks</strong>{preview.blanks ? ' · blank cells unchanged' : ''}</p>
        {preview.errors.length>0 && <div role="alert" className="ed-note"><strong>Correct these rows and upload again.</strong>
          <ul>{preview.errors.map((error,i)=><li key={i}>Row {error.row}: {error.message}</li>)}</ul></div>}
        {preview.rows.length>0 && <div className="ed-bulk-preview"><table><thead><tr><th>Camper</th><th>Changes</th></tr></thead>
          <tbody>{preview.rows.map(row=><tr key={row.participant}><td>{row.name}</td><td>
            {current.filter(c=>Object.hasOwn(row.changes,c.id)).map(c=><div key={c.id}>{c.name}: {row.previous[c.id] ?? '—'} → <strong>{row.changes[c.id]}</strong> / {c.total}</div>)}</td></tr>)}</tbody>
        </table></div>}
        <button className="ed-btn ed-primary" type="button" disabled={disabled || !!pending || !preview.token || !upload}
          onClick={() => call('save',{...upload, token:preview.token, confirmed:true})}>Save {preview.cells} marks (private)</button>
      </>}
    </div>}
  </section>
}
