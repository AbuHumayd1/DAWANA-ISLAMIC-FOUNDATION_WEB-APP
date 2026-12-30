import { GratitudeOwner } from "../components/dic/Gratitude"
import { ArrivalTable, ArrivalTotals, useArrivalSnapshot } from '../components/operations/ArrivalMonitor'
import RegistrationTabs from '../components/operations/RegistrationTabs'
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react'
import { Link, Navigate, Outlet, Route, Routes, useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import {
  forgetPages,
  recallPage,
  pageCacheGeneration,
  rememberPage,
  downloadOperationsReport,
  changeOperationsPassword,
  getOperationsData,
  postOperationsData,
  getOperationsUser,
  signIn,
  signOut,
} from '../services/operationsApi'
import './Operations.css'
import StaffPasswordChange from '../components/StaffPasswordChange'
import AppearanceControls from '../components/layout/AppearanceControls'
import { backendUrl } from '../services/productionContract.js'
import LatePaymentResolution from '../components/operations/LatePaymentResolution'
import AccountRecovery from '../components/operations/AccountRecovery'
import CampsiteFoundation, { PlannedCampsiteModule } from './CampsiteFoundation'
import CampCheckIn, { CheckInPlaceholder } from './CampCheckIn'
import { initialCheckInPath } from '../services/checkIn'
import CampHeadcount from './CampHeadcount'
import { campsiteModules } from '../services/campsiteModules'
import { useNewComplaintCount } from '../services/welfareNotifications'
import OperationsNavigation from '../components/operations/OperationsNavigation'
import OperationsDialog from '../components/operations/OperationsDialog'
import FinanceSummaryPanel from '../components/operations/FinanceSummaryPanel'
import { MoreFilters, FilterActions, HelpDetails } from '../components/operations/OperationsControls'



const iconPaths = {
  grid: <><rect x="3" y="3" width="7" height="7" rx="1" /><rect x="14" y="3" width="7" height="7" rx="1" /><rect x="3" y="14" width="7" height="7" rx="1" /><rect x="14" y="14" width="7" height="7" rx="1" /></>,
  clipboard: <><rect x="5" y="4" width="14" height="17" rx="2" /><path d="M9 4.5h6M9 9h6M9 13h6M9 17h3" /></>,
  users: <><path d="M16 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2M10 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM20 8v6m3-3h-6" /></>,
  card: <><rect x="2.5" y="5" width="19" height="14" rx="2" /><path d="M3 10h18M7 15h4" /></>,
  home: <><path d="m3 10 9-7 9 7v10a1 1 0 0 1-1 1h-6v-7h-4v7H4a1 1 0 0 1-1-1z" /></>,
  file: <><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" /><path d="M14 2v6h6M8 13h8M8 17h8" /></>,
  activity: <><path d="M3 12h4l3-8 4 16 3-8h4" /></>,
  search: <><circle cx="10.5" cy="10.5" r="6.5" /><path d="m16 16 5 5" /></>,
  menu: <><path d="M4 7h16M4 12h16M4 17h16" /></>,
  logout: <><path d="M10 17l5-5-5-5M15 12H3" /><path d="M12 3h6a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-6" /></>,
  arrow: <><path d="M5 12h14M13 6l6 6-6 6" /></>,
  alert: <><path d="M10.3 3.9 2.5 18a2 2 0 0 0 1.7 3h15.6a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z" /><path d="M12 9v4m0 4h.01" /></>,
}

function Icon({ name, className = '' }) {
  return <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{iconPaths[name]}</svg>
}

function formatNumber(value) {
  return new Intl.NumberFormat('en-NG').format(value || 0)
}

function formatDate(value, options = {}) {
  if (!value) return '—'
  return new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', ...options }).format(new Date(value))
}

function statusLabel(value) {
  return String(value || 'unknown').replaceAll('_', ' ')
}

function verificationLabel(row) {
  if (row.registration_basis === 'tutor') return row.tutor_authorization_status === 'authorized_tutor' ? 'Authorized tutor' : 'Tutor access unavailable'
  return row.verified_paid ? 'Verified paid' : 'Not verified'
}

function StatusPill({ value, positive = false }) {
  const normalized = String(value || '').toLowerCase()
  const tone = positive || ['paid', 'successful', 'confirmed', 'allocated', 'verified'].includes(normalized)
    ? 'success'
    : ['failed', 'cancelled', 'amount mismatch', 'reconciliation required', 'reconcile'].includes(normalized)
      ? 'danger'
      : ['pending', 'submitted', 'repricing required', 'not verified'].includes(normalized)
        ? 'warning'
        : 'neutral'
  return <span className={`ops-pill ops-pill-${tone}`}>{statusLabel(value)}</span>
}

function LoadingState({ rows = 4 }) {
  return <div className="ops-skeleton-list" aria-label="Loading data" aria-busy="true">{Array.from({ length: rows }, (_, index) => <div className="ops-skeleton" key={index} />)}</div>
}

function EmptyState({ title = 'No records to show', detail = 'New activity will appear here when it is available.' }) {
  return <div className="ops-empty"><span className="ops-empty-mark"><Icon name="file" /></span><h3>{title}</h3><p>{detail}</p></div>
}

function ErrorState({ error, onRetry }) {
  return <div className="ops-error" role="alert"><Icon name="alert" /><div><strong>We couldn’t load this information.</strong><p>{error?.message || 'Please try again.'}</p></div>{onRetry && <button className="ops-button ops-button-secondary" onClick={onRetry}>Try again</button>}</div>
}

function useData(path, { refreshOnFocus = true, pollMs = 0, probe = false } = {}) {
  const [state, setState] = useState({ path: null, data: null, error: null })
  const [refresh, setRefresh] = useState(0)
  const cached = state.path === path ? null : recallPage(path)
  useEffect(() => {
    const controller = new AbortController()
    let pending = false, lastStarted = 0, lastFull = 0, registrationVersion = null
    async function load(force = false) {
      if ((!force && (document.hidden || Date.now() - lastStarted < 2000)) || pending) return
      pending = true
      lastStarted = Date.now()
      const generation = pageCacheGeneration()
      const options = {signal: controller.signal, cache: 'no-store'}
      try {
        if (probe && !force && Date.now() - lastFull < 60000) {
          // During a rolling deployment an older backend may not understand probes.
          if (!registrationVersion) return
          const summaryPath = path + (path.includes('?') ? '&' : '?') + 'summary=1'
          const latest = await getOperationsData(summaryPath, options)
          if (latest.registration_version === registrationVersion) {
            if (!controller.signal.aborted) setState(previous => previous.error ? {...previous, error: null} : previous)
            return
          }
        }
        const data = await getOperationsData(path, options)
        registrationVersion = data.registration_version
        lastFull = Date.now()
        if (!controller.signal.aborted) { if (!document.hidden) rememberPage(path, data, generation); setState({path, data, error: null}) }
      } catch (error) {
        if (!controller.signal.aborted) setState(previous => ({path, data: previous.path === path && ![401,403].includes(error.status) ? previous.data : null, error}))
      } finally {
        pending = false
      }
    }
    const resume = () => load()
    load(true)
    const timer = pollMs ? window.setInterval(resume, pollMs) : null
    if (refreshOnFocus) {
      window.addEventListener('focus', resume)
      document.addEventListener('visibilitychange', resume)
    }
    return () => {
      controller.abort()
      if (timer !== null) window.clearInterval(timer)
      if (refreshOnFocus) {
        window.removeEventListener('focus', resume)
        document.removeEventListener('visibilitychange', resume)
      }
    }
  }, [path, refresh, refreshOnFocus, pollMs, probe])
  return {
    ...state,
    loading: state.path !== path && !cached,
    data: state.path === path ? state.data : cached,
    error: state.path === path ? state.error : null,
    retry: () => setRefresh((current) => current + 1),
  }
}

const StaffParticipantIDs = lazy(() => import('./StaffParticipantIDs'))
const Finance = lazy(() => import('./Finance'))
const HouseScoring = lazy(() => import('./HouseScoring'))
const FeedbackDashboard = lazy(() => import('./Feedback'))
const FeedbackEntry = lazy(() => import('./Feedback').then(m => ({ default: m.FeedbackEntry })))
const WelfareDashboard = lazy(() => import('./Feedback').then(m => ({ default: m.WelfareDashboard })))
const Reporting = lazy(() => import('./Reporting'))
const AftercampReport = lazy(() => import('./AftercampReport'))
const TimetableOperations = lazy(() => import('./TimetableOperations'))
const ClassesOperations = lazy(() => import('./CampManagement').then(m => ({ default: m.ClassesOperations })))
const AnnouncementsOperations = lazy(() => import('./CampManagement').then(m => ({ default: m.AnnouncementsOperations })))
const ExamRoster = lazy(() => import('../components/operations/ExamRoster'))
const CamperAccountRecovery = lazy(() => import('../components/operations/CamperAccountRecovery'))
const CompetitionCentre = lazy(() => import('../components/competitions/CompetitionCentre'))

function Operations() {
  const [user, setUser] = useState(null)
  const [checking, setChecking] = useState(true)
  const [error, setError] = useState(null)
  const navigate = useNavigate()
  const location = useLocation()
  const initialCheckIn = useRef(initialCheckInPath(location.pathname, location.search))

  useEffect(() => {
    const expire = () => {
      setUser(null)
      forgetPages()
      setError('Your session expired. Please sign in again.')
    }
    const hideCache = () => { if (document.hidden) forgetPages() }
    window.addEventListener('operations-session-expired', expire)
    window.addEventListener('blur', forgetPages)
    document.addEventListener('visibilitychange', hideCache)
    return () => {
      window.removeEventListener('operations-session-expired', expire)
      window.removeEventListener('blur', forgetPages)
      document.removeEventListener('visibilitychange', hideCache)
      forgetPages()
    }
  }, [])

  useEffect(() => {
    let live = true
    const controller = new AbortController()
    getOperationsUser({ checkIn: initialCheckIn.current, signal: controller.signal })
      .then((profile) => { if (live) setUser(profile) })
      .catch(() => { if (live) setUser(null) })
      .finally(() => { if (live) setChecking(false) })
    return () => { live = false; controller.abort() }
  }, [])

  const handleLogin = async (username, password) => {
    setError(null)
    try {
      const profile = await signIn(username, password)
      setUser(profile)
    } catch (loginError) {
      setError(loginError.message)
    }
  }

  const handleLogout = async () => {
    setError(null)
    try {
      await signOut()
      setUser(null)
      navigate('/dic/operations', { replace: true })
    } catch (logoutError) {
      setError(logoutError.message)
    }
  }

  if (checking) return initialCheckIn.current
    ? <main className="ops-app ops-executive ops-checkin-opening"><section className="executive-checkin-page"><div className="ops-page-heading"><div><span className="ops-eyebrow">Physical arrival at camp</span><h1>Camp Check-in</h1></div></div><CheckInPlaceholder /></section></main>
    : <div className="ops-full-state"><div className="ops-loading-mark" /><p>Securing your operations workspace…</p></div>
  if (!user) return <LoginPage onSubmit={handleLogin} error={error} />

  return (
    <Routes>
      <Route element={<OperationsShell user={user} onLogout={handleLogout} logoutError={error} />}>
        <Route index element={user.can_access_campsite ? <CampsiteFoundation user={user} /> : <EmptyState title="Campsite staff access required" detail="An active staff account with explicit DIC Operations permission is required." />} />
        <Route path="registration-overview" element={<DashboardPage user={user} />} />
        <Route path="competitions/:section?/:eventId?" element={user.permissions.competitions ? <Suspense fallback={<p>Loading Competition Centre…</p>}><CompetitionCentre user={user} /></Suspense> : <EmptyState title="Competition permission required" />} />
        <Route path="timetables" element={user.permissions.timetables ? <TimetableOperations /> : <EmptyState title="Timetable permission required" />} />
        <Route path="exams" element={user.can_access_campsite && user.permissions.exam_roster ? <ExamRoster key={user.id} /> : <EmptyState title="Exam administrator access required" />} />
        <Route path="classes" element={user.can_access_campsite && user.permissions.classes ? <ClassesOperations /> : <EmptyState title="Class management permission required" />} />
        <Route path="announcements" element={user.can_access_campsite && user.permissions.announcements ? <AnnouncementsOperations user={user} /> : <EmptyState title="Announcement permission required" />} />
        <Route path="headcount" element={user.can_access_campsite && user.permissions.check_in ? <CampHeadcount user={user}/> : <EmptyState title="Camp check-in permission required"/>} />
        <Route path="check-in" element={user.can_access_campsite ? <CampCheckIn user={user} /> : <EmptyState title="Campsite staff access required" />} />
        <Route path="scoring" element={user.can_access_campsite && user.permissions.scores ? <HouseScoring user={user} mode="house" /> : <EmptyState title="House Scoring permission required" />} />
        <Route path="individual-scoring" element={user.can_access_campsite && user.permissions.scores ? <HouseScoring user={user} mode="individual" /> : <EmptyState title="Scoring permission required" />} />
        <Route path="scoring-history" element={user.can_access_campsite && user.permissions.scores ? <HouseScoring user={user} mode="history" /> : <EmptyState title="Scoring permission required" />} />
        <Route path="feedback" element={user.can_access_campsite && user.permissions.feedback ? <FeedbackDashboard user={user} /> : <EmptyState title="Feedback summary permission required" />} />
        <Route path="feedback-submit" element={user.can_access_campsite && user.permissions.feedback_entry ? <FeedbackEntry user={user} /> : <EmptyState title="Feedback submission permission required" />} />
        <Route path="welfare" element={user.can_access_campsite && user.permissions.welfare ? <WelfareDashboard user={user} /> : <EmptyState title="Welfare permission required" />} />
        <Route path="media-management" element={<Navigate to="/media-studio" replace />} />
        <Route path="finance" element={user.can_access_campsite && user.permissions.finance ? <Finance key={user.id} /> : <EmptyState title="Finance staff permission required" />} />
        <Route path="reporting-hub" element={user.can_access_campsite && user.permissions.export_reports ? <AftercampReport /> : <EmptyState title="Reporting permission required" />} />
        {Object.keys(campsiteModules).filter(key => !['finance','reporting-hub'].includes(key)).map(key => <Route key={key} path={key} element={user.can_access_campsite ? <PlannedCampsiteModule moduleKey={key} user={user} /> : <EmptyState title="Campsite staff access required" />} />)}
        <Route path="registrations" element={<RegistrationListPage user={user} />} />
        <Route path="assisted-registration" element={<EmptyState title="Assisted registration has been discontinued" />} />
        <Route path="registrations/:publicId" element={<RegistrationDetailPage user={user} />} />
        <Route path="gratitude" element={user.permissions.gratitude ? <GratitudeOwner key={user.id} /> : <EmptyState title="Workspace unavailable" />} />
        <Route path="camper-account-recovery" element={user.can_access_campsite && user.permissions.camper_account_recovery ? <CamperAccountRecovery key={user.id} /> : <EmptyState title="Camper account recovery permission required" />} />
        <Route path="participants" element={<ParticipantListPage />} />
        <Route path="id-printing" element={<Navigate replace to="/dic/operations/participant-ids?view=printing" />} />
        <Route path="participant-ids" element={(user.permissions.ids || user.permissions.manage_ids) ? <StaffParticipantIDs user={user} /> : <EmptyState title="Participant ID lookup permission required" />} />
        <Route path="participants/:participantId" element={<ParticipantDetailPage user={user} />} />
        <Route path="payments" element={user.permissions.finance ? <PaymentsPage /> : <EmptyState title="Finance permission required" />} />
        <Route path="houses" element={<HousesPage />} />
        <Route path="reports" element={user.permissions.export_reports ? <Reporting /> : <EmptyState title="Report export permission required" />} />
        <Route path="reports/data" element={user.permissions.export_reports ? <ReportsPage user={user} /> : <EmptyState title="Report export permission required" />} />
        <Route path="activity" element={user.permissions.audit ? <ActivityPage /> : <EmptyState title="Audit permission required" />} />
        <Route path="*" element={<DashboardPage user={user} />} />
      </Route>
    </Routes>
  )
}

function LoginPage({ onSubmit, error }) {
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [passwordVisible, setPasswordVisible] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [formError, setFormError] = useState('')
  const submit = async (event) => {
    event.preventDefault()
    setSubmitting(true)
    setFormError('')
    setPasswordVisible(false)
    await onSubmit(username, password)
      .catch((submitError) => setFormError(submitError.message))
      .finally(() => setSubmitting(false))
  }
  return (
    <main className="ops-login-page">
      <div className="ops-login-frame">
      <div className="ops-login-utility"><Link className="ops-website-link" to="/">← Main website</Link><AppearanceControls /></div>
      <section className="ops-login-card">
        <BrandLockup />
        <div className="ops-login-heading"><span className="ops-eyebrow">Private workspace</span><h1>DIC Operations</h1><p>Sign in with your Dawana staff account to continue.</p></div>
        <form className="ops-login-form" onSubmit={submit}>
          <label>Username<input autoComplete="username" autoCapitalize="none" autoCorrect="off" spellCheck={false} required value={username} onChange={(event) => setUsername(event.target.value)} /></label>
          <div className="ops-login-password"><label htmlFor="ops-login-password">Password</label><div className="ops-login-password-input"><input id="ops-login-password" type={passwordVisible ? 'text' : 'password'} autoComplete="current-password" required value={password} onChange={(event) => setPassword(event.target.value)} /><button type="button" aria-label={passwordVisible ? 'Hide password' : 'Show password'} aria-pressed={passwordVisible} aria-controls="ops-login-password" onClick={() => setPasswordVisible(value => !value)}><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true"><path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/>{passwordVisible && <path d="M3 3l18 18"/>}</svg></button></div></div>
          {(error || formError) && <p className="ops-form-error" role="alert">{formError || error}</p>}
          <button className="ops-button ops-button-primary" disabled={submitting}>{submitting ? 'Signing in…' : 'Sign in securely'}<Icon name="arrow" /></button>
        </form>
        <p className="ops-login-footnote">Access is managed by your system administrator. This portal does not store your password in the browser.</p>
      </section>
      </div>
    </main>
  )
}

function BrandLockup() {
  return <div className="ops-brand"><img src="/dawana-official-logo.png" alt="Dawana Islamic Foundation" /><span><strong>Da&apos;wãnã</strong><small>ISLAMIC FOUNDATION</small></span></div>
}

function OperationsShell({ user, onLogout, logoutError }) {
  const accountRef = useRef(null)
  const [signingOut, setSigningOut] = useState(false)
  const requestLogout = async () => {
    if (signingOut) return
    setSigningOut(true)
    try { await onLogout() } finally { setSigningOut(false) }
  }
  useEffect(() => {
    const dismissAccount = event => { if (accountRef.current?.open && !accountRef.current.contains(event.target)) accountRef.current.open = false }
    const escapeAccount = event => { if (event.key === 'Escape' && accountRef.current?.open) { accountRef.current.open = false; accountRef.current.querySelector('summary')?.focus(); event.stopImmediatePropagation() } }
    document.addEventListener('pointerdown', dismissAccount)
    document.addEventListener('keydown', escapeAccount, true)
    return () => { document.removeEventListener('pointerdown', dismissAccount); document.removeEventListener('keydown', escapeAccount, true) }
  }, [])
  const newComplaints = useNewComplaintCount(user)
  const [passwordOpen, setPasswordOpen] = useState(false)
  const [menuOpen, setMenuOpen] = useState(() => window.matchMedia('(min-width: 901px)').matches)
  const location = useLocation()
  useEffect(() => {
    window.scrollTo(0, 0)
    if (accountRef.current) accountRef.current.open = false
    // Preserve the officer's desktop sidebar choice between pages.
    // Only dismiss the navigation overlay on smaller screens.
    if (window.matchMedia('(max-width: 900px)').matches) setMenuOpen(false)
  }, [location.pathname])
  useEffect(() => {
    const closeOnEscape = (event) => {
      if (event.key === 'Escape' && document.querySelector('.ops-menu-toggle[aria-expanded="true"]') && !document.querySelector('dialog[open], [aria-modal="true"]')) {
        setMenuOpen(false)
        document.querySelector('.ops-menu-toggle')?.focus()
      }
    }
    window.addEventListener('keydown', closeOnEscape)
    return () => window.removeEventListener('keydown', closeOnEscape)
  }, [])
  return (
    <div className="ops-app ops-executive">
      <header className="ops-topbar">
        <button className="ops-menu-toggle" aria-label={menuOpen ? 'Close navigation' : 'Open navigation'} aria-expanded={menuOpen} aria-controls="ops-sidebar" onClick={() => setMenuOpen((open) => !open)}><Icon name="menu" /></button>
        <Link to="/dic/operations" className="ops-top-brand"><BrandLockup /></Link>
        <div className="ops-top-spacer" />{newComplaints > 0 && <Link className="ops-welfare-alert" to="/dic/operations/welfare?status=new" aria-label={`${newComplaints} new welfare complaints`}> <Icon name="clipboard"/><span className="ops-welfare-alert-label">Complaints</span><span className="dic-unread-count">{newComplaints > 99 ? "99+" : newComplaints}</span></Link>}
        <div className="ops-header-appearance"><AppearanceControls /></div>
        <details className="ops-account-menu" ref={accountRef}>
          <summary aria-label="Staff account and sign out"><span className="ops-avatar">{user.display_name.slice(0, 1).toUpperCase()}</span><span className="ops-profile-copy"><strong>{user.display_name}</strong><small>{user.role}</small></span></summary>
          <div className="ops-account-popover">
            <Link className="ops-website-link" to="/">Main website</Link>
            {user.can_access_django_admin && <a className="ops-admin-link" href={backendUrl('/admin/')}>Administration</a>}
            <button type="button" onClick={event => { event.currentTarget.closest('details').open = false; setPasswordOpen(true) }}>Change password</button>
            <button type="button" onClick={requestLogout} disabled={signingOut} aria-label="Sign out"><Icon name="logout" />{signingOut ? 'Signing out…' : 'Sign out'}</button>
          </div>
        </details>
      </header>
      <div className={`ops-body ${menuOpen ? '' : 'navigation-collapsed'}`}>
        {menuOpen && <button type="button" className="ops-drawer-backdrop" aria-label="Dismiss navigation" onClick={() => { setMenuOpen(false); document.querySelector('.ops-menu-toggle')?.focus() }} />}
        <aside id="ops-sidebar" hidden={!menuOpen} className={`ops-sidebar ${menuOpen ? 'is-open' : ''}`}>
          <OperationsNavigation newComplaints={newComplaints} user={user} onSelect={() => { if (window.matchMedia('(max-width: 900px)').matches) setMenuOpen(false) }} renderIcon={name => <Icon name={name} />} />
          <div className="ops-compact-account" aria-label="Account actions">
            {user.can_access_django_admin && <a className="ops-button ops-button-secondary" href={backendUrl('/admin/')}>Administration</a>}
            <button type="button" className="ops-button ops-button-secondary" onClick={() => setPasswordOpen(true)}>Change password</button>
          </div>
          <button type="button" className="ops-sidebar-signout" onClick={requestLogout} disabled={signingOut}><Icon name="logout" />{signingOut ? 'Signing out…' : 'Sign out'}</button>
          <div className="ops-sidebar-footer"><span className="ops-live-dot" />Staff workspace</div>
        </aside>
        <main className="ops-main">{logoutError && <p role="alert" className="ops-signout-error">{logoutError}</p>}<Suspense fallback={<p role="status">Loading page…</p>}><Outlet /></Suspense></main>
      </div>
      {passwordOpen && <StaffPasswordChange onChangePassword={changeOperationsPassword} onClose={() => setPasswordOpen(false)} />}
    </div>
  )
}

function PageHeading({ eyebrow, title, description, action }) {
  return <div className="ops-page-heading"><div><span className="ops-eyebrow">{eyebrow}</span><h1>{title}</h1>{description && <p>{description}</p>}</div>{action}</div>
}

function MetricCard({ title, value, note, icon, to, tone = '' }) {
  const content = <><div className={`ops-metric-icon ${tone}`}><Icon name={icon} /></div><div className="ops-metric-copy"><span>{title}</span><strong>{formatNumber(value)}</strong><small>{note}</small></div>{to && <Icon name="arrow" className="ops-metric-arrow" />}</>
  return to ? <Link to={to} className="ops-metric-card">{content}</Link> : <article className="ops-metric-card">{content}</article>
}

function DashboardPage({ user } = {}) {
  const [activity, setActivity] = useState('')
  const [period, setPeriod] = useState('14')
  const { data, loading, error, retry } = useData(`/dashboard/?days=${period}`, { refreshOnFocus: true, pollMs: 8000, probe: true })
  if (loading) return <><PageHeading eyebrow="DIC 2026" title="Operations overview" description="A live view of registrations, payments and camp readiness." /><LoadingState rows={7} /></>
  if (error && !data) return <><PageHeading eyebrow="DIC 2026" title="Operations overview" /><ErrorState error={error} onRetry={retry} /></>
  const metrics = data.metrics
  const edition = data.edition
  const paidRate = metrics.orders ? Math.round((metrics.verified_paid_orders / metrics.orders) * 100) : 0
  return (
    <>
      <PageHeading eyebrow={edition?.name || 'DIC Operations'} title="Operations overview" description="A clear picture of registrations, payment verification and camp readiness." action={<span className={`ops-registration-state state-${edition?.registration_status || 'draft'}`}><i /> Registration {statusLabel(edition?.registration_status || 'not configured')}</span>} />
      {edition && <div className="ops-edition-banner"><span className="ops-banner-mark"><Icon name="home" /></span><div><strong>{edition.name}</strong><span>{formatDate(edition.camp_start_date)} – {formatDate(edition.camp_end_date)} <b>·</b> {edition.venue}</span></div><span className="ops-edition-status">Registration {statusLabel(edition.registration_status)}</span></div>}
      <button className="ops-button ops-button-secondary" type="button" onClick={retry}>Refresh figures</button>
      {error && <p role="alert">Could not refresh. Showing the last available figures.</p>}
      {activity && <p role="status">{activity}</p>}
      <section className="ops-metric-grid" aria-label="Registration metrics">
        <MetricCard title="Confirmed campers" value={metrics.confirmed_participants} note="Verified payment or authorized complimentary tutor" icon="users" tone="green" to="/dic/operations/participants" />
        <MetricCard title="Registration orders" value={metrics.orders} note="Submitted checkouts, including unpaid attempts" icon="clipboard" to="/dic/operations/registrations" />
        <MetricCard title="Registration attempts" value={metrics.participants} note="Includes unpaid records — not confirmed campers" icon="clipboard" tone="amber" to="/dic/operations/participants" />
        <MetricCard title="Verified paid orders" value={metrics.verified_paid_orders} note={`${paidRate}% of all orders`} icon="card" tone="green" to="/dic/operations/registrations?payment_status=paid" />
        <MetricCard title="Paid-order participants" value={metrics.verified_paid_participants} note="Distinct people in paid orders with successful attempts; separate from eligibility" icon="users" tone="green" to="/dic/operations/participants?payment_status=paid" />
        <MetricCard title="Pending / unpaid" value={metrics.pending_unpaid_orders} note="Orders awaiting payment" icon="card" tone="amber" to="/dic/operations/registrations?payment_status=pending" />
        <MetricCard title="Repricing required" value={metrics.requiring_repricing} note="Needs explicit updated-price acceptance" icon="activity" tone="amber" to="/dic/operations/registrations?requiring_repricing=true" />
        {metrics.reconciliation_cases !== null && <MetricCard title="Reconciliation cases" value={metrics.reconciliation_cases} note="Finance review required" icon="alert" tone="red" to="/dic/operations/payments?status=reconcile" />}
        <MetricCard title="Eligible, unallocated" value={metrics.eligible_unallocated_participants} note="Verified participants without a house" icon="home" tone="gold" to="/dic/operations/houses" />
      </section>
      {edition && user?.permissions?.finance && data.can_view_finance && <FinanceSummaryPanel key={user.id} edition={edition.id} allowed />}
      <details className="ops-help"><summary>Understanding registration counts</summary><p className="ops-count-explanation">Confirmed campers exclude abandoned, pending, failed and expired attempts. Registration attempts do not represent physical arrivals.</p></details>
      <label className="ops-filter">Activity period <select value={period} onChange={(event) => setPeriod(event.target.value)}><option value="7">Last 7 days</option><option value="14">Last 14 days</option><option value="30">Last 30 days</option></select></label>
      <section className="ops-chart-grid">
        <article className="ops-panel ops-activity-panel"><div className="ops-panel-heading"><div><span className="ops-eyebrow">LAST {period} DAYS</span><h2>Registration attempt activity</h2></div><Link to="/dic/operations/registrations" className="ops-text-link">All registrations <Icon name="arrow" /></Link></div><ActivityChart rows={data.registration_activity} /></article>
        <article className="ops-panel"><div className="ops-panel-heading"><div><span className="ops-eyebrow">EDITION BREAKDOWN</span><h2>Registration attempts by category</h2></div></div><BarList rows={data.category_distribution.map((row) => ({ label: row.category_name_snapshot, value: row.participants }))} empty="Category details will appear once registrations begin." /></article>
        <article className="ops-panel"><div className="ops-panel-heading"><div><span className="ops-eyebrow">VERIFICATION</span><h2>Payment status</h2></div></div><StatusDistribution rows={data.payment_distribution} total={metrics.orders} /></article>
        <article className="ops-panel"><div className="ops-panel-heading"><div><span className="ops-eyebrow">CAMP READINESS</span><h2>House allocations</h2></div><Link to="/dic/operations/houses" className="ops-text-link">View houses <Icon name="arrow" /></Link></div><BarList rows={data.house_distribution.map((row) => ({ label: row.name, value: row.allocated_count, meta: row.capacity ? `of ${row.capacity}` : 'participants' }))} empty="No houses are configured for this edition." /></article>
      </section>
      <section className="ops-bottom-grid">
        <article className="ops-panel"><div className="ops-panel-heading"><div><span className="ops-eyebrow">LATEST ACTIVITY</span><h2>Recent registrations</h2></div><Link to="/dic/operations/registrations" className="ops-text-link">View all <Icon name="arrow" /></Link></div><RegistrationTable rows={data.recent_registrations.slice(0, 3)} compact onUpdated={(action, reference) => { setActivity(`${reference}: ${action} completed.`); retry() }} /></article>
        <article className="ops-panel ops-attention-panel"><div className="ops-panel-heading"><div><span className="ops-eyebrow">FOLLOW UP</span><h2>Needs attention</h2></div><span className="ops-attention-count">{data.attention.length}</span></div>{data.attention.length ? <ul className="ops-attention-list">{data.attention.slice(0, 6).map((item, index) => <li key={`${item.order_id}-${index}`}><span className="ops-attention-icon"><Icon name="alert" /></span><div><strong>{item.message}</strong><Link to={`/dic/operations/registrations/${item.order_id}`}>{item.reference}</Link></div><Icon name="arrow" className="ops-attention-arrow" /></li>)}</ul> : <EmptyState title="All clear for now" detail="No registrations currently need administrative attention." />}</article>
      </section>
      <footer className="ops-page-footer">Dawana Islamic Foundation <span>·</span> DIC 2026 Operations</footer>
    </>
  )
}

function ActivityChart({ rows }) {
  if (!rows.length) return <EmptyState title="No registration activity yet" detail="Activity will be charted here when registrations are received." />
  const maximum = Math.max(1, ...rows.map((row) => row.orders))
  return <div className="ops-activity-chart" role="img" aria-label="Registration order activity by day">{rows.map((row) => <div className="ops-activity-column" key={row.date} title={`${formatDate(row.date)}: ${row.orders} orders, ${row.participants} participants`}><div className="ops-activity-bars"><span style={{ height: `${Math.max(3, (row.orders / maximum) * 100)}%` }} /><i style={{ height: `${Math.max(3, (row.participants / Math.max(1, ...rows.map((entry) => entry.participants))) * 100)}%` }} /></div><small>{new Intl.DateTimeFormat('en-GB', { day: '2-digit', month: 'short' }).format(new Date(`${row.date}T12:00:00`))}</small></div>)}</div>
}

function BarList({ rows, empty }) {
  if (!rows.length) return <EmptyState title={empty} />
  const maximum = Math.max(1, ...rows.map((row) => row.value))
  return <div className="ops-bar-list">{rows.map((row) => <div className="ops-bar-row" key={row.label}><div className="ops-bar-label"><span>{row.label}</span><strong>{formatNumber(row.value)} <small>{row.meta}</small></strong></div><div className="ops-bar-track"><i style={{ width: `${Math.max(2, (row.value / maximum) * 100)}%` }} /></div></div>)}</div>
}

function StatusDistribution({ rows, total }) {
  if (!total) return <EmptyState title="No payments to report" detail="Payment status will be summarized after registrations arrive." />
  const colors = { paid: 'success', pending: 'warning', failed: 'danger', refunded: 'neutral' }
  return <div className="ops-status-list">{rows.map((row) => <div className="ops-status-row" key={row.payment_status}><span className={`ops-status-dot ${colors[row.payment_status] || 'neutral'}`} /><span>{statusLabel(row.payment_status)}</span><strong>{formatNumber(row.orders)}</strong><div className="ops-status-track"><i className={colors[row.payment_status] || 'neutral'} style={{ width: `${Math.max(2, (row.orders / total) * 100)}%` }} /></div></div>)}</div>
}

function useFilters(initial = {}) {
  const [searchParams, setSearchParams] = useSearchParams()
  const [filters, setFilters] = useState(() => ({
    ...initial,
    q: searchParams.get('q') || '',
    payment_status: searchParams.get('payment_status') || '',
    archive: searchParams.get('archive') || '',
    status: searchParams.get('status') || '',
    category: searchParams.get('category') || '',
    house: searchParams.get('house') || '',
    date_from: searchParams.get('date_from') || '',
    date_to: searchParams.get('date_to') || '',
    requiring_repricing: searchParams.get('requiring_repricing') || '',
  }))
  const [active, setActive] = useState(filters)
  useEffect(() => {
    const next = Object.fromEntries(Object.keys(filters).map(name => [name, searchParams.get(name) || initial[name] || '']))
    setFilters(next); setActive(next)
  }, [searchParams])
  const submit = (event) => {
    event?.preventDefault()
    const next = Object.fromEntries(Object.entries(filters).filter(([key, value]) => key !== 'page' && value))
    setFilters((current) => ({ ...current, page: '' }))
    setActive({ ...filters, page: '' })
    setSearchParams(next)
  }
  const setPage = (page) => {
    const next = { ...active, page: String(page) }
    setActive(next)
    setFilters(next)
    setSearchParams(Object.fromEntries(Object.entries(next).filter(([, value]) => value)))
  }
  const update = (name, value) => setFilters((current) => ({ ...current, [name]: value }))
  const clear = () => {
    const next = Object.fromEntries(Object.keys(filters).map(key => [key, initial[key] ?? '']))
    setFilters(next)
    setActive(next)
    setSearchParams(Object.fromEntries(Object.entries(next).filter(([,value]) => value)))
  }
  return { filters, active, update, submit, setPage, clear }
}

function buildQuery(filters) {
  const query = new URLSearchParams(Object.fromEntries(Object.entries(filters).filter(([, value]) => value)))
  return query.size ? `?${query}` : ''
}

function SearchBar({ value, onChange, placeholder = 'Search by reference or name' }) {
  return <div className="ops-search"><Icon name="search" /><input aria-label="Search" value={value} onChange={(event) => onChange(event.target.value)} placeholder={placeholder} /><button type="submit">Search</button></div>
}

function DateFilter({ label, value, onChange }) {
  return <label className="ops-filter"><span>{label}</span><input type="date" value={value} onChange={(event) => onChange(event.target.value)} /></label>
}

function FilterSelect({ label, value, onChange, options }) {
  return <label className="ops-filter"><span>{label}</span><select value={value} onChange={(event) => onChange(event.target.value)}><option value="">All {label.toLowerCase()}</option>{options.map(([optionValue, text]) => <option value={optionValue} key={optionValue}>{text}</option>)}</select></label>
}

function RegistrationListPage({ user }) {
  const [activity, setActivity] = useState('')
  const { filters, active, update, submit, setPage, clear } = useFilters()
  const path = `/registrations/${buildQuery(active)}`
  const { data, loading, error, retry } = useData(path)
  const { data: filterOptions } = useData('/filters/')
  return <>
    {activity && <p role="status">{activity}</p>}
    <RegistrationTabs canRestore={Boolean(user?.permissions.registration_cleanup)} />
    <PageHeading eyebrow="DIC 2026" title="Registrations" description="Find registrations and check their payment status." />
    <section className="ops-panel ops-list-panel"><form className="ops-filterbar ops-filterbar-refined" onSubmit={submit}><div className="ops-primary-filters"><SearchBar value={filters.q} onChange={(value) => update('q', value)} /><FilterSelect label="Payment status" value={filters.payment_status} onChange={(value) => update('payment_status', value)} options={ [['pending', 'Pending'], ['paid', 'Paid'], ['failed', 'Failed'], ['refunded', 'Refunded']] } /></div><MoreFilters><FilterSelect label="Registration view" value={filters.archive} onChange={value => update('archive', value)} options={[['active', 'Active registrations'], ['expired', 'Expired archive'], ['archived', 'Archived registrations'], ['all', 'All non-deleted registrations'], ...(user?.permissions.registration_cleanup ? [['trash', 'Trash / Restore']] : [])]} /><FilterSelect label="Order status" value={filters.status} onChange={(value) => update('status', value)} options={ [['submitted', 'Submitted'], ['confirmed', 'Confirmed'], ['cancelled', 'Cancelled']] } /><FilterSelect label="Category" value={filters.category} onChange={(value) => update('category', value)} options={(filterOptions?.categories || []).map((item) => [item.id, item.name])} /><FilterSelect label="House" value={filters.house} onChange={(value) => update('house', value)} options={(filterOptions?.houses || []).map((item) => [item.id, item.name])} /><DateFilter label="From" value={filters.date_from} onChange={(value) => update('date_from', value)} /><DateFilter label="To" value={filters.date_to} onChange={(value) => update('date_to', value)} /></MoreFilters><FilterActions onClear={clear} /></form>
      {loading ? <LoadingState /> : error ? <ErrorState error={error} onRetry={retry} /> : <RegistrationTable rows={data.results} count={data.count} onUpdated={(action, reference) => { setActivity(`${reference}: ${action} completed.`); retry() }} /> }
      {!loading && data?.pages > 1 && <Pagination page={data.page} pages={data.pages} onChange={setPage} />}
    </section>
  </>
}

function RegistrationTable({ rows, count, compact = false, onUpdated }) {
  if (!rows?.length) return <EmptyState title="No registrations found" detail="Registrations will appear here. If you used filters, try clearing them." />
  return <div className="ops-table-wrap">{count !== undefined && <div className="ops-table-caption"><span>{formatNumber(count)} registration order{count === 1 ? '' : 's'}</span></div>}<table className="ops-table"><thead><tr><th>Registration</th><th>Date</th><th>Participants</th><th>Categories</th><th>Payment</th><th>Verification</th>{!compact && <th>Quoted total</th>}<th className="ops-actions-cell">Actions</th></tr></thead><tbody>{rows.map((row) => <tr key={row.id || row.reference}><td><Link className="ops-reference" to={`/dic/operations/registrations/${row.id || row.reference}`}>{(row.id || row.reference).slice(0, 13)}…</Link></td><td>{formatDate(row.created_at)}</td><td>{row.participant_count ?? row.participants ?? row.participants?.length ?? 0}</td><td>{row.categories?.join(', ') || '—'}</td><td><StatusPill value={row.lifecycle?.expired ? 'Expired' : row.payment_status} /></td><td><StatusPill value={verificationLabel(row)} positive={row.verified_paid} /></td>{!compact && <td>{row.quoted_total_ngn ? `₦${Number(row.quoted_total_ngn).toLocaleString('en-NG')}` : '—'}</td>}<td className="ops-actions-cell"><RegistrationRowActions registration={row} onUpdated={onUpdated} /></td></tr>)}</tbody></table></div>
}

function Pagination({ page, pages, onChange }) {
  return <div className="ops-pagination"><span>Page {page} of {pages}</span><div><button disabled={page <= 1} onClick={() => onChange(page - 1)}>Previous</button><button disabled={page >= pages} onClick={() => onChange(page + 1)}>Next</button></div></div>
}

function RegistrationRowActions({ registration, onUpdated }) {
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const deleted = registration.record_state === 'deleted'
  const run = async action => {
    if (busy) return
    const reason = `Administrator confirmed ${action.toLowerCase()} in Operations.`
    const consequences = action === 'Delete'
      ? 'Move this registration to Trash and remove it from normal registration and checkout workflows. Financial evidence is retained. Authorized administrators may restore it; this is not permanent erasure.'
      : action === 'Restore' ? 'Restore this registration from Trash. Existing financial and operational status will be retained. Previous checkout links will remain invalid.'
        : action === 'Unarchive' ? 'Return this registration to normal Operations lists, subject to its existing lifecycle status. Payment evidence and permissions remain unchanged.' : 'Hide this registration from active Operations lists only until explicitly unarchived. Payment processing and evidence remain intact. This is not deletion.'
    if (!window.confirm(`${action} registration ${registration.id}? ${consequences}`)) return
    setBusy(true); setMessage('')
    const endpoint = { Delete: 'delete', Archive: 'archive-test', Restore: 'restore-deleted', Unarchive: 'unarchive' }[action]
    try {
      await postOperationsData(`/registrations/${registration.id}/${endpoint}/`, { confirmation: registration.id, reason })
      if (!onUpdated) setMessage(`${action} completed for ${registration.id}.`)
      onUpdated?.(action, registration.id)
    } catch (error) { setMessage(error.message || `${action} could not be completed.`) }
    finally { setBusy(false) }
  }
  const deleteReason = registration.deletion ? registration.deletion.reason || 'Move this registration to Trash.' : 'Administrator deletion permission is required.'
  const archived = registration.test_cleanup?.archived
  const archiveReason = registration.test_cleanup ? registration.test_cleanup.archive_reason || 'Archive while retaining payment processing.' : 'Administrator archival permission is required.'
  return <div className="ops-registration-actions">{deleted && <strong>Deleted / Trash</strong>}{!deleted && registration.test_cleanup?.archived && <strong>Archived</strong>}<button className="ops-button ops-button-secondary" type="button" disabled={busy || !registration.deletion?.eligible} title={deleteReason} onClick={() => run('Delete')}>Delete</button><button className="ops-button ops-button-secondary" type="button" disabled={busy || !registration.test_cleanup?.can_archive || registration.test_cleanup?.archived} title={archiveReason} onClick={() => run('Archive')}>Archive</button>{!deleted && archived && <button className="ops-button ops-button-secondary" type="button" disabled={busy || !registration.test_cleanup?.can_unarchive} onClick={() => run('Unarchive')}>Unarchive</button>}{deleted && <button className="ops-button" type="button" disabled={busy || !registration.restore?.eligible} title={registration.restore?.reason || ''} onClick={() => run('Restore')}>Restore</button>}{registration.deletion && !registration.deletion.eligible && <small>{deleteReason}</small>}{deleted && !registration.restore?.eligible && <small>{registration.restore?.reason}</small>}{message && <small role="status">{message}</small>}</div>
}

function RegistrationDeletion({ registration, onDeleted }) {
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [deleted, setDeleted] = useState(false)
  const remove = async event => {
    event.preventDefault()
    if (busy || !window.confirm(`Delete registration ${registration.id}? It will move to Trash, disappear from normal workflows and lose checkout access. Financial evidence stays protected. An authorized administrator can restore it.`)) return
    setBusy(true); setMessage('')
    try {
      await postOperationsData(`/registrations/${registration.id}/delete/`, { confirmation: registration.id, reason: reason.trim() || 'Administrator confirmed deletion in Operations.' })
      onDeleted(); setDeleted(true); setMessage(`Registration ${registration.id} was moved to Trash.`)
    } catch (error) { setMessage(error.message || 'Deletion could not be completed. Refresh and review eligibility.') }
    finally { setBusy(false) }
  }
  if (deleted) return <section className="ops-panel"><p role="status">{message}</p><Link className="ops-button" to="/dic/operations/registrations">Return to refreshed registrations</Link></section>
  return <section className="ops-panel"><h2>Delete registration</h2>{registration.deletion.eligible ? <form onSubmit={remove}><p>Delete moves this registration to Trash and removes checkout access. Financial references and audit history remain. An administrator may restore it. This is distinct from Archive.</p><label>Reason for deleting this registration<textarea maxLength={1000} value={reason} onChange={event => setReason(event.target.value)} /></label><button className="ops-button" type="submit" disabled={busy}>{busy ? 'Deleting...' : 'Delete registration'}</button></form> : <><p>{registration.deletion.reason}</p><button className="ops-button ops-button-secondary" disabled>Delete registration</button></>}{message && <p role="alert">{message}</p>}</section>
}

function RegistrationArchive({ registration, onArchived, onRefresh }) {
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const cleanup = registration.test_cleanup
  const labels = { no_payment_attempt: 'No payment attempt recorded', failed_evidence_retained: 'Failed or rejected payment: evidence retained', reconciliation_required: 'Payment evidence requires reconciliation', payment_in_progress_or_unknown: 'Payment is in progress or uncertain', successful_or_protected: 'Successful or protected payment evidence' }
  const archive = async event => {
    event.preventDefault()
    if (busy || !window.confirm(`${cleanup.archived ? 'Unarchive' : 'Archive'} registration ${registration.id}? All payment evidence and payment processing remain intact. This is not permanent deletion.`)) return
    setBusy(true); setMessage('')
    try { await postOperationsData(`/registrations/${registration.id}/${cleanup.archived ? 'unarchive' : 'archive-test'}/`, { confirmation: registration.id, reason: reason.trim() || 'Administrator confirmed archival change in Operations.' }); onArchived(cleanup.archived ? 'unarchived' : 'archived') }
    catch (error) { setMessage(error.message || 'Archival could not be completed.') }
    finally { setBusy(false) }
  }
  const recheck = async () => {
    setBusy(true); setMessage('')
    try { await postOperationsData(`/registrations/${registration.id}/recheck-payment/`, {}); setMessage('Existing payment evidence checked.'); onRefresh() }
    catch (error) { setMessage(error.message || 'The provider could not confirm the payment. Evidence remains protected.'); onRefresh() }
    finally { setBusy(false) }
  }
  return <section className="ops-panel"><h2>Archive registration</h2><p>{labels[cleanup.payment_state]}</p><p>Archive hides this registration from active Operations lists until an administrator unarchives it. Payment evidence and processing remain unchanged. This is separate from Delete.</p>{cleanup.archived && <p role="status">This registration is archived.</p>}{(cleanup.archived ? cleanup.can_unarchive : cleanup.can_archive) ? <form onSubmit={archive}><label>Reason for {cleanup.archived ? 'unarchiving' : 'archiving'} this registration<textarea maxLength={1000} value={reason} onChange={event => setReason(event.target.value)} /></label><button className="ops-button ops-button-secondary" disabled={busy}>{cleanup.archived ? 'Unarchive registration' : 'Archive registration'}</button></form> : <p>{cleanup.archive_reason}</p>}{cleanup.can_recheck && cleanup.payment_state !== 'no_payment_attempt' && <button className="ops-button ops-button-secondary" type="button" disabled={busy} onClick={recheck}>Recheck existing payment</button>}<Link to="/dic/operations/registrations?archive=archived">View archived registrations</Link>{message && <p role="status">{message}</p>}</section>
}

function RegistrationDetailPage({ user }) {
  const [deleted, setDeleted] = useState(false)
  const { publicId } = useParamsSafe()
  const { data, loading, error, retry } = useData(`/registrations/${publicId}/`)
  if (deleted) return <section className="ops-panel"><p role="status">Registration {publicId} {deleted === 'unarchived' ? 'was unarchived. Existing payment status remains unchanged.' : deleted === 'archived' ? 'was archived from the active list. Payment evidence remains intact.' : deleted === 'restored' ? 'was restored from Trash. Previous checkout links remain invalid.' : 'was moved to Trash. Financial evidence remains protected.'}</p><Link className="ops-button" to="/dic/operations/registrations">Return to refreshed registrations</Link><Link className="ops-button ops-button-secondary" to="/dic/operations/registrations?archive=trash">Trash / Restore deleted registrations</Link></section>
  if (loading) return <><BackLink to="/dic/operations/registrations" label="Registrations" /><LoadingState rows={5} /></>
  if (error) return <><BackLink to="/dic/operations/registrations" label="Registrations" /><ErrorState error={error} onRetry={retry} /></>
  return <>
    <BackLink to="/dic/operations/registrations" label="Registrations" />
    {data.record_state === 'deleted' && <section className="ops-panel"><h2>Registration in Trash</h2><p>Deleted {formatDate(data.deleted_at)}. It is excluded from normal registration and payment workflows.</p><RegistrationRowActions registration={data} onUpdated={action => setDeleted(action === 'Restore' ? 'restored' : 'deleted')} /></section>}
    {data.deletion && data.record_state !== 'deleted' && <RegistrationDeletion key={data.id} registration={data} onDeleted={() => setDeleted('deleted')} />}
    {data.test_cleanup && data.record_state !== 'deleted' && <RegistrationArchive key={`cleanup-${data.id}`} registration={data} onArchived={action => setDeleted(action)} onRefresh={retry} />}
    {data.management_url && data.record_state !== 'deleted' && <section className="ops-panel"><h2>Manage this registration</h2><p>Cancel an eligible unpaid booking to remove it from active lists, or restore a reviewed cancellation. Each action requires confirmation. Payment attempts, issued IDs and check-ins remain protected.</p><a className="ops-button ops-button-secondary" href={backendUrl(data.management_url)}>Review cancellation or restoration</a><Link className="ops-button ops-button-secondary" to="/dic/operations/registrations?archive=all&amp;status=cancelled">View cancelled registrations</Link>{user.role === 'System Administrator' && <p><a href={backendUrl('/admin/accounts/user/')}>Review unused accounts in Administration</a>. Account removal is separate and remains subject to protected-record checks.</p>}<p className="ops-small-note">Cancellation retains history. Delete moves a registration to Trash; Archive is a separate list-only action.</p></section>}
    <PageHeading eyebrow="Registration details" title={data.id} description={`Submitted ${formatDate(data.submitted_at)} · ${data.participant_count} individual participant${data.participant_count === 1 ? '' : 's'}`} action={<StatusPill value={data.registration_basis === 'tutor' ? verificationLabel(data) : data.verified_paid ? 'Verified paid' : data.payment_status} positive={data.verified_paid} />} />
    <div className="ops-detail-grid"><section className="ops-panel"><div className="ops-panel-heading"><div><span className="ops-eyebrow">ORDER SUMMARY</span><h2>Registration status</h2></div></div><DetailRow label="Registration status" value={<StatusPill value={data.lifecycle?.expired ? 'Expired' : data.status} />} /><DetailRow label="Payment status" value={<StatusPill value={data.registration_basis === 'tutor' ? verificationLabel(data) : data.verified_paid ? 'Verified paid' : data.payment_status} positive={data.verified_paid} />} /><DetailRow label="Current quoted total" value={`₦${Number(data.quoted_total_ngn).toLocaleString('en-NG')}`} /><DetailRow label="Categories" value={data.categories.join(', ') || '—'} /><DetailRow label="Recovery" value={data.recovery_status} />{data.requires_repricing && <div className="ops-callout"><Icon name="alert" /><span>This unpaid order has an outdated quote. Staff cannot start payment using the old amount; the registrant must accept the updated quote.</span></div>}</section>
      {data.registrant && <section className="ops-panel"><div className="ops-panel-heading"><div><span className="ops-eyebrow">PRIMARY REGISTRANT</span><h2>Guardian details</h2></div></div><DetailRow label="Name" value={data.registrant.name || '—'} /><DetailRow label="Email" value={data.registrant.email || '—'} /><DetailRow label="Phone" value={data.registrant.phone || '—'} /></section>}</div>
    <section className="ops-panel ops-detail-panel"><div className="ops-panel-heading"><div><span className="ops-eyebrow">ORDER CONTENTS</span><h2>Participants</h2></div></div><div className="ops-participant-cards">{data.participants.map((person) => <article className="ops-person-card" key={person.id}><div className="ops-person-avatar">{person.name.slice(0, 1).toUpperCase()}</div><div className="ops-person-main"><Link to={`/dic/operations/participants/${person.id}`}><strong>{person.name}</strong></Link><span>{person.category} · ₦{Number(person.quoted_fee_ngn).toLocaleString('en-NG')}</span>{person.email && <small>{person.email} · {person.phone}</small>}</div><div className="ops-person-tags"><StatusPill value={person.verified_paid ? 'Verified paid' : 'Unpaid'} positive={person.verified_paid} />{person.allocations.map((allocation) => <span className="ops-house-tag" key={`${allocation.edition_year}-${allocation.house}`}>{allocation.house}</span>)}</div></article>)}</div></section>
    {user?.role === 'System Administrator' && <AccountRecovery key={publicId} orderReference={publicId} />}
    {user.permissions.manage_order_lifecycle && data.payment_attempts?.filter(attempt => attempt.reconciliation_reason === 'order_expired' || attempt.resolution_count > 0).map(attempt => <LatePaymentResolution key={attempt.reference} reference={attempt.reference} onUpdated={retry} />)}
    {data.pricing_revisions && <section className="ops-panel ops-detail-panel"><div className="ops-panel-heading"><div><span className="ops-eyebrow">PRICE HISTORY</span><h2>Pricing revisions</h2></div></div>{data.pricing_revisions.length ? data.pricing_revisions.map((revision) => <DetailRow key={revision.revision} label={`Revision ${revision.revision} · ${formatDate(revision.created_at)}`} value={`₦${Number(revision.total_ngn).toLocaleString('en-NG')}${revision.accepted_at ? ' · accepted' : ''}`} />) : <EmptyState title="No pricing revisions" />}</section>}
    {data.payment_attempts && <section className="ops-panel ops-detail-panel"><div className="ops-panel-heading"><div><span className="ops-eyebrow">FINANCE REVIEW</span><h2>Payment attempts</h2></div></div>{data.payment_attempts.length ? data.payment_attempts.map((attempt) => <DetailRow key={attempt.reference} label={`${attempt.reference} · ${statusLabel(attempt.status)}`} value={attempt.provider_paid_at ? formatDate(attempt.provider_paid_at, { timeStyle: 'short' }) : attempt.reconciliation_reason || 'Provider time unavailable'} />) : <EmptyState title="No payment attempts" />}</section>}
  </>
}

function useParamsSafe() {
  const location = useLocation()
  const parts = location.pathname.split('/')
  return { publicId: parts[parts.length - 1], participantId: parts[parts.length - 1] }
}

function BackLink({ to, label }) {
  return <Link to={to} className="ops-back-link">← {label}</Link>
}

function DetailRow({ label, value }) {
  return <div className="ops-detail-row"><span>{label}</span><strong>{value}</strong></div>
}

function ParticipantListPage() {
  const { filters, active, update, submit, setPage, clear } = useFilters()
  const { data, loading, error, retry } = useData(`/participants/${buildQuery(active)}`)
  const { data: filterOptions } = useData('/filters/')
  return <>
    <PageHeading eyebrow="DIC 2026" title="Participants" description={data?.count === undefined ? 'Participant information is unavailable.' : `${formatNumber(data.count)} participant records.`} />
    <section className="ops-panel ops-list-panel"><form className="ops-filterbar ops-filterbar-refined" onSubmit={submit}><div className="ops-primary-filters"><SearchBar value={filters.q} onChange={(value) => update('q', value)} placeholder="Search participant name" /><FilterSelect label="Payment status" value={filters.payment_status} onChange={(value) => update('payment_status', value)} options={ [['pending', 'Pending'], ['paid', 'Paid'], ['failed', 'Failed']] } /><FilterSelect label="Category" value={filters.category} onChange={(value) => update('category', value)} options={(filterOptions?.categories || []).map((item) => [item.id, item.name])} /></div><MoreFilters><FilterSelect label="House" value={filters.house} onChange={(value) => update('house', value)} options={(filterOptions?.houses || []).map((item) => [item.id, item.name])} /><DateFilter label="From" value={filters.date_from} onChange={(value) => update('date_from', value)} /><DateFilter label="To" value={filters.date_to} onChange={(value) => update('date_to', value)} /></MoreFilters><FilterActions onClear={clear} /></form>{loading ? <LoadingState /> : error ? <ErrorState error={error} onRetry={retry} /> : <><ParticipantTable rows={data?.results || []} count={data?.count} />{data?.pages > 1 && <Pagination page={data.page} pages={data.pages} onChange={setPage} />}</>}</section>
  </>
}

function ParticipantTable({ rows, count }) {
  if (!rows.length) return <EmptyState title="No participants found" detail="Try adjusting your search or filters." />
  return <div className="ops-table-wrap"><div className="ops-table-caption">{formatNumber(count)} participants</div><table className="ops-table"><thead><tr><th>Participant</th><th>Registration reference</th><th>Category</th><th>Verified payment</th><th>House</th><th>Registration date</th></tr></thead><tbody>{rows.map((row) => <tr key={row.id}><td><Link className="ops-reference" to={`/dic/operations/participants/${row.id}`}>{row.name}</Link></td><td><Link to={`/dic/operations/registrations/${row.registration_order_id}`} className="ops-muted-link">{row.registration_reference?.slice(0, 13)}…</Link></td><td>{row.category || '—'}</td><td><StatusPill value={row.verified_paid ? 'Verified paid' : row.payment_status || 'unpaid'} positive={row.verified_paid} /></td><td>{row.house || 'Unallocated'}</td><td>{formatDate(row.registration_date)}</td></tr>)}</tbody></table></div>
}

function ParticipantDetailPage({ user }) {
  const { participantId } = useParamsSafe()
  const { data, loading, error, retry } = useData(`/participants/${participantId}/`)
  if (loading) return <LoadingState rows={5} />
  if (error) return <ErrorState error={error} onRetry={retry} />
  return <>
    <BackLink to="/dic/operations/participants" label="Participants" />
    <PageHeading eyebrow="Participant profile" title={data.name} description={`Registration reference ${data.registration_reference || 'not available'}`} />
    <section className="ops-panel ops-detail-panel"><div className="ops-panel-heading"><div><span className="ops-eyebrow">REGISTRATION</span><h2>Participant details</h2></div><StatusPill value={data.registration_basis === 'tutor' ? verificationLabel(data) : data.verified_paid ? 'Verified paid' : data.payment_status || 'unpaid'} positive={data.verified_paid} /></div><DetailRow label="Category" value={data.category || '—'} /><DetailRow label="House" value={data.house || 'Unallocated'} /><DetailRow label="Academic status" value={data.academic_status} /><DetailRow label="Occupation" value={data.occupation} /><DetailRow label="Marital status" value={data.marital_status} />{user.permissions.contact_information && <><DetailRow label="Email" value={data.email} /><DetailRow label="Phone" value={data.phone} /><DetailRow label="Address" value={data.address} /><DetailRow label="Date of birth" value={data.date_of_birth ? formatDate(data.date_of_birth) : data.age_declaration === 'adult' ? 'Adult (18+) ? exact DOB not disclosed' : 'Not supplied'} /><DetailRow label="Height" value={data.height_cm == null ? 'Not supplied' : `${data.height_cm} cm`} /><DetailRow label="Weight" value={data.weight_kg == null ? 'Not supplied' : `${data.weight_kg} kg`} /></>}</section>
  </>
}

function PaymentsPage() {
  const { filters, active, update, submit, setPage, clear } = useFilters()
  const { data, loading, error, retry } = useData(`/payments/${buildQuery(active)}`)
  const { data: filterOptions } = useData('/filters/')
  return <>
    <PageHeading eyebrow="Finance operations" title="Registration payments" description="Historical payment attempts include Active, Archived and Deleted registrations. Deletion does not refund a payment." />
    <section className="ops-panel ops-list-panel"><form className="ops-filterbar ops-filterbar-refined" onSubmit={submit}><div className="ops-primary-filters"><SearchBar value={filters.q} onChange={(value) => update('q', value)} placeholder="Search order or payment reference" /><FilterSelect label="Payment status" value={filters.status} onChange={(value) => update('status', value)} options={ [['successful', 'Successful'], ['pending', 'Pending'], ['failed', 'Failed'], ['amount_mismatch', 'Amount mismatch'], ['reconcile', 'Reconciliation required']] } /></div><MoreFilters><FilterSelect label="Category" value={filters.category} onChange={(value) => update('category', value)} options={(filterOptions?.categories || []).map((item) => [item.id, item.name])} /><FilterSelect label="House" value={filters.house} onChange={(value) => update('house', value)} options={(filterOptions?.houses || []).map((item) => [item.id, item.name])} /><DateFilter label="From" value={filters.date_from} onChange={(value) => update('date_from', value)} /><DateFilter label="To" value={filters.date_to} onChange={(value) => update('date_to', value)} /></MoreFilters><FilterActions onClear={clear} /></form>{loading ? <LoadingState /> : error ? <ErrorState error={error} onRetry={retry} /> : <><PaymentTable rows={data.results} count={data.count} />{data.pages > 1 && <Pagination page={data.page} pages={data.pages} onChange={setPage} />}</>}</section>
  </>
}

function PaymentTable({ rows, count }) {
  if (!rows?.length) return <EmptyState title="No payment attempts found" detail="Payment attempts will appear here after checkout begins." />
  return <div className="ops-table-wrap"><div className="ops-table-caption">{formatNumber(count)} payment attempts</div><table className="ops-table"><thead><tr><th>Order / payment reference</th><th>Registration lifecycle</th><th>Expected</th><th>Provider amount</th><th>Verification</th><th>Provider time</th><th>Reconciliation</th></tr></thead><tbody>{rows.map((row) => <tr key={row.reference}><td><Link className="ops-reference" to={`/dic/operations/registrations/${row.order_reference}`}>{row.order_reference.slice(0, 13)}…</Link><small className="ops-cell-secondary">{row.reference}</small></td><td>{row.registration_state}</td><td>{row.currency} {Number(row.expected_amount_ngn).toLocaleString('en-NG')}</td><td>{row.provider_amount_ngn ? `${row.provider_currency || row.currency} ${Number(row.provider_amount_ngn).toLocaleString('en-NG')}` : 'Unavailable'}</td><td><StatusPill value={row.verified_paid ? 'Verified paid' : row.status} positive={row.verified_paid} /></td><td>{formatDate(row.provider_paid_at, { timeStyle: 'short' })}</td><td>{row.reconciliation_reason || '—'}</td></tr>)}</tbody></table></div>
}


function HouseDocuments({ house, edition, onClose }) {
  const path = '/houses/' + house.id + '/documents/?edition=' + edition
  const {data,error} = useArrivalSnapshot(path)
  const loading = !data&&!error
  const [day, setDay] = useState('')
  const selected = day || data?.start_date || ''
  const base = (import.meta.env?.VITE_API_BASE_URL || '/api/v1').replace(/\/$/, '') + '/dic/operations'
  return <OperationsDialog label={`${house.name} members and downloads`} onDismiss={onClose}>
    <div className="ops-panel-heading"><h2>{house.name} — members</h2><button type="button" className="ops-button" onClick={onClose}>Close</button></div>
    {loading && <LoadingState />}{error && <p role="alert">{error} — verify latest status at the desk.</p>}
    {data && <><ArrivalTotals totals={data.totals}/><p>{data.members.length} assigned members</p><div className="ops-house-document-actions"><a className="ops-button ops-button-secondary" href={base + path + '&output=register'}>Download register (PDF)</a><a className="ops-button ops-button-secondary" href={base+path+'&output=register&format=xlsx'}>Excel register</a>{data.can_view_scores && <a className="ops-button ops-button-secondary" href={base+path+'&output=scores'}>Download scoring report (PDF)</a>}<label className="ops-form-field">Activity date<input type="date" min={data.start_date} max={data.end_date} value={selected} onChange={e=>setDay(e.target.value)}/></label><a className="ops-button ops-button-primary" href={base+path+'&output=worksheet&date='+encodeURIComponent(selected)}>Download daily worksheet (PDF)</a></div>
      <ArrivalTable rows={data.members}/></>}
  </OperationsDialog>
}

function HousesPage() {
  const [selectedHouse,setSelectedHouse] = useState(null)
  const [page, setPage] = useState(1)
  const [houseSearch,setHouseSearch] = useState(''), [houseDraft,setHouseDraft] = useState('')
  const { data, loading, error, retry } = useData(`/houses/?compact=1&page=${page}&q=${encodeURIComponent(houseSearch)}`)
  const { data: reviews, retry: reloadReviews } = useData('/housing/jobs/')
  const [retryingJob, setRetryingJob] = useState(null)
  const [retryError, setRetryError] = useState('')
  const [reviewReasons, setReviewReasons] = useState({})
  const allocations = data?.allocations?.results || []
  const retryHousing = async (job) => {
    const reason = reviewReasons[job.id] || ''
    if (reason.trim().length < 5 || reason.trim().length > 500) {
      setRetryError('Please provide a review reason between 5 and 500 characters.')
      return
    }
    setRetryError('')
    setRetryingJob(job.id)
    try {
      await postOperationsData(`/housing/jobs/${job.id}/retry/`, { reason: reason.trim() })
      setReviewReasons(current => ({ ...current, [job.id]: '' }))
      reloadReviews()
      retry()
    } catch (failure) {
      setRetryError(failure.message || 'Could not queue housing retry.')
    } finally {
      setRetryingJob(null)
    }
  }
  if (loading) return <><PageHeading eyebrow="Camp readiness" title="House allocation" description="See houses and participant assignments. Changes are made by authorised housing staff." /><LoadingState /></>
  return <>
    <PageHeading eyebrow="Camp readiness" title="House allocation" description="See houses and participant assignments. Changes are made by authorised housing staff." />
    {error ? <ErrorState error={error} onRetry={retry} /> : <>
      
      <div className="ops-summary-strip"><div><span>Eligible unallocated participants</span><strong>{formatNumber(data.eligible_unallocated)}</strong></div><div><span>Configured houses</span><strong>{formatNumber(data.houses.length)}</strong></div></div>
      <section className="ops-panel ops-detail-panel"><div className="ops-panel-heading"><div><span className="ops-eyebrow">SUPERVISOR REVIEW</span><h2>Awaiting house allocation</h2><p>Unresolved allocations do not affect verified payments or Camper Portal access.</p></div></div>
        {retryError && <p className="ops-form-error" role="alert">{retryError}</p>}
        {(reviews?.jobs || []).length ? <div className="ops-housing-review-list">{reviews.jobs.map(job => <article className="ops-housing-review-card" key={job.id}><div className="ops-housing-review-heading"><strong>{job.participant}</strong><StatusPill value={job.state} /></div><p>{job.reason || 'Review needed'}</p>{reviews.can_retry ? <div className="ops-housing-review-controls"><label className="ops-form-field">Review reason<input type="text" maxLength={500} value={reviewReasons[job.id] || ''} onChange={event => setReviewReasons(current => ({ ...current, [job.id]: event.target.value }))} placeholder="Reason for supervised retry" /></label><button type="button" className="ops-button ops-button-secondary" disabled={retryingJob !== null || (reviewReasons[job.id] || '').trim().length < 5} onClick={() => retryHousing(job)}>{retryingJob === job.id ? 'Queuing…' : 'Retry allocation'}</button></div> : <p>Housing supervisor required</p>}</article>)}</div> : <p>No held or failed housing cases require staff review.</p>}
      </section>
      <section className="ops-house-grid">{data.houses.length ? data.houses.map((house) => <article className="ops-house-card" key={house.id}><span className="ops-house-icon" style={{ border: house.badge_colour && /^#[0-9a-fA-F]{6}$/.test(house.badge_colour) ? `3px solid ${house.badge_colour}` : undefined }}><Icon name="home" /></span><div><h2>{house.name}</h2><p>{statusLabel(house.gender)} <span>·</span> {statusLabel(house.status)}</p></div><strong>{formatNumber(house.allocated_count)}<small>{house.capacity ? ` / ${house.capacity}` : ' assigned'}</small></strong>{Number(house.capacity)>0 && <div className="ops-house-occupancy" role="meter" aria-label={`${house.name} occupancy`} aria-valuemin={0} aria-valuemax={Number(house.capacity)} aria-valuenow={Math.min(Number(house.capacity), Number(house.allocated_count)||0)} aria-valuetext={`${house.allocated_count} of ${house.capacity} assigned`}><i style={{width: `${Math.min(100,Math.max(0,100*Number(house.allocated_count)/Number(house.capacity)))}%`}} /></div>}<button type="button" className="ops-button ops-button-secondary" onClick={()=>setSelectedHouse(house)}>View members and downloads</button></article>) : <div className="ops-panel"><EmptyState title="No houses configured" detail="House names and capacities are managed by authorized administrators." /></div>}</section>
      {selectedHouse && data.edition && <HouseDocuments key={selectedHouse.id} house={selectedHouse} edition={data.edition.id} onClose={()=>setSelectedHouse(null)}/>}
      <section className="ops-panel ops-detail-panel"><h2>Find a camper’s house</h2><form className="ops-house-search" onSubmit={event=>{event.preventDefault();setPage(1);setHouseSearch(houseDraft.trim())}}><input aria-label="Camper name" type="search" value={houseDraft} maxLength={200} onChange={event=>setHouseDraft(event.target.value)} placeholder="Search camper name"/><button className="ops-button ops-button-primary">Search</button><button type="button" className="ops-button" onClick={()=>{setHouseDraft('');setHouseSearch('');setPage(1)}}>Clear</button></form>{houseSearch && <>{allocations.length ? <ul className="ops-attention-list">{allocations.map(item=><li key={item.participant_id}><Link to={`/dic/operations/participants/${item.participant_id}`}>{item.participant}</Link><strong>{item.house}</strong></li>)}</ul>:<p>No matching allocated campers.</p>}{data.allocations.pages>1 && <Pagination page={data.allocations.page} pages={data.allocations.pages} onChange={setPage}/>}</>}</section>
    </>}
  </>
}

function ReportsPage({ user }) {
  const [report, setReport] = useState('registrations')
  const [format, setFormat] = useState('docx')
  const [filters, setFilters] = useState({ q: '', payment_status: '', status: '', category: '', house: '', date_from: '', date_to: '' })
  const [downloading, setDownloading] = useState(false)
  const [error, setError] = useState('')
  const { data: filterOptions } = useData('/filters/')
  const updateFilter = (name, value) => setFilters((current) => ({ ...current, [name]: value }))
  const reports = useMemo(() => [
    ['registrations', 'Registrations'],
    ['participants', 'Participants'],
    ...(user.permissions.finance ? [['payments', 'Payments']] : []),
    ['categories', 'Categories'],
    ['houses', 'Houses'],
    ['attention', 'Administrative attention'],
  ], [user.permissions.finance])
  const download = async () => {
    setDownloading(true)
    setError('')
    try {
      await downloadOperationsReport({ report, format, filters })
    } catch (downloadError) {
      setError(downloadError.message)
    } finally {
      setDownloading(false)
    }
  }
  return <>
    <PageHeading eyebrow="Reporting" title="Detailed data exports" description="Export authorized individual operational records when you need booking-level data." />
    <section className="ops-report-layout"><div className="ops-panel ops-report-form"><div className="ops-panel-heading"><h2>Choose your report</h2></div>
      <label className="ops-form-field">Report type<select value={report} onChange={(event) => setReport(event.target.value)}>{reports.map(([value, text]) => <option value={value} key={value}>{text}</option>)}</select></label>
      <div className="ops-form-field"><span>File format</span><div className="ops-format-options"><button aria-pressed={format === 'docx'} className={format === 'docx' ? 'selected' : ''} onClick={() => setFormat('docx')} type="button"><b>W</b><span>Word document<small>.docx</small></span></button><button aria-pressed={format === 'csv'} className={format === 'csv' ? 'selected' : ''} onClick={() => setFormat('csv')} type="button"><b>▦</b><span>Spreadsheet<small>.csv</small></span></button></div></div>
      <MoreFilters label="Optional report filters"><div className="ops-report-filters"><label className="ops-form-field">Search<input value={filters.q} onChange={(event) => updateFilter('q', event.target.value)} placeholder="Reference or participant name" /></label><div className="ops-date-fields"><label className="ops-form-field">From<input type="date" value={filters.date_from} onChange={(event) => updateFilter('date_from', event.target.value)} /></label><label className="ops-form-field">To<input type="date" value={filters.date_to} onChange={(event) => updateFilter('date_to', event.target.value)} /></label></div>{['registrations', 'participants', 'payments'].includes(report) && <><label className="ops-form-field">Payment status<select value={filters.payment_status} onChange={(event) => updateFilter('payment_status', event.target.value)}><option value="">All statuses</option><option value="pending">Pending</option><option value="paid">Paid</option><option value="failed">Failed</option><option value="refunded">Refunded</option></select></label><label className="ops-form-field">Category<select value={filters.category} onChange={(event) => updateFilter('category', event.target.value)}><option value="">All categories</option>{(filterOptions?.categories || []).map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label><label className="ops-form-field">House<select value={filters.house} onChange={(event) => updateFilter('house', event.target.value)}><option value="">All houses</option>{(filterOptions?.houses || []).map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label></>}<button type="button" className="ops-button ops-button-secondary" onClick={() => setFilters(current => Object.fromEntries(Object.keys(current).map(key => [key, ''])))}>Clear filters</button></div></MoreFilters>
      {error && <p className="ops-form-error" role="alert">{error}</p>}<button className="ops-button ops-button-primary ops-download-button" onClick={download} disabled={downloading || !user.permissions.export_reports}>{downloading ? 'Preparing report…' : `Download ${format.toUpperCase()}`}<Icon name="arrow" /></button><p className="ops-report-note">Both formats use your filters and account permissions.</p>
    </div>
      <aside className="ops-panel ops-report-aside"><span className="ops-report-aside-icon"><Icon name="file" /></span><h2>Detailed source exports</h2><p>These files contain individual administrative records. For polished reports with key figures and charts, use the main Reports page.</p><HelpDetails label="Export and privacy details"><ul><li>CSV values are protected against spreadsheet formulas.</li><li>Every download is recorded in the audit activity.</li><li>Recovery codes, tokens and payment authorization URLs are never exported.</li></ul></HelpDetails></aside>
    </section>
  </>
}

function ActivityPage() {
  const [page, setPage] = useState(1)
  const { data, loading, error, retry } = useData(`/activity/?page_size=50&page=${page}`)
  return <>
    <PageHeading eyebrow="Security & accountability" title="Activity log" description="See important actions performed by staff." />
    {data?.pages > 1 && <Pagination page={data.page} pages={data.pages} onChange={setPage} />}
    <section className="ops-panel ops-list-panel">{loading ? <LoadingState /> : error ? <ErrorState error={error} onRetry={retry} /> : data.results.length ? <div className="ops-activity-list">{data.results.map((event) => <article key={event.id}><span className="ops-activity-avatar">{event.actor.slice(0, 1).toUpperCase()}</span><div><strong>{statusLabel(event.action)}</strong><p>{event.actor} · {event.target_type}{event.target_id ? ` · ${event.target_id}` : ''}</p></div><time>{formatDate(event.created_at, { timeStyle: 'short' })}</time></article>)}</div> : <EmptyState title="No activity recorded yet" detail="Sensitive admin actions and report downloads will be listed here." />}</section>
  </>
}

export default Operations
export { RegistrationListPage, ParticipantListPage, PaymentsPage, ReportsPage, HousesPage }

