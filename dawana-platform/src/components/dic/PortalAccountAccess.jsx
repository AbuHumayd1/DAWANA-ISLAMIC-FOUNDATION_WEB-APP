import { useEffect, useState } from 'react'
import { participantRequest } from '../../services/participantApi'
import './PortalPhase3.css'

export function PasswordField({ value, onChange, autoComplete = 'current-password', label = 'Password', required = true, name, error }) {
  const [visible, setVisible] = useState(false)
  return <label>{label}<span className="cp-password-field"><input name={name} aria-label={label} aria-invalid={error ? true : undefined} aria-describedby={error && name ? name + "-error" : undefined} required={required} maxLength={128} type={visible ? 'text' : 'password'} autoComplete={autoComplete} value={value} onChange={event => onChange(event.target.value)} /><button type="button" onClick={() => setVisible(current => !current)} aria-pressed={visible} aria-label={visible ? 'Hide password' : 'Show password'}><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true"><path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/>{visible&&<path d="M3 3l18 18"/>}</svg></button></span>{error && <small id={name ? name + "-error" : undefined} role="alert" className="dic-field-validation">{error}</small>}</label>
}

export function PortalCredentialLogin({ capabilities, capabilityFailed = false, checkingCapabilities = false, onRetryCapabilities, busy, onLogin, onRecover, onTransition, recoveryAvailable = false, recoveryLoading = false, onCheckRecovery }) {
  const [identifier, setIdentifier] = useState(''), [password, setPassword] = useState(''), [remember, setRemember] = useState(false)
  const [recoveryOpen, setRecoveryOpen] = useState(false)
  // Capability discovery is advisory; only an explicit server-disabled flag
  // prevents password sign-in. The login endpoint always verifies the rollout,
  // credentials, CSRF and rate limits before issuing a session.
  const disabled = capabilities?.accounts?.enabled === false
  if (recoveryOpen) return <section className="cp-account-login cp-recovery-screen" aria-label="Recover sign-in details">
    <button type="button" className="cp-text-button" onClick={() => setRecoveryOpen(false)}>Back to sign in</button>
    <h2>Recover your account</h2>
    <p>Forgot your username or password? Visit a camp official and have your participant ID or registration reference ready. They can help you sign in without registering again.</p>
    <PortalCredentialRecovery busy={busy || disabled} onSubmit={onTransition} />
    {recoveryAvailable ? <div className="portal-id-actions"><button type="button" disabled={busy} onClick={() => onRecover('reset')}>Forgot Password</button><button type="button" disabled={busy} onClick={() => onRecover('setup')}>First-Time Account Setup</button></div> : onCheckRecovery ? <button type="button" className="cp-text-button" disabled={busy} onClick={onCheckRecovery}>Recover using booking contact</button> : <p role="status">{recoveryLoading ? 'Checking secure recovery options…' : 'Contact DIC support for account recovery.'}</p>}
  </section>
  return <div className="cp-account-login"><form onSubmit={event => { event.preventDefault(); if (disabled || busy) return; const secret = password; setPassword(''); onLogin({ identifier, password: secret, remember_device: remember }) }}>
    <fieldset disabled={disabled || busy}><label>Email or username<input required maxLength={254} autoComplete="username" autoCapitalize="none" autoCorrect="off" spellCheck={false} value={identifier} onChange={event => setIdentifier(event.target.value)} /></label><PasswordField value={password} onChange={setPassword} />
      <label className="cp-remember-device"><input type="checkbox" checked={remember} onChange={event => setRemember(event.target.checked)} />Keep me signed in</label>
      <button className="button" type="submit">{busy ? 'Signing in…' : 'Sign In'}</button></fieldset>
  </form>{(disabled || capabilityFailed) && <p role="status">{disabled ? 'Password sign-in is currently unavailable. Use booking verification or try again.' : 'Could not check sign-in options. You can still sign in.'}{onRetryCapabilities && <button type="button" className="cp-text-button" disabled={busy || checkingCapabilities} onClick={onRetryCapabilities}>Retry</button>}</p>}
    <div className="portal-id-actions" aria-label="Forgot your sign-in details?"><button type="button" onClick={() => setRecoveryOpen(true)}>Forgot username?</button><button type="button" onClick={() => setRecoveryOpen(true)}>Forgot password?</button></div>
  </div>
}

export function PortalCredentialRecovery({ busy, onSubmit }) {
  const [token, setToken] = useState(''), [username, setUsername] = useState('')
  const [password, setPassword] = useState(''), [confirmation, setConfirmation] = useState('')
  return <details className="cp-account-recovery"><summary>Recover username access without email</summary>
    <p>Enter the one-use code issued after DIC support verifies your booking. Valid for 15 minutes. Never share your password.</p>
    <form onSubmit={event => { event.preventDefault(); const body = { token, username, password, password_confirmation: confirmation }; setToken(''); setPassword(''); setConfirmation(''); onSubmit(body) }}><fieldset disabled={busy}>
      <label>Administrator-issued recovery code<input required minLength={43} maxLength={43} type="password" autoComplete="off" value={token} onChange={event => setToken(event.target.value)} /></label>
      <label>Choose your username<input required maxLength={40} autoComplete="username" autoCapitalize="none" autoCorrect="off" spellCheck={false} value={username} onChange={event => setUsername(event.target.value)} /></label>
      <PasswordField value={password} onChange={setPassword} autoComplete="new-password" label="New password" />
      <PasswordField value={confirmation} onChange={setConfirmation} autoComplete="new-password" label="Confirm password" />
      <button type="submit" className="button">Update credentials</button></fieldset></form>
  </details>
}

