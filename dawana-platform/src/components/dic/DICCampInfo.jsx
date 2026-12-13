import { Link } from 'react-router-dom'
import { campVenue } from '../../services/campVenue'
import { campDate } from '../../services/dicPresentation'
import './DICLandingRefinements.css'

function feeLabel(value) {
  if (value === null || value === undefined || String(value).trim() === '') return 'Awaiting confirmation'
  const fee = Number(value)
  return Number.isFinite(fee) && fee >= 0 ? new Intl.NumberFormat('en-NG', { style: 'currency', currency: 'NGN', minimumFractionDigits: 0, maximumFractionDigits: 2 }).format(fee) : 'Awaiting confirmation'
}

export default function DICCampInfo({ options, optionsState, onRegister, onRetry }) {
  const canRegister = optionsState === 'ready' && options?.registration_is_open && !!options.categories?.length
  const cutoff = Date.parse(options?.early_bird_cutoff_at || options?.early_bird_cutoff_at_lagos || '')
  const earlyOpen = options?.categories?.some(category => category.current_price_type === 'early_bird') && (!Number.isFinite(cutoff) || Date.now() < cutoff)
  const earlyClosed = Number.isFinite(cutoff) && Date.now() >= cutoff
  const status = optionsState === 'loading' ? 'Loading camp details…' : optionsState === 'error' ? 'Camp details are temporarily unavailable.' : canRegister ? 'Registration is open' : 'Registration is not currently open'
  const venue = campVenue(options)
  const dates = options?.camp_start_date && options?.camp_end_date ? `${campDate(options.camp_start_date)} – ${campDate(options.camp_end_date)}` : 'To be announced'
  return <aside className="dic-camp-brief" aria-label="Camp and registration details">
    <div className="dic-brief-heading"><span className="eyebrow">CAMP DETAILS</span><span className={`dic-brief-status${canRegister ? ' is-open' : ''}`}>{canRegister ? 'Registration open' : 'Stay informed'}</span></div>
    <h2>Plan your camp</h2>
    <dl className="dic-brief-facts">
      <div><dt>Camp dates</dt><dd>{dates}</dd></div>
      
      <div><dt>Registration deadline</dt><dd>{campDate(options?.registration_close_date)}</dd></div>
      <div><dt>Fees</dt><dd>By category</dd></div>
    </dl>
    <section className="dic-venue-feature" aria-label="Camp venue"><div className="dic-venue-heading"><div className="dic-venue-icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><path d="M20 10c0 6-8 12-8 12S4 16 4 10a8 8 0 1 1 16 0Z"/><circle cx="12" cy="10" r="3"/></svg></div><div><span>Camp venue</span><h3>{venue.label || 'To be announced'}</h3></div></div>{venue.directions&&<a href={venue.directions} target="_blank" rel="noopener noreferrer">Get directions <span aria-hidden="true">↗</span></a>}</section>
    {optionsState === 'ready' && options?.categories?.length > 0 && <section className="dic-public-fees" aria-label="Registration fees"><h3>Registration fees</h3>{earlyClosed && <p className="dic-brief-note">Early Bird registration has ended.{canRegister ? ' Regular registration is ongoing.' : ''}</p>}<div className="dic-fees-scroll"><table><thead><tr><th scope="col">Category</th>{earlyOpen && <th scope="col">Early Bird</th>}<th scope="col">Regular fee</th></tr></thead><tbody>{options.categories.map(category => <tr key={category.id}><th scope="row">{category.name}</th>{earlyOpen && <td>{category.current_price_type === 'early_bird' ? feeLabel(category.early_bird_fee_ngn) : '—'}</td>}<td>{feeLabel(category.regular_fee_ngn)}</td></tr>)}</tbody></table></div></section>}
    <div className="dic-brief-actions">{optionsState === 'error' ? <button className="button" onClick={onRetry} type="button">Reload camp details</button> : <button className="button dic-brief-register" onClick={onRegister} disabled={!canRegister} type="button">Register for DIC <span aria-hidden="true">↗</span></button>}
      
    </div>
    {!canRegister&&<p className="dic-brief-note" role="status">{status}</p>}
    <div className="dic-brief-links"><Link className="dic-recovery-link" to="/dic/register/payment-return">Check an existing payment</Link>
    <Link className="dic-recovery-link" to="/dic/participant">Participant / guardian sign in</Link></div>
  </aside>
}
