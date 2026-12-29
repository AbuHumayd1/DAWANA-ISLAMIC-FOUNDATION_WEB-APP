import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { createRequestScope, assertParticipantAccess } from '../services/requestScope'
import { participantRequest, participantDeliveryOptions } from '../services/participantApi'
import { participantOrders, participantExpiry, participantSessionAbsent } from '../services/participantPayload'
import { returnedCamperKey, selectedCamper } from '../services/camperSelection'
import './ParticipantPortal.css'
import '../components/dic/CamperLaunch.css'
import '../components/dic/CamperExperience.css'
import DigitalIDPresentation from '../components/dic/DigitalIDPresentation'
import { useCamperReplyCount } from '../services/welfareNotifications'
import CamperInstall from '../components/dic/CamperInstall'
import CamperFeedback from './CamperFeedback'
import CamperExperience from '../components/dic/CamperExperience'
import CamperBrand from '../components/dic/CamperBrand'
import { PortalLoginChoices } from '../components/dic/PortalPhase3'
import { sessionPersistenceLabel } from '../services/portalPhase3'
import { PortalCredentialLogin, PortalAccountSettings } from '../components/dic/PortalAccountAccess'
import { oauthReturn } from '../services/portalAccount'
import { participantSessionClosed, reopenParticipantSession, notifyParticipantSessionClosed, subscribeParticipantSessionClosed, revokeParticipantSession } from '../services/participantSession'

export function ParticipantIDCard({ card, onClose, staff = false }) {
  return <DigitalIDPresentation card={card} onClose={onClose} staff={staff} />
}

export function ParticipantDeliveryStatus({ phase, channels, error, onRetry }) {
  if (phase === 'loading') return <p className="participant-notice" role="status">Checking secure code delivery availability…</p>
  if (phase === 'error') return <div className="participant-error" role="alert"><p>Could not check secure code delivery availability. {error}</p><button className="button" type="button" onClick={onRetry}>Retry delivery check</button></div>
  if (!channels.some(channel => channel.available)) return <p className="participant-notice" role="status">Secure code delivery is not currently available. Please contact authorized DIC staff. No code will be shown on this page.</p>
  return null
}

export function ParticipantAuthStatus({ retryUntil, now, error, phase, channels, deliveryError, onRetry }) {
  if (retryUntil) {
    const seconds = Math.max(0, Math.ceil((retryUntil - now) / 1000))
    return <div className="participant-error" role="alert"><p>{seconds ? `Too many requests. Try again in ${seconds} seconds.` : 'You can try secure access again now.'}</p><button className="button" type="button" disabled={seconds > 0} onClick={onRetry}>{seconds ? `Wait ${seconds}s` : 'Retry secure access'}</button></div>
  }
  if (error) return <div className="participant-error" role="alert"><p>{error}</p><button className="button" type="button" onClick={onRetry}>Retry secure access</button></div>
  return <ParticipantDeliveryStatus phase={phase} channels={channels} error={deliveryError} onRetry={onRetry} />
}

