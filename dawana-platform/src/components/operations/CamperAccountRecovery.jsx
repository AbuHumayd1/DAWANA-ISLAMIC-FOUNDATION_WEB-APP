import { useEffect, useRef, useState } from 'react'
import { postOperationsData } from '../../services/operationsApi'

const endpoint = '/camper-account-recovery/'

export default function CamperAccountRecovery() {
  const [query, setQuery] = useState(''), [rows, setRows] = useState(null), [more, setMore] = useState(false)
  const [selected, setSelected] = useState(null), [confirmed, setConfirmed] = useState(false)
  const [result, setResult] = useState(null), [busy, setBusy] = useState(false), [error, setError] = useState(''), [copied, setCopied] = useState(false)
  const pending = useRef(null)
  function clearPrivate() {
    pending.current?.abort(); pending.current = null
    setRows(null); setMore(false); setSelected(null); setConfirmed(false); setResult(null); setCopied(false); setError(''); setBusy(false)
  }
  useEffect(() => {
    const clearAll = () => { clearPrivate(); setQuery('') }
    const hide = () => { if (document.hidden) clearAll() }
    document.addEventListener('visibilitychange', hide)
    window.addEventListener('pagehide', clearAll)
    window.addEventListener('blur', clearAll)
    window.addEventListener('operations-session-expired', clearAll)
    return () => {
      pending.current?.abort()
      document.removeEventListener('visibilitychange', hide)
      window.removeEventListener('pagehide', clearAll)
      window.removeEventListener('blur', clearAll)
      window.removeEventListener('operations-session-expired', clearAll)
    }
  }, [])
  async function run(path, body, receive) {
    if (pending.current) return
    const controller = new AbortController(); pending.current = controller
    setError(''); setResult(null); setCopied(false); setBusy(true)
    try {
      const value = await postOperationsData(path, body, { signal: controller.signal, cache: 'no-store' })
      if (!controller.signal.aborted) receive(value)
    } catch (failure) {
      if (!controller.signal.aborted) { setSelected(null); setConfirmed(false); setRows(null); setError(failure.message) }
    } finally {
      if (pending.current === controller) { pending.current = null; setBusy(false) }
    }
  }
  function search(event) {
    event.preventDefault(); if (pending.current || query.trim().length < 2) return
    clearPrivate(); run(endpoint+'search/', { query: query.trim() }, value => {setRows(value.results); setMore(value.more)})
  }
  function select(row) {
    setSelected(row); setConfirmed(false); setResult(null); setCopied(false); setError('')
  }
  function recover(action) {
    if (!selected || !confirmed || pending.current) return
    run(endpoint, { selection: selected.selection, action, identity_confirmed: true }, value => {
      setResult(value)
      if (action === 'reset') { setRows(null); setSelected(null); setConfirmed(false) }
    })
  }
  async function copy() {
    if (!result) return
    const value = `Username: ${result.username}${result.temporary_password ? `\nTemporary password: ${result.temporary_password}` : ''}`
    try { await navigator.clipboard.writeText(value); setCopied(true) }
    catch { setError('Clipboard unavailable. Read or copy the details privately from the screen.') }
  }
  return <div className="ops-page camper-recovery" aria-label="Camper Account Recovery">
    <div className="ops-page-heading"><div><span className="ops-eyebrow">CAMPER SUPPORT</span><h1>Camper Account Recovery</h1><p>Search for the camper, confirm the account owner in person, then retrieve or reset sign-in details.</p></div></div>
    <section className="ops-panel" aria-label="Find camper"><form onSubmit={search} className="ops-filterbar"><label className="ops-form-field camper-recovery-search">Camper name, registration reference or participant ID<input value={query} onChange={event => {setQuery(event.target.value); clearPrivate()}} minLength={2} maxLength={200} required autoComplete="off" /></label><button className="ops-button ops-button-primary" disabled={busy || query.trim().length < 2}>Search</button></form>
      {busy && <p role="status">Working…</p>}{error && <p role="alert" className="ops-form-error">{error}</p>}
      {rows && rows.length === 0 && <p role="status">No matching active registration. Check the name or participant reference.</p>}
      {more && rows && <p role="status">More results are available; refine the name or enter the participant ID.</p>}
      {rows?.length > 0 && <div className="camper-recovery-results" aria-label="Matching campers">{rows.map(row => <div className="camper-recovery-row" key={row.item_id}>
        <strong>{row.name}</strong><p>{[row.participant_number || row.ticket_reference, row.class_name, row.house].filter(Boolean).join(' · ') || 'Class and house not assigned'}</p>
        <p>Registration: <span style={{overflowWrap:'anywhere'}}>{row.registration_reference}</span></p><p>Account booking owner: {row.registrant || 'Verify primary registrant'}</p>
        <button className="ops-button ops-button-secondary" type="button" disabled={busy || !row.selection} aria-pressed={selected?.item_id === row.item_id} onClick={() => { select(row); requestAnimationFrame(() => document.querySelector('[aria-label="Confirm camper identity"]')?.scrollIntoView({block:"nearest"})) }}>{!row.selection ? 'Administrator review required' : selected?.item_id === row.item_id ? 'Selected' : 'Select camper'}</button>
      </div>)}</div>}
    </section>
    {selected && <section className="ops-panel camper-recovery-confirm" aria-label="Confirm camper identity"><h2>Confirm {selected.name}</h2><p>{selected.booking_campers > 1 || selected.linked_bookings > 1 ? 'This is a shared booking account. Confirm the primary registrant or authorised guardian, not only the camper. Resetting it changes the password for all linked bookings.' : 'Confirm the account owner or authorised guardian in person before proceeding.'}</p>
      <label><input type="checkbox" checked={confirmed} onChange={event => {setConfirmed(event.target.checked); setResult(null); setCopied(false)}} /> I have verified the camper and the account owner or authorised guardian.</label>
      <div className="ops-filterbar"><button type="button" className="ops-button ops-button-secondary" disabled={!confirmed || busy} onClick={() => recover('username')}>Retrieve username</button><button type="button" className="ops-button ops-button-primary" disabled={!confirmed || busy} onClick={() => recover('reset')}>Generate temporary password</button></div>
    </section>}
    {result && <section className="ops-panel camper-recovery-confirm" aria-label="Private sign-in details"><h2>{result.temporary_password ? 'Password reset' : 'Username retrieved'}</h2><p>Share these details privately only with the verified account owner.</p><p>Username: <strong>{result.username}</strong></p>{result.temporary_password && <p>Temporary password: <strong>{result.temporary_password}</strong></p>}<div className="ops-filterbar"><button type="button" className="ops-button ops-button-primary" onClick={copy}>{copied ? 'Copied' : 'Copy sign-in details'}</button><button type="button" className="ops-button ops-button-secondary" onClick={() => { clearPrivate(); setQuery('') }}>Done / hide details</button></div>{result.temporary_password && <small>The old password and account sessions are no longer valid. Ask the owner to change this generated password privately if desired.</small>}</section>}
  </div>
}