export function PortalPasswordChange({ run, busy }) {
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const [confirm, setConfirm] = useState('')
  const [message, setMessage] = useState('')
  const [failure, setFailure] = useState('')
  function submit(event) {
    event.preventDefault()
    if (busy) return
    setMessage(''); setFailure('')
    if (next !== confirm) { setFailure('New passwords do not match.'); return }
    const credentials = { current_password: current, new_password: next, confirm_password: confirm }
    setCurrent(''); setNext(''); setConfirm('')
    return run(async read => {
      try {
        await read('/auth/password/change/', credentials)
        setMessage('Password changed. Your other devices have been signed out.')
      } catch (error) {
        if (error.name !== 'AbortError') setFailure(error.message)
        if (error.status === 429 || error.status === 403 || error.status === 401) throw error
      }
    })
  }
  return <div className="cp-password-change">
    <h3>Change password</h3>
    <form onSubmit={submit}>
      <fieldset disabled={busy}>
        <PasswordField name="current_password" label="Current password" value={current} onChange={setCurrent} />
        <PasswordField name="new_password" label="New password" autoComplete="new-password" value={next} onChange={setNext} />
        <PasswordField name="confirm_password" label="Confirm new password" autoComplete="new-password" value={confirm} onChange={setConfirm} />
        <small>Choose any nonempty password. A longer, unique password is safer.</small>
        <button className="button" type="submit">{busy ? 'Saving…' : 'Change password'}</button>
      </fieldset>
    </form>
    {failure && <p className="participant-error" role="alert">{failure}</p>}
    {message && <p className="participant-notice" role="status">{message}</p>}
  </div>
}

export function PortalAccountSettings({ capabilities, run, onVerify, busy }) {
  const [status, setStatus] = useState(null), [version, setVersion] = useState(0), [failure, setFailure] = useState(''), [message, setMessage] = useState('')
  const [username, setUsername] = useState(''), [email, setEmail] = useState(''), [password, setPassword] = useState(''), [identifier, setIdentifier] = useState(''), [linkPassword, setLinkPassword] = useState('')
  const [passwordConfirmation, setPasswordConfirmation] = useState('')
  useEffect(() => {
    if (!capabilities?.accounts?.enabled) return undefined
    const controller = new AbortController()
    participantRequest('/auth/account/', undefined, { signal: controller.signal }).then(result => { if (!controller.signal.aborted) { setStatus(result); setFailure('') } }).catch(error => { if (!controller.signal.aborted) setFailure(error.message) })
    return () => controller.abort()
  }, [capabilities, version])
  if (!capabilities?.accounts?.enabled) return null
  const submit = (path, body) => { setPassword(''); setPasswordConfirmation(''); setLinkPassword(''); setMessage(''); return run(async read => { await read(path, body); setMessage('Account Settings saved. Sign in again to see linked bookings.'); setVersion(current => current + 1) }) }
  return <section className="cp-card cp-account-settings" aria-label="Account Settings"><h2>Account Settings</h2>
    {failure && <p role="alert">{failure}</p>}{message && <p role="status">{message}</p>}{!status && !failure && <p role="status">Loading sign-in settings…</p>}
    {status && !status.fresh_otp && (status.account?.has_password ? <PortalPasswordChange busy={busy} run={run} /> : <><p>Verify your booking contact to update account access.</p><button type="button" className="button" onClick={onVerify}>Verify booking contact</button></>)}
    {status?.fresh_otp && <>
      {!status.account ? <><form onSubmit={event => { event.preventDefault(); submit('/auth/account/activate/', { username, email, password, password_confirmation: passwordConfirmation }) }}><fieldset disabled={busy}>
        <label>Choose a username<input required maxLength={40} autoComplete="username" autoCapitalize="none" autoCorrect="off" spellCheck={false} value={username} onChange={event => setUsername(event.target.value)} /></label>
        <label>Verified booking email<input required type="email" maxLength={254} autoComplete="email" value={email} onChange={event => setEmail(event.target.value)} /></label><small>Use the booking email you verified.</small>
        <PasswordField value={password} onChange={setPassword} autoComplete="new-password" label="New password (up to 128 characters)" /><PasswordField value={passwordConfirmation} onChange={setPasswordConfirmation} autoComplete="new-password" label="Confirm password" /><button type="submit" className="button">Create sign-in account</button></fieldset></form>
        <p>Already have an account and verified another booking with the same primary contact?</p><form onSubmit={event => { event.preventDefault(); submit('/auth/account/link-booking/', { identifier, password: linkPassword }) }}><fieldset disabled={busy}><label>Existing account email or username<input required maxLength={254} value={identifier} autoComplete="username" onChange={event => setIdentifier(event.target.value)} /></label><PasswordField value={linkPassword} onChange={setLinkPassword} /><button className="button">Link this verified booking</button></fieldset></form></>
        : <><p>Account: {status.account.username}</p><form onSubmit={event=>{event.preventDefault();submit('/auth/email/verify/',{email,password})}}><label>Verified sign-in email<input type="email" required value={email} onChange={event=>setEmail(event.target.value)}/></label><PasswordField value={password} onChange={setPassword}/><button className="button">Verify email sign-in</button></form><form onSubmit={event => { event.preventDefault(); submit('/auth/password/reset/', { password }) }}><fieldset disabled={busy}><PasswordField value={password} onChange={setPassword} autoComplete="new-password" label="New password (up to 128 characters)" /><button className="button">Set or reset password</button></fieldset></form><p>Changing your password signs out other account sessions.</p>
        </>}
    </>}
  </section>
}