function LaunchBrand() {
  return <div className="cw-launch-brand"><img src="/dawana-official-logo.png" alt="Dawana Islamic Foundation" /><div><strong>Camper World</strong><span>The Outliers · DIC 2026</span></div></div>
}
function LaunchSplash() {
  useLayoutEffect(() => {
    const html = document.documentElement
    html.classList.add('cw-splash-active')
    return () => html.classList.remove('cw-splash-active')
  }, [])
  return <section className="participant-portal cw-launch-splash" aria-busy="true"><span className="cw-launch-event">DARUL ISLAM CAMP 2026</span><div className="cw-launch-center"><img src="/dawana-official-logo.png" alt="Dawana Islamic Foundation" /><h1>Camper World</h1><p>THE OUTLIERS</p><span className="cw-launch-dates">23 December – 1 January</span><div className="cw-launch-progress" aria-hidden="true"/><span role="status">Preparing your camp experience…</span></div><small>Dawana Islamic Foundation</small></section>
}
export default function ParticipantPortal() {
  const location = useLocation()
  const navigate = useNavigate()
  const [launchReady,setLaunchReady] = useState(false)
  useEffect(()=>{const reduced=window.matchMedia('(prefers-reduced-motion: reduce)').matches;const timer=window.setTimeout(()=>setLaunchReady(true),reduced?0:1800);return()=>window.clearTimeout(timer)},[])
  const closeID=()=>{setCard(null);navigate('/dic/participant?view=me',{replace:true})}
  useLayoutEffect(() => {
    const manifest = document.createElement('link'); manifest.rel='manifest'; manifest.href='/dic-camper.webmanifest'; document.head.append(manifest)
    const title = document.querySelector('meta[name="apple-mobile-web-app-title"]'); const previous = title?.content; if(title) title.content='Camper World'
    const icons = Array.from(document.querySelectorAll('link[rel="apple-touch-icon"]')); const originals = icons.map(icon=>icon.getAttribute('href')); icons.forEach(icon=>icon.href='/dic-camper-180.png'); const touch=document.createElement('link'); touch.rel='apple-touch-icon'; touch.href='/dic-camper-180.png'; document.head.append(touch)
    const theme = document.createElement('meta'); theme.name='theme-color'; theme.content='#103e30'; document.head.append(theme)
    const viewport = document.querySelector('meta[name="viewport"]')
    const previousViewport = viewport?.content
    if (viewport && !viewport.content.includes('viewport-fit=')) viewport.content += ', viewport-fit=cover'
    const statusBar = document.createElement('meta'); statusBar.name='apple-mobile-web-app-status-bar-style'; statusBar.content='black-translucent'; document.head.append(statusBar)
    const standalone = document.createElement('meta'); standalone.name='apple-mobile-web-app-capable'; standalone.content='yes'; document.head.append(standalone)
    if ('serviceWorker' in navigator) navigator.serviceWorker.register('/dic-camper-sw.js',{scope:'/dic/'}).catch(()=>{})
    return () => {manifest.remove();theme.remove();standalone.remove();statusBar.remove();if(viewport && previousViewport !== undefined)viewport.content=previousViewport;touch.remove();icons.forEach((icon,i)=>{if(originals[i]!==null)icon.setAttribute('href',originals[i]);else icon.removeAttribute('href')});if(title)title.content=previous}
  }, [])
  const [oauthReturned] = useState(() => oauthReturn(location.hash))
  const [returnCamper] = useState(() => new URLSearchParams(location.search).get('camper'))
  const [authTheme,setAuthTheme] = useState(()=>{try{return localStorage.getItem('dic-camper-appearance')==='dark'?'dark':'light'}catch{return 'light'}})
  const toggleAuthTheme=()=>setAuthTheme(value=>{const next=value==='dark'?'light':'dark';try{localStorage.setItem('dic-camper-appearance',next)}catch{/* optional preference */}return next})
  const [profile, setProfile] = useState(null)
  useLayoutEffect(() => {
    const html = document.documentElement
    const route = document.querySelector('.cp-route')
    if (!route) return undefined
    const themeMeta = document.querySelector('meta[name="theme-color"]')
    const originalThemeColour = themeMeta?.content
    html.classList.add('cw-portal-active')
    let priorSurface, priorTheme
    const sync = () => {
      // The authenticated workspace replaces the loading splash asynchronously.
      // Its local theme changes independently of the global website appearance.
      const surface = route.querySelector('.cp-experience[data-theme]') || route.querySelector('.participant-portal')
      const mode = surface?.dataset.theme
      if (surface === priorSurface && mode === priorTheme) return
      priorSurface = surface; priorTheme = mode
      const background = surface ? getComputedStyle(surface).backgroundColor : ''
      const fallback = surface?.classList.contains('cw-launch-splash') ? '#103e30'
        : mode === 'dark' ? '#0f211b' : '#faf7ef'
      const colour = background && background !== 'rgba(0, 0, 0, 0)' && background !== 'transparent' ? background : fallback
      html.style.setProperty('--cw-viewport-bg', colour)
      if (themeMeta) themeMeta.content = colour
    }
    sync()
    // Watch the rendered portal, not the unrelated root data-theme.
    const observer = new MutationObserver(sync)
    observer.observe(route, {subtree:true, childList:true, attributes:true, attributeFilter:['data-theme']})
    return () => {
      observer.disconnect()
      html.classList.remove('cw-portal-active')
      html.style.removeProperty('--cw-viewport-bg')
      if (themeMeta && originalThemeColour !== undefined) themeMeta.content = originalThemeColour
    }
  }, [])
  const [checking, setChecking] = useState(() => !participantSessionClosed() || oauthReturn(location.hash))
  const [orders, setOrders] = useState([])
  const [camperPhase, setCamperPhase] = useState('idle')
  const [channels, setChannels] = useState([])
  const [deliveryPhase, setDeliveryPhase] = useState('loading')
  const [deliveryError, setDeliveryError] = useState('')
  const [deliveryAttempt, setDeliveryAttempt] = useState(0)
  const [sessionAttempt, setSessionAttempt] = useState(0)
  const [retryUntil, setRetryUntil] = useState(0)
  const [channel, setChannel] = useState('email')
  const [reference, setReference] = useState(() => /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(location.state?.bookingReference || '') ? location.state.bookingReference : '')
  const [loginOpen, setLoginOpen] = useState(false)
  const [rememberDevice, setRememberDevice] = useState(false)
  const [capabilities, setCapabilities] = useState(null)
  const [capabilityFailed, setCapabilityFailed] = useState(false)
  const [checkingCapabilities, setCheckingCapabilities] = useState(true)
  const [capabilityAttempt, setCapabilityAttempt] = useState(0)
  const [contact, setContact] = useState('')
  const [challenge, setChallenge] = useState(null)
  const [code, setCode] = useState('')
  const [resendAt, setResendAt] = useState(0)
  const [codeExpiresAt, setCodeExpiresAt] = useState(0)
  const [now, setNow] = useState(() => Date.now())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState(() => location.hash.startsWith('#verify-email=') ? 'Recover your existing booking or contact DIC support to complete account verification.' : location.hash === '#signin=failed' ? 'Use your username and password, or recover your booking.' : participantSessionClosed() ? 'Sign in again to continue.' : '')
  useEffect(() => {
    // Transient session hints must not remain pasted above the sign-in form.
    // Verification instructions and recovery messages remain visible until resolved.
    if (!['Signed out.', 'Sign in again to continue.'].includes(notice)) return undefined
    const timeout = window.setTimeout(() => setNotice(current => current === notice ? '' : current), 4500)
    return () => window.clearTimeout(timeout)
  }, [notice])
  const [card, setCard] = useState(null)
  const [cardTheme, setCardTheme] = useState('light')
  const [selection,setSelection] = useState('')
  const [loggingOut, setLoggingOut] = useState(false)
  const [logoutFailed,setLogoutFailed] = useState(false)
  const logoutPending = useRef(false)
  const actionPending = useRef(false)
  const [access] = useState(() => createRequestScope())
  const deadline = useRef(null)
  useEffect(() => {
    if (location.hash.startsWith('#verify-email=')) {
      window.history.replaceState(window.history.state, '', window.location.pathname+window.location.search)
    }
  }, [location.hash])
  useEffect(() => {
    if (oauthReturned) {
      // A callback hint is removed and never treated as identity or access.
      window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search)
    }
  }, [oauthReturned, location.hash])

  const clearSensitive = useCallback(() => {
    deadline.current = null
    // Keep the sign-in screen in the last explicitly selected camper theme.
    try { setAuthTheme(window.localStorage.getItem('dic-camper-appearance') === 'dark' ? 'dark' : 'light') } catch { /* Keep the current theme if unavailable. */ }
    setProfile(null); setOrders([]); setCamperPhase('idle'); setCard(null); setChallenge(null)
    setSelection('')
    setCode(''); setContact(''); setReference(''); setRememberDevice(false); setLoginOpen(false); setBusy(false); setChecking(false)
  }, [])
  const assertAccess = useCallback((ticket) => {
    assertParticipantAccess(access, ticket, deadline.current, () => window.dispatchEvent(new Event('participant-session-expired')))
  }, [access])
  const read = useCallback(async (ticket, path, body, { notifyExpiry = true } = {}) => {
    assertAccess(ticket)
    const data = await participantRequest(path, body, { signal: ticket.signal, notifyExpiry })
    assertAccess(ticket)
    return data
  }, [assertAccess])
  const load = async (ticket) => {
    setCamperPhase('loading')
    try {
      const data = await read(ticket, '/enrollments/')
      assertAccess(ticket)
      const authorizedOrders = participantOrders(data)
      setOrders(authorizedOrders); setCamperPhase('ready')
      const key = returnedCamperKey(authorizedOrders, returnCamper)
      if (key) setSelection(key)
      // Housing refresh is independent of sign-in, verified payments, and
      // portal loading. Any failure leaves the normal camper view intact.
      if (authorizedOrders.some(order => order.payment_status === 'paid' && order.participants?.some(person => !person.house_assignment && person.registration_basis !== 'tutor'))) {
        read(ticket, '/housing/refresh/', {}).then(() =>
          read(ticket, '/enrollments/', undefined, { notifyExpiry: false })
        ).then(refreshed => {
          if (access.current(ticket)) setOrders(participantOrders(refreshed))
        }).catch(() => {
          // Housing can remain awaiting for Operations to resolve.
        })
      }
    } catch (failure) {
      if (access.current(ticket)) setCamperPhase('error')
      throw failure
    }
  }
  useEffect(() => {
    const controller = new AbortController()
    setCheckingCapabilities(true)
    setCapabilityFailed(false)
    participantRequest('/auth/capabilities/', undefined, { signal: controller.signal, notifyExpiry: false })
      .then(data => {
        if (controller.signal.aborted) return
        if (typeof data?.accounts?.enabled !== 'boolean') throw new Error('Invalid sign-in options.')
        setCapabilities(data)
      })
      .catch(failure => {
        if (controller.signal.aborted) return
        if (failure.status === 429) setRetryUntil(current => Math.max(current, failure.retryAt || Date.now() + 60000))
        else setCapabilityFailed(true)
      })
      .finally(() => { if (!controller.signal.aborted) setCheckingCapabilities(false) })
    return () => controller.abort()
  }, [capabilityAttempt])
  useEffect(() => {
    if (!loginOpen && !challenge) return undefined
    const options = new AbortController()
    participantDeliveryOptions({ signal: options.signal, refresh: deliveryAttempt > 0 }).then((availableChannels) => {
      if (!options.signal.aborted) {
        setChannels(availableChannels); setChannel(availableChannels.find(c => c.available)?.value || '')
        setDeliveryPhase('ready'); setDeliveryError('')
      }
    }).catch((e) => { if (!options.signal.aborted) {
      setDeliveryPhase('error'); setDeliveryError(e.status === 429 ? '' : e.message)
      if (e.status === 429) setRetryUntil(current => Math.max(current, e.retryAt || Date.now() + 60000))
    } })
    return () => options.abort()
  }, [deliveryAttempt, loginOpen, challenge])
  useEffect(() => {
    const ticket = access.begin()
    const expire = () => {
      access.invalidate(); clearSensitive(); setError(''); setLoggingOut(false)
      setNotice('Your participant session has expired. Please verify again.')
    }
    const closed = () => {
      access.invalidate(); clearSensitive(); setError(''); setLoggingOut(false)
      setNotice('Signed out.'); setLogoutFailed(false)
    }
    const unsubscribe = subscribeParticipantSessionClosed(closed)
    window.addEventListener('participant-session-expired', expire)
    // A missing/expired cookie on arrival is a normal signed-out state. Later
    // protected requests still publish expiry and clear all sensitive UI state.
    if (!participantSessionClosed() || oauthReturned) read(ticket, '/enrollments/', undefined, { notifyExpiry: false }).then((result) => {
      assertAccess(ticket)
      // An anonymous startup result is not a logout. Keep any sign-in or
      // booking verification fields the camper entered while the check ran.
      if (participantSessionAbsent(result)) { setError(''); return }
      deadline.current = participantExpiry(result)
      assertAccess(ticket)
      if (oauthReturned) reopenParticipantSession()
      const orders = participantOrders(result)
      const key = returnedCamperKey(orders, returnCamper)
      if (key) setSelection(key)
      setProfile(result); setOrders(orders); setCamperPhase('ready')
    }).catch((e) => { if (access.current(ticket) && e.status !== 403 && e.status !== 401) {
      if (e.status === 429) setRetryUntil(current => Math.max(current, e.retryAt || Date.now() + 60000))
      else setError('Could not check your existing session. You can still sign in.')
    } })
      .finally(() => { if (access.current(ticket)) setChecking(false) })
    else setChecking(false)
    return () => { access.invalidate(); unsubscribe(); window.removeEventListener('participant-session-expired', expire) }
  }, [access, assertAccess, clearSensitive, read, sessionAttempt, oauthReturned, returnCamper])
  useEffect(() => {
    if (!profile) return undefined
    const timer = window.setTimeout(() => window.dispatchEvent(new Event('participant-session-expired')), Math.max(0, new Date(profile.expires_at).getTime() - Date.now()))
    return () => window.clearTimeout(timer)
  }, [profile])
  useEffect(() => { const timer = window.setInterval(() => setNow(Date.now()), 1000); return () => window.clearInterval(timer) }, [])

  const perform = async (action) => {
    if (actionPending.current || Date.now() < retryUntil) return
    actionPending.current = true
    // Intentional credential/recovery actions supersede the startup probe.
    // The generation guard prevents a late anonymous or old-session response
    // from replacing the new authorised state, even if transport ignores abort.
    const ticket = access.begin()
    setChecking(false); setBusy(true); setError(''); setRetryUntil(0)
    try { await action(ticket) } catch (e) { if (access.current(ticket) && e.name !== 'AbortError') {
      if (e.status === 429) { setRetryUntil(e.retryAt || Date.now() + 60000); setNotice('') }
      else setError(e.message)
    } }
    finally { actionPending.current = false; if (access.current(ticket)) { setBusy(false); setLoggingOut(false) } }
  }
  const requestCode = (event) => {
    event?.preventDefault()
    if (Date.now() < retryUntil || (challenge && Date.now() < resendAt)) return
    if (deliveryPhase !== 'ready' || !channels.some(c => c.available)) {
      setError('Secure code delivery must be available before requesting a verification code.')
      return
    }
    return perform(async (ticket) => {
      const data = await read(ticket, '/auth/challenges/', { channel, contact, order_reference: reference })
      assertAccess(ticket)
      setChallenge(data.challenge_id); setCode(''); setNotice(data.detail); setResendAt(Date.now() + data.resend_after * 1000)
      setCodeExpiresAt(Date.now() + data.expires_in * 1000)
    })
  }
  const verify = (event) => {
    event.preventDefault()
    return perform(async (ticket) => {
      const result = await read(ticket, '/auth/verify/', { challenge_id: challenge, code, remember_device: rememberDevice })
      assertAccess(ticket)
      deadline.current = participantExpiry(result)
      reopenParticipantSession(); setLogoutFailed(false)
      assertAccess(ticket)
      setCode(''); setChallenge(null); setContact(''); setReference(''); setNotice('')
      // A verified session and enrolment retrieval are separate steps.
      // A transient lookup failure can be retried without re-entering credentials.
      if (capabilities?.accounts?.enabled !== true) setCapabilityAttempt(value => value + 1)
      setProfile(result); await load(ticket)
      assertAccess(ticket)
    })
  }
  const logout = () => {
    if (logoutPending.current) return
    logoutPending.current = true
    let logoutTicket
    return revokeParticipantSession({
      clear: () => { access.invalidate(); clearSensitive(); logoutTicket=access.begin(); setError(''); setNotice(''); setLogoutFailed(false); setLoggingOut(true); notifyParticipantSessionClosed() },
      revoke: () => participantRequest('/auth/logout/', {}, {signal:logoutTicket.signal}),
      success: () => { if(access.current(logoutTicket)) { setNotice('Signed out.'); setLogoutFailed(false) } },
      failure: () => { if(access.current(logoutTicket)) { setNotice('Participant information has been cleared, but server sign-out could not be confirmed. Retry sign-out. On a shared device, close all participant tabs and the browser when finished.'); setLogoutFailed(true) } },
    }).finally(() => { logoutPending.current = false; if(access.current(logoutTicket))setLoggingOut(false) })
  }
  const openID = (participant) => perform(async (ticket) => {
    const id = participant.id
    if (!id || !participant.eligibility.eligible || participant.issue?.status !== 'current') {
      setNotice('No active eligible ID is available. Please contact authorized DIC staff.')
      return
    }
    const data = await read(ticket, `/enrollments/${id}/id/`)
    assertAccess(ticket)
    try { setCardTheme(window.localStorage.getItem('dic-camper-appearance') === 'dark' ? 'dark' : 'light') } catch { setCardTheme('light') }
    setCard({ ...data, id })
    window.scrollTo(0, 0)
  })

  const retryCapabilities = () => {
    if (Date.now() < retryUntil || actionPending.current || checkingCapabilities) return
    setCheckingCapabilities(true); setCapabilityAttempt(value => value + 1)
  }
  const retryAccess = () => {
    if (Date.now() < retryUntil || actionPending.current) return
    setRetryUntil(0); setError('')
    if (deliveryPhase === 'error') { setDeliveryPhase('loading'); setDeliveryError(''); setDeliveryAttempt(value => value + 1) }
    if (!profile) {
      retryCapabilities()
      if (!checking) {
        access.invalidate()
        setChecking(true); setSessionAttempt(value => value + 1)
      }
    }
  }
  const recoverAccount = (intent) => {
    access.invalidate(); clearSensitive(); setLoginOpen(true); setError('')
    if (intent === 'setup') setChannel('email')
    setNotice(intent === 'reset' ? 'Verify the booking contact below, then set a new password in Sign-in settings.' : 'Verify the booking contact below, then create or link your sign-in account in Sign-in settings.')
  }
  const passwordLogin = credentials => {
    if (capabilities?.accounts?.enabled === false) return
    return perform(async ticket => {
      const result = await read(ticket, '/auth/password/login/', credentials, { notifyExpiry: false })
      deadline.current = participantExpiry(result); reopenParticipantSession(); setLogoutFailed(false)
      if (capabilities?.accounts?.enabled !== true) setCapabilityAttempt(value => value + 1)
      setNotice(''); setProfile(result); await load(ticket); assertAccess(ticket)
    })
  }
  const transitionCredentials = credentials => perform(async ticket => {
    const result = await read(ticket, '/auth/credentials/transition/', credentials, { notifyExpiry: false })
    setNotice(result.detail)
  })

  const replyCount = useCamperReplyCount(profile ? selectedCamper(orders, selection)?.participant.registration_item_id : null)
  if (!launchReady || (profile && camperPhase === 'loading')) return <LaunchSplash />
  if (profile && camperPhase === 'error') return <section className="participant-portal cp-empty-state" data-theme={authTheme}><CamperBrand /><h1>Could not load your campers</h1><p role="alert">{error}</p><button className="button" onClick={() => perform(load)} disabled={busy}>Retry camper lookup</button><button className="button" onClick={logout}>Sign out</button></section>
  const noticeBanner = notice && !retryUntil && <div className="cp-auth-toast" role="status"><span>{notice}</span><button type="button" aria-label="Dismiss notification" onClick={() => setNotice('')}>×</button></div>
  return <section className={`participant-portal ${profile ? 'cp-authenticated' : 'cp-auth'} ${card ? 'is-printing-card' : ''}`} data-theme={card ? cardTheme : !profile ? authTheme : undefined}>
    {!profile ? <>
    <aside className="cw-auth-editorial"><LaunchBrand/><div><span> DIC 2026 · THE OUTLIERS</span><h2>A sanctuary for faith, fellowship, and purposeful growth.</h2><p>23 December 2026 – 1 January 2027</p><p>Your camp programme, digital ID and welfare support in one place.</p></div><Link to="/">← Dawana website</Link></aside>
    <div className="cw-auth-content">
    <div className="participant-page-heading cw-auth-heading"><div className="cw-auth-utility"><Link to="/">← Dawana website</Link><button type="button" onClick={toggleAuthTheme} aria-label={authTheme==='dark'?'Switch to light mode':'Switch to dark mode'} aria-pressed={authTheme==='dark'}><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">{authTheme==='dark'?<><circle cx="12" cy="12" r="4"/><path d="M12 2v3m0 14v3M2 12h3m14 0h3M5 5l2 2m10 10 2 2M5 19l2-2M17 7l2-2"/></>:<path d="M20 15A8.5 8.5 0 0 1 9 4a9 9 0 1 0 11 11Z"/>}</svg></button></div><LaunchBrand/><div className="cp-auth-title"><h1>Your journey begins here.</h1><p>Reconnect with faith and step into your camp experience.</p></div></div>
    {(loginOpen || challenge || Boolean(error) || retryUntil > 0) && <ParticipantAuthStatus retryUntil={retryUntil} now={now} error={error} phase={deliveryPhase} channels={channels} deliveryError={deliveryError} onRetry={retryAccess} />}
    {checking && !busy && !error && !retryUntil && <p role="status" className="participant-notice">Checking your existing session…</p>}
    {noticeBanner}
    {logoutFailed && <button className="button" disabled={loggingOut} onClick={logout}>{loggingOut?'Signing out…':'Retry server sign-out'}</button>}
    <div className="participant-access-panel">{challenge && <><h2>Check your inbox</h2><p>Enter the six-digit code sent through {channels.find(c => c.value === channel)?.label || 'your selected channel'} if your booking details match.</p></>}
      {!challenge && <PortalCredentialLogin capabilities={capabilities} capabilityFailed={capabilityFailed && !error && !retryUntil} checkingCapabilities={checkingCapabilities} onRetryCapabilities={retryCapabilities} recoveryAvailable={deliveryPhase === 'ready' && channels.some(c => c.available)} recoveryLoading={loginOpen && deliveryPhase === 'loading'} onCheckRecovery={!loginOpen && deliveryPhase === 'loading' ? () => recoverAccount('reset') : undefined} busy={busy || loggingOut || now < retryUntil} onLogin={passwordLogin} onRecover={recoverAccount} onTransition={transitionCredentials} />}
      <PortalLoginChoices showGoogle={false} open={loginOpen || Boolean(challenge)} onVerify={() => { if (challenge) { setChallenge(null); setCode(''); setNotice(''); setLoginOpen(false) } else setLoginOpen(value => !value) }} />
      {(loginOpen || challenge) && <form id="cp-booking-verification" onSubmit={challenge ? verify : requestCode}>
        {!challenge ? <><label>Booking reference<input required value={reference} onChange={(e) => setReference(e.target.value)} autoComplete="off" placeholder="Full reference from your registration" /></label><label>Contact channel<select required value={channel} onChange={(e) => setChannel(e.target.value)}><option value="" disabled>Select a configured channel</option>{channels.map((c) => <option key={c.value} value={c.value} disabled={!c.available}>{c.label}{!c.available ? ' — unavailable' : ''}</option>)}</select></label><label>Registered primary contact<input required maxLength={254} type={channel === 'email' ? 'email' : 'tel'} value={contact} onChange={(e) => setContact(e.target.value)} autoComplete={channel === 'email' ? 'email' : 'tel'} /></label></> : <label>Six-digit verification code<input required autoFocus inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} value={code} onChange={(e) => setCode(e.target.value)} /></label>}
        <button className="button" disabled={busy || loggingOut || now < retryUntil || deliveryPhase !== 'ready' || !channels.some((c) => c.available)}>{busy ? 'Please wait…' : challenge ? 'Verify secure access' : 'Send verification code'}</button>
        {challenge && <label className="cp-remember-device"><input type="checkbox" checked={rememberDevice} disabled={!capabilities?.session?.remember_seconds} onChange={event => setRememberDevice(event.target.checked)} />Keep me signed in on this personal device (up to {sessionPersistenceLabel(capabilities?.session?.remember_seconds || 1800)}). Do not use on shared devices.</label>}
      </form>}{challenge && <><p className="cp-code-expiry" role="status">{now < codeExpiresAt ? `Code expires in ${Math.floor((codeExpiresAt - now) / 60000)}:${String(Math.floor((codeExpiresAt - now) / 1000) % 60).padStart(2, '0')}` : 'This code has expired. Request a new code.'}</p><div className="portal-id-actions"><button disabled={busy || now < resendAt || now < retryUntil} onClick={() => requestCode()}>{now < resendAt ? `Resend in ${Math.ceil((resendAt - now) / 1000)}s` : 'Resend code'}</button><button disabled={busy} onClick={() => { setChallenge(null); setCode(''); setNotice('') }}>Change booking details</button></div></>}
    <CamperInstall compact /></div>
    </div>
    </> : <>
      {error && <p className="participant-error" role="alert">{error}</p>}
      {noticeBanner}
      {card ? <ParticipantIDCard card={card} onClose={closeID} /> : new URLSearchParams(location.search).get('view') === 'feedback' && new URLSearchParams(location.search).has('channel') ? <CamperFeedback embedded replyCount={replyCount} selectedItemId={selectedCamper(orders, selection)?.participant.registration_item_id} /> : <CamperExperience replyCount={replyCount} orders={orders} selection={selection} onSelect={value => { access.invalidate(); setCard(null); setSelection(value) }} busy={busy} onOpenID={openID} onLogout={logout} onRefreshBookings={() => perform(load)} loggingOut={loggingOut} expiresAt={profile.expires_at} accountSettings={<PortalAccountSettings capabilities={capabilities} busy={busy} onVerify={() => recoverAccount('setup')} run={action => perform(ticket => action((path, body) => read(ticket, path, body)))} />} />}
    </>}
  </section>
}
