import { Link } from 'react-router-dom'
import { campVenue } from '../../services/campVenue'
import { campDate } from '../../services/dicPresentation'
import { ClassAssignmentCard } from './PortalPhase3'
import EarnPoints from './EarnPoints'
import { digitalIDState } from '../../services/premiumPortal'

export function CamperProfile({ participant: p, order, ID, Icon, onOpenID, busy }) {
  const tutor = p.registration_basis === 'tutor'
  return <>
    <section className="cw-profile-pass"><div className="cw-pass-top"><span className="cp-kicker">MY CAMPER WORLD</span><Icon name="id" /></div><div className="cw-profile-person"><span className="cp-avatar" aria-hidden="true">{p.name?.slice(0, 1)}</span><div><h1>{p.name}</h1><p>{p.category}</p></div></div><div className="cw-pass-bottom"><span>{p.participant_number || 'Participant number pending'}</span><span>DIC 2026</span></div></section>
    <div className="cw-profile-grid"><section className="cw-info-card cp-tone-mint"><Icon name="arena" /><span className="cp-kicker">{tutor ? 'Your role' : 'Your community'}</span><h2>{tutor ? 'Camp tutor' : p.house_assignment?.name || 'Awaiting house allocation'}</h2>{tutor && <p>Complimentary DIC tutor: no payment required</p>}</section><ClassAssignmentCard participant={p} /></div>
    <section className="cw-booking-summary"><div className="cp-card-title"><h2>Ready for camp</h2><Icon name="day" /></div><dl className="cw-status-chips"><div><dt>Registration</dt><dd>{order.status}</dd></div><div><dt>Payment</dt><dd>{order.payment_status}</dd></div><div><dt>Eligibility</dt><dd>{p.eligibility?.eligible === true ? 'Verified' : p.eligibility?.eligible === false ? 'Staff review required' : 'Status unavailable'}</dd></div>{!tutor && <div><dt>House</dt><dd>{p.house_assignment?.name || 'Awaiting house allocation'}</dd></div>}<div><dt>Digital ID</dt><dd>{digitalIDState(p).available ? 'Ready' : 'Awaiting active ID'}</dd></div><div><dt>Camp check-in</dt><dd>{p.checked_in === true ? 'Checked in' : p.checked_in === false ? 'Not checked in' : 'Status unavailable'}</dd></div></dl></section>
    <ID participant={p} onOpenID={onOpenID} busy={busy} />
  </>
}

export function CamperExplore({ participant, camp, onNavigate, Icon, replyCount = 0 }) {
  const venue = campVenue(camp)
  return <>
    <section className="cw-explore-banner"><div><span className="cp-kicker">EXPLORE · DIC 2026</span><h1>Your camp,<br />your discoveries.</h1><p>Find activities, important updates and support in one place.</p></div><Icon name="explore" /></section>
    <div className="cw-explore-section-title"><h2>Discover and connect</h2><p>Officially released activities and your day-to-day essentials.</p></div><div className="cw-discover-grid">
      <button type="button" className="cw-discover-card cp-tone-coral is-featured" onClick={() => onNavigate('activities')}><Icon name="explore" /><span className="cp-kicker">Discover</span><h2>Camp activities</h2><p>Discover officially approved camp experiences.</p></button>
      <button className="cw-discover-card cp-tone-yellow" onClick={() => onNavigate('announcements')}><Icon name="feedback" /><span className="cp-kicker">Stay connected</span><h2>Camp announcements</h2><p>The latest from your camp.</p></button>
      <button className="cw-discover-card cp-tone-sky" onClick={() => onNavigate('learning')}><Icon name="learning" /><h2>Learning Resources</h2><p>Slides & lecture recordings</p></button>
      <button className="cw-discover-card cp-tone-mint" onClick={() => onNavigate('day')}><Icon name="day" /><span className="cp-kicker">Make the most of it</span><h2>My programme</h2><p>Activities and shared meals.</p></button>
    </div>
    <section className="cw-care-links"><div className="cp-card-title"><h2>Feedback & care</h2><Icon name="feedback" /></div><div>{[['daily','Daily feedback'],['welfare','Submit a complaint'],['history','Complaint status'],['final','Final camp evaluation']].map(([channel,label]) => <Link key={channel} to={`/dic/participant?view=feedback&channel=${channel}`}>{label}{channel === 'history' && replyCount > 0 && <span className="dic-unread-count" aria-label={`${replyCount} unread responses`}>{replyCount > 99 ? '99+' : replyCount}</span>}</Link>)}</div></section>
    <section className="cw-camp-note"><Icon name="camp" /><div><h2>Good to know</h2>{camp ? <><p>{campDate(camp.camp_start_date)} – {campDate(camp.camp_end_date)}</p><p>{venue.label || 'Venue to be announced'}</p>{venue.directions && <p><a href={venue.directions} target="_blank" rel="noopener noreferrer">Get directions on Google Maps ↗</a></p>}</> : <p>Edition dates and venue are available on the official camp page when configured.</p>}</div></section>
  </>
}

export function CamperArena({ participant: p, data, scoreState, onRefresh, onPage, Arena, Contributions, Icon }) {
  const house = p.house_assignment?.name
  return <>
    <section className="cw-arena-banner"><div><span className="cp-kicker">THE HOUSE CHAMPIONSHIP</span><h1>One camp.<br />A shared spirit.</h1><p>Every verified contribution counts.</p></div><span className="cw-trophy" aria-hidden="true"><Icon name="trophy" /></span></section>
    {scoreState}
    <section className="cw-championship"><div className="cp-card-title"><div><span className="cp-kicker">TOGETHER, WE RISE</span><h2>House championship</h2><p className="cp-section-note">Standings refresh automatically every 30 seconds.</p></div><button className="cp-text-button" onClick={onRefresh}>Refresh standings</button></div><Arena data={data} house={house} /></section>
    <div className="cw-arena-personal"><section className="cw-info-card cp-tone-lavender"><Icon name="arena" /><span className="cp-kicker">Your house</span><h2>{house || 'Awaiting assignment'}</h2></section><section className="cw-info-card cp-tone-mint"><Icon name="points" /><span className="cp-kicker">Verified individual points</span><strong className="cw-own-points">{data?.ready ? data.total : '—'}</strong><button className="cp-text-button" onClick={onRefresh}>Refresh points</button></section></div>
    <EarnPoints catalogue={data?.earn_points} />
    <section className="cw-contribution-section"><div className="cp-card-title"><h2>Contribution history</h2><Icon name="points" /></div>{data?.ready && <Contributions rows={data.history} />}{data?.count > data?.page_size && <div className="cp-pagination"><button disabled={data.page <= 1} onClick={() => onPage(data.page - 1)}>Previous awards</button><span>{data.page} / {Math.ceil(data.count / data.page_size)}</span><button disabled={data.page * data.page_size >= data.count} onClick={() => onPage(data.page + 1)}>Next awards</button></div>}</section>
    <details className="cw-quiet-details"><summary>Our house, our contributions</summary>{data?.ready && data.house ? <ol className="cp-arena" aria-label="My house individual leaderboard">{data.house_leaderboard.map((row, index) => <li key={index} className={row.own ? 'cp-own-house' : ''}><span className="cp-rank">{row.rank}</span><strong>{row.name}{row.own && ' · You'}</strong><b>{row.points}</b></li>)}</ol> : <p>Individual rankings are available only within your assigned house.</p>}<p className="cp-section-note">Current members’ contributions credited to this house. Earlier contributions stay with the original house.</p></details>
  </>
}
