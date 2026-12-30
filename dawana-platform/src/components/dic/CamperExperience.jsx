import CamperLearningResources from './CamperLearningResources'
import { CamperGratitude } from "./Gratitude"
import CamperQuran from './CamperQuran'
import CamperKahoot from './CamperKahoot'
import CamperInstall from './CamperInstall'
import { CamperPlaceholder, useCamperPrefetch } from './CamperReadContext'
import CamperDay, { useCamperDay } from './CamperDay'
import CamperApprovedActivities from './CamperApprovedActivities'
import CamperResources from './CamperResources'
import CamperTickets from './CamperTickets'
import CamperSelect from './CamperSelect'
import { useEffect, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { getRegistrationOptions } from '../../services/dicApi'
import { CamperProfile, CamperExplore, CamperArena } from './CamperWorldSections'
import { campDate } from '../../services/dicPresentation'
import { camperKey, selectedCamper } from '../../services/camperSelection'
import CamperScores from './CamperScores'
import CamperBrand from './CamperBrand'
import CampUpdates from './CampUpdates'
import CamperHome from './CamperHome'
import { portalDestinations, portalView, activeDestination, digitalIDState } from '../../services/premiumPortal'
import './PremiumCamperPortal.css'
import './CamperWorld.css'

const destinations = portalDestinations
export function PortalIcon({ name }) {
  const paths = { home: 'M3 10 12 3l9 7v11h-6v-7H9v7H3Z', points: 'm12 3 3 6 7 1-5 5 1 7-6-3-6 3 1-7-5-5 7-1Z', houses: 'M4 21V8l8-5 8 5v13M8 21v-7h8v7M8 9h.01M16 9h.01', camp: 'm3 21 9-18 9 18H3Zm6 0 3-6 3 6', profile: 'M20 21v-2a8 8 0 0 0-16 0v2M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z' }
  const extras = { learning:'M12 5c-3-2-6-2-9-1v15c3-1 6-1 9 1 3-2 6-2 9-1V4c-3-1-6-1-9 1Zm0 0v15M6 8h3m6 0h3M6 12h3m6 0h3', slides:'M3 4h18v13H3Zm9 13v4m-4 0h8M7 8h10m-10 4h6', audio:'M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3Zm-6 8a6 6 0 0 0 12 0m-6 6v4m-4 0h8', announcements:'M4 9h3l10-5v14L7 13H4V9Zm3 4 2 7h3l-2-6', settings:'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8Zm0-6v3m0 14v3M2 12h3m14 0h3M5 5l2 2m10 10 2 2m2-14-2 2M7 17l-2 2', appearance:'M12 2a10 10 0 0 0 0 20 10 10 0 0 0 0-20Zm0 0v20', logout:'M9 5H4v14h5m6-12 5 5-5 5m5-5H9', trophy: 'M8 3h8v7a4 4 0 0 1-8 0V3ZM8 5H4v3a4 4 0 0 0 4 4m8-7h4v3a4 4 0 0 1-4 4m-4 2v6m-4 2h8', day: 'M8 2v4m8-4v4M3 10h18M4 4h16v17H4ZM8 14h2m4 0h2m-8 3h2', meals: 'M5 3v7m3-7v7m-6-7v7h6m-3 0v11M19 3c-4 2-4 9 0 9V3Zm0 9v9', id: 'M3 5h18v14H3ZM7 9a2 2 0 1 0 4 0 2 2 0 1 0-4 0Zm-1 7c0-4 6-4 6 0m3-7h3m-3 4h3', feedback: 'M4 3h16v13H9l-5 5V3Zm4 5h8m-8 4h5', explore: 'M12 2a10 10 0 1 0 0 20 10 10 0 1 0 0-20Zm4 6-3 5-5 3 3-5Z' }
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" strokeLinecap="round" aria-hidden="true"><path d={extras[name] || paths[({ arena: 'houses', me: 'profile' })[name] || name] || paths.points} /></svg>
}

export function ContributionList({ rows = [] }) {
  return rows.length ? <ul className="cp-contributions">{rows.map(row => <li key={row.id}><span className="cp-activity-icon"><PortalIcon name="points" /></span><div><strong>{row.activity}</strong><small>{campDate(row.date)}{row.slot && ` · ${row.slot.replaceAll('_', ' ')}`}<br />{row.house}</small></div><b>{row.reversed ? <><s>+{row.points}</s><small>Reversed · 0</small></> : `+${row.points}`}</b></li>)}</ul> : <div className="cp-empty"><PortalIcon name="points" /><strong>Your contributions start here</strong><p>Verified achievements will appear after an authorised officer records them.</p></div>
}

export function HouseArena({ data, house, compact = false }) {
  if (!data?.standings_ready) return <div className="cp-empty"><strong>Standings are being prepared</strong><p>House totals will appear when scoring storage is available.</p></div>
  const rows = compact ? data.standings.slice(0, 3) : data.standings
  return rows.length ? <ol className={`cp-arena cw-leaderboard ${compact ? 'cw-leaderboard-compact' : ''}`} aria-label="Overall house standings">{rows.map((row, index) => <li key={row.house_id} className={`cw-place-${row.rank <= 3 ? row.rank : 'other'} ${row.name === house ? 'cp-own-house' : ''}`}><span className="cw-medal" aria-label={`Position ${row.rank}`}><span className="cp-rank">{row.rank}</span></span><span className={`cw-house-emblem cw-house-tone-${index % 4}`} aria-hidden="true"><PortalIcon name="arena" /></span><div><strong>{row.name}</strong><small>{row.name === house ? 'Your house · ' : ''}{row.gender || 'Participant house'}</small>{Number.isFinite(data.movement?.[row.house_id]) && data.movement[row.house_id] !== 0 && <small className="cw-rank-change" role="status">{data.movement[row.house_id] > 0 ? '↑ Up ' : '↓ Down '}{Math.abs(data.movement[row.house_id])} since last refresh</small>}</div><b>{row.net}<small>points</small></b></li>)}</ol> : <div className="cp-empty"><strong>The championship awaits</strong><p>No participant houses are configured for this edition yet.</p></div>
}

export function DigitalIDStatus({ participant, onOpenID, busy }) {
  const state = digitalIDState(participant)
  return <section className="cp-card cp-id-entry"><span className="cp-id-emblem"><PortalIcon name="id" /></span><span className="cp-kicker">YOUR CAMP IDENTITY</span><h2>{state.title}</h2><p>{state.available ? 'Your authorized camp ID and download formats.' : 'Your ID will appear here when it is ready.'}</p><p>ID: {participant.issue?.status || 'Not issued'}</p>{state.available ? <button className="button" disabled={busy} onClick={() => onOpenID(participant)}>Open my Digital ID</button> : <p className="cp-pending-label" role="status">Awaiting active ID</p>}</section>
}

export function ExperienceContent({ tab, participant: p, order, data, error, onNavigate, onPage, onRefresh, onOpenID, busy, camp, replyCount = 0, dayResource }) {
  const tutor = p.registration_basis === 'tutor'
  const resolvedView = portalView(tab)
  const view = tutor && resolvedView === 'arena' ? 'me' : resolvedView
  const scoreState = error ? <div className="participant-error" role="alert"><p>{error}</p><button className="cp-text-button" onClick={onRefresh}>Retry points</button></div> : !data ? <CamperPlaceholder label="Preparing camp points" rows={2}/> : !data.ready ? <p className="participant-notice" role="status">{data.message}</p> : null
  if (view === 'settings') return null
  if (view === 'gratitude' && !tutor) return <CamperGratitude key={p.registration_item_id} item={p.registration_item_id} />
  if (['learning','presentations','recordings'].includes(view)) return <CamperLearningResources key={p.registration_item_id} item={p.registration_item_id} view={view} onNavigate={onNavigate} Icon={PortalIcon} />
  if (view === 'tickets') return <CamperTickets key={p.registration_item_id} item={p.registration_item_id} />
  if (view === 'certificate') return <CamperResources key={p.registration_item_id} item={p.registration_item_id} certificateOnly />
  if (view === 'activities') return <CamperApprovedActivities onNavigate={onNavigate} />
  if (view === 'day') return <><div className="cp-section-heading cp-day-heading"><span className="cp-kicker">YOUR CAMP COMPANION</span><h1>My Day</h1><p>Your published programme and meals, in one place.</p></div>{!tutor&&<CamperQuran key={"q"+p.registration_item_id} participant={p} />}{!tutor&&<CamperKahoot key={"kahoot-"+p.registration_item_id} participant={p} />}<CamperDay key={p.registration_item_id} item={p.registration_item_id} resource={dayResource} /></>
  if (view === 'digital-id') return <><div className="cp-section-heading"><h1>My Digital ID</h1></div><DigitalIDStatus participant={p} onOpenID={onOpenID} busy={busy} /><button className="cp-text-button" onClick={() => onNavigate('me')}>Back to my profile</button></>
  if (view === 'me') return <><CamperProfile participant={p} order={order} ID={DigitalIDStatus} Icon={PortalIcon} onOpenID={onOpenID} busy={busy} /><CamperTickets key={'tickets-'+p.registration_item_id} item={p.registration_item_id} /><CamperResources key={p.registration_item_id} item={p.registration_item_id} certificateOnly /></>
  if (view === 'feedback') return <><div className="cp-section-heading"><span className="cp-kicker">WE ARE LISTENING</span><h1>Your voice matters</h1><p>Use your verified booking to share your experience.</p></div><div className="cp-explore-grid">{[['daily', 'Daily feedback', 'Reflect on your camp day.'], ['welfare', 'Submit a complaint', 'Raise a welfare concern securely.'], ['history', 'My complaints / complaint status', 'Follow updates on your existing concerns.'], ['final', 'Final camp evaluation', 'Help shape the next camp experience.']].map(([channel, title, text]) => <Link className="cp-card cp-link-card" key={channel} to={`/dic/participant?view=feedback&channel=${channel}`}><div><h2>{title}{channel === 'history' && replyCount > 0 && <span className="dic-unread-count">{replyCount}</span>}</h2><p>{text}</p></div><span aria-hidden="true">↗</span></Link>)}</div></>
  if (view === 'announcements') return <><div className="cp-section-heading"><span className="cp-kicker">IN THE KNOW</span><h1>Camp announcements</h1></div><CampUpdates key={p.registration_item_id} item={p.registration_item_id} /></>
  if (view === 'explore') return <>{!tutor&&<button className="cp-card cp-link-card" onClick={()=>onNavigate('gratitude')}><strong>Night of Gratitude</strong><span>Every blessing has a story.</span></button>}<CamperExplore participant={p} camp={camp} replyCount={replyCount} onNavigate={onNavigate} Icon={PortalIcon} /><CamperInstall /></>
  if (view === 'arena') return <CamperArena participant={p} data={data} scoreState={scoreState} onRefresh={onRefresh} onPage={onPage} Arena={HouseArena} Contributions={ContributionList} Icon={PortalIcon} />
  return <CamperHome camp={camp} key={p.registration_item_id} participant={p} data={data} scoreState={!tutor && scoreState} onNavigate={onNavigate} Icon={PortalIcon} Arena={HouseArena} />
}

export default function CamperExperience({ orders, selection, onSelect, busy, onOpenID, onLogout, onRefreshBookings, loggingOut, expiresAt, accountSettings, replyCount = 0 }) {
  const [params, setParams] = useSearchParams()
  const selected = selectedCamper(orders, selection)
  const dayResource = useCamperDay(selected?.participant.registration_item_id)
  const requestedTab = portalView(params.get('view'))
  const tab = selected?.participant.registration_basis === 'tutor' && requestedTab === 'arena' ? 'me' : requestedTab
  useCamperPrefetch(['/feedback/options/',tab === 'feedback' && selected ? '/welfare/?item_id='+selected.participant.registration_item_id : null], Boolean(selected && ['explore','feedback'].includes(tab)))
  const timetableType = params.get('type') === 'food' ? 'food' : 'activities'
  const [camp, setCamp] = useState(null)
  const contentRef = useRef(null)
  const utilityMenuRef = useRef(null)
  const [utilityOpen, setUtilityOpen] = useState(false)
  const [theme, setTheme] = useState(() => { try { return window.localStorage.getItem('dic-camper-appearance') === 'dark' ? 'dark' : 'light' } catch { return 'light' } })
  const previousView = useRef(null)
  useEffect(() => { try { window.localStorage.setItem('dic-camper-appearance', theme) } catch { /* Storage can be unavailable in private mode. */ } }, [theme])
  useEffect(() => {
    if (!utilityOpen) return undefined
    const escape = event => { if (event.key === 'Escape') { event.preventDefault(); setUtilityOpen(false); utilityMenuRef.current?.querySelector('.cp-hamburger')?.focus({ preventScroll: true }) } }
    document.addEventListener('keydown', escape)
    return () => document.removeEventListener('keydown', escape)
  }, [utilityOpen])
  useEffect(() => {
    const controller = new AbortController()
    getRegistrationOptions({ signal: controller.signal }).then(data => { if (!controller.signal.aborted) setCamp(data) }).catch(() => {})
    return () => controller.abort()
  }, [])
  useEffect(() => {
    window.scrollTo({ top: 0, behavior: 'instant' })
    if (previousView.current !== null) contentRef.current?.focus({ preventScroll: true })
    previousView.current = tab
  }, [tab])
  const navigate = (view, type) => { setUtilityOpen(false); setParams(view === 'home' ? {} : { view, ...(type === 'food' ? { type } : {}) }) }
  const navigateUtility = view => navigate(view)
  if (!selected) return <div className="cp-experience cp-empty-state" data-theme={theme}><CamperBrand /><section className="cp-card"><h1>No campers linked yet</h1><p>Recover your booking to check access, or contact DIC support if your registration needs review.</p><div className="portal-id-actions"><Link className="button" to="/dic/register/recover">Recover booking</Link><button className="button" disabled={loggingOut} onClick={onLogout}>Sign out</button></div></section></div>
  const { participant, order } = selected
  const tutor = participant.registration_basis === 'tutor'
  const navigation = destinations.filter(([key]) => !tutor || key !== 'arena')
  const colour = participant.house_assignment?.colour
  const content = state => <div className="cp-page" key={tab}><ExperienceContent {...state} dayResource={dayResource} tab={tab} replyCount={replyCount} participant={participant} order={order} onNavigate={(view, type) => { state.onPage?.(1); navigate(view, type) }} onOpenID={onOpenID} busy={busy} camp={camp?.name === order.edition ? camp : null} timetableType={timetableType} /></div>
  return <div className="cp-experience" data-theme={theme} data-menu-open={utilityOpen ? "true" : undefined} style={/^#[0-9a-f]{6}$/i.test(colour || '') ? { '--cp-house': colour } : undefined}>
    <a className="cp-skip-link" href="#cp-view">Skip to camper content</a>{utilityOpen && <button className="cp-menu-backdrop" type="button" aria-label="Close camper menu" tabIndex={-1} onClick={() => setUtilityOpen(false)} /> }<header className="cp-header"><div className="cp-brand" aria-label="DIC 2026 Camper Portal"><CamperBrand /></div><div className="cw-header-switch" data-multiple={orders.reduce((count,booking)=>count+booking.participants.length,0)>1 ? "true" : undefined} inert={utilityOpen}>{orders.reduce((count,booking)=>count+booking.participants.length,0)===1?<span className="cp-single-camper">{participant.name}</span>:<CamperSelect theme={theme} label="My camper" value={selected.key} disabled={busy} onChange={onSelect} options={orders.flatMap(booking => booking.participants.map(person => ({ value: camperKey(booking, person), label: person.name })))} />}</div><div ref={utilityMenuRef} className="cp-utility-menu"><button type="button" className="cp-hamburger" aria-label="Open camper menu" aria-haspopup="true" aria-expanded={utilityOpen} aria-controls="cp-utility-options" onClick={() => setUtilityOpen(open => !open)}><svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><path d="M4 7h16M4 12h16M4 17h16" /></svg><span className="cp-menu-label">Menu</span></button>{utilityOpen && <div id="cp-utility-options" className="cp-utility-options" aria-label="Camper tools"><button type="button" onClick={() => navigateUtility('learning')}><span aria-hidden="true"><PortalIcon name="learning" /></span>Learning Resources</button><button type="button" onClick={() => navigateUtility('announcements')}><span aria-hidden="true"><PortalIcon name="announcements" /></span>Announcements</button><div className="cp-utility-settings-row"><button type="button" onClick={() => navigateUtility('settings')}><span aria-hidden="true"><PortalIcon name="settings" /></span>Account settings</button><button type="button" className="cp-theme-icon-button" aria-label={theme === 'dark' ? 'Switch Camper Portal to light appearance' : 'Switch Camper Portal to dark appearance'} title={theme === 'dark' ? 'Light appearance' : 'Dark appearance'} aria-pressed={theme === 'dark'} onClick={() => setTheme(current => current === 'dark' ? 'light' : 'dark')}><PortalIcon name="appearance" /></button></div><button type="button" onClick={() => navigateUtility('me')}><span aria-hidden="true"><PortalIcon name="profile" /></span>My profile</button><div className="cp-utility-divider" role="separator" /><button type="button" disabled={loggingOut} onClick={() => { setUtilityOpen(false); onLogout() }}><span aria-hidden="true"><PortalIcon name="logout" /></span>{loggingOut ? 'Signing out…' : 'Sign out'}</button></div>}</div></header>
    <nav className="cp-navigation" inert={utilityOpen} aria-label="Camper navigation" style={{ gridTemplateColumns: `repeat(${navigation.length}, minmax(0, 1fr))` }}>{navigation.map(([key, label]) => <button key={key} aria-current={activeDestination(tab) === key ? 'page' : undefined} onClick={() => navigate(key)}><PortalIcon name={key} /><span>{label}</span>{key === 'explore' && replyCount > 0 && <span className="dic-unread-count" aria-label={`${replyCount} unread responses`}>{replyCount > 99 ? '99+' : replyCount}</span>}</button>)}</nav>
    <div className="cp-main" inert={utilityOpen}>
      <div id="cp-view" ref={contentRef} tabIndex={-1} className="cp-view" aria-label={tab === 'settings' ? 'Account settings' : `${activeDestination(tab)} content`}>
      {tab === 'settings' ? <section className="cp-settings-view" aria-label="Account settings"><div className="cp-section-heading"><span className="cp-kicker">YOUR ACCOUNT</span><h1>Account settings</h1><p>Manage verified booking access and your current session.</p></div><CamperInstall /><div className="cp-security-settings">{accountSettings}</div><section className="cp-card cp-session-controls"><h2>Your session</h2><p>Session expires {new Date(expiresAt).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}. This session covers your verified booking.</p><div className="cp-session-actions"><button disabled={busy} onClick={onRefreshBookings}>Refresh registrations</button><button disabled={loggingOut} onClick={onLogout}>Sign out</button></div></section></section> : tutor ? content({}) : <CamperScores key={selected.key} item={participant.registration_item_id} destination={tab}>{content}</CamperScores>}
      </div>

      <footer className="cp-footer">A journey of faith, friendship & meaningful contribution.<br /><Link to="/dic">Back to DIC</Link></footer>
    </div>
  </div>
}
