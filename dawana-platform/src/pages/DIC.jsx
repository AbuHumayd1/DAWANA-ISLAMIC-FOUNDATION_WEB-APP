import CampCountdown from '../components/dic/CampCountdown'
import './DICMobileRefinement.css'
import './DICCampaign.css'
import { clearRegistrationDraft, paymentProtectionRequired, retainedRegistrationDraft } from '../services/registrationDraft'
import { privateDraft, registrationSubmission, backendUrl } from '../services/productionContract'
import { PortalContinuation } from '../components/dic/PortalPhase3'
import { registrationExpired } from '../services/orderLifecycle'
import PrimaryRegistrantFields from '../components/dic/PrimaryRegistrantFields'
import AccountCheckoutRecovery from '../components/dic/AccountCheckoutRecovery'
import { registrationCredentialErrorSummary, registrationFieldErrors, registrationSaveError } from '../services/participantCredentials'
import { primaryRegistrantPayload, registrationCredentialsPayload } from '../services/bookingContact'
import TutorRegistration from '../components/dic/TutorRegistration'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom'
import { Container } from '../components/layout/SiteChrome'
import CategorySelection from '../components/dic/CategorySelection'
import { categoryFee, estimateRegistrationTotal } from '../services/registrationPricing'
import PublishedCarousels from '../components/media/PublishedCarousels'
import PhotoMosaic from '../components/media/PhotoMosaic'
import DICEditorial from '../components/dic/DICEditorial'
import DICInfoPanel from '../components/dic/DICCampInfo'
import CampShowcase from '../components/dic/CampShowcase'
import PublishedStudioArchive from '../components/media/PublishedStudioArchive'
import CamperBrand from '../components/dic/CamperBrand'
import { preparePaymentReturn, paystackCheckoutUrl, paymentReturnSetupMessage } from '../services/paymentReturnApi'
import { occupations, maritalOptions, participantBackground } from '../components/dic/participantOptions'
import Field from '../components/dic/RegistrationField'
import { AgeDisclosureFields, OptionalMeasurements } from '../components/dic/RegistrationPrivacyFields'
import { ageOnDate, privacyPayload, privacySummary } from '../services/registrationPrivacy'
import {
  createRegistrationOrder,
  acceptOrderPricing,
  getRegistrationOptions,
  getRegistrationOrder,
  initializePayment,
  verifyPayment,
} from '../services/dicApi'

const SESSION_KEY = 'dawana.dic.registration.v1'
const DRAFT_LIFETIME_MS = 30 * 60 * 1000

const emptyParticipant = {
  fullName: '',
  address: '',
  phone: '',
  email: '',
  dob: '',
  ageChoice: '',
  sex: '',
  height: '',
  weight: '',
  academicStatus: '',
  occupation: '',
  maritalStatus: '',
  categoryId: '',
}
const academicOptions = ['Primary Student', 'Secondary Student', 'Tertiary Student', 'Graduate / Completed Tertiary Education', 'Not Currently in School']
const routeFor = { landing: '/dic', form: '/dic/register', summary: '/dic/register/summary', checkout: '/dic/register/checkout', confirmation: '/dic/register/confirmation' }

function newUuidV4() {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

function emptyFlow() {
  return {
    draftVersion: 2, paymentRequested: false,
    primaryRegistrant: { fullName: '', email: '', phone: '' },
    participants: [],
    idempotencyKey: newUuidV4(),
    orderId: null,
    orderSummary: null,
    paymentReference: null,
    paymentStatus: 'pending',
    submissionUncertain: false,
    expiresAt: Date.now() + DRAFT_LIFETIME_MS,
  }
}

function loadFlow() {
  try {
    const saved = sessionStorage.getItem(SESSION_KEY)
    if (!saved) return { flow: emptyFlow(), storageAvailable: true, expired: false }
    const parsed = JSON.parse(saved)
    if (!retainedRegistrationDraft(parsed)) {
      sessionStorage.removeItem(SESSION_KEY)
      return { flow: emptyFlow(), storageAvailable: true, expired: false }
    }
    const valid = parsed
      && Array.isArray(parsed.participants)
      && typeof parsed.idempotencyKey === 'string'
      && typeof parsed.expiresAt === 'number'
      && parsed.expiresAt > Date.now()
    if (!valid) {
      // Retain non-identifying order/uncertainty hints beyond draft expiry.
      // A local timeout must never erase evidence of a potentially active payment.
      if (parsed && (parsed.orderId || parsed.submissionUncertain)) {
        return { flow: { ...emptyFlow(), ...privateDraft(parsed) }, storageAvailable: true, expired: true }
      }
      sessionStorage.removeItem(SESSION_KEY)
      return { flow: emptyFlow(), storageAvailable: true, expired: true }
    }
    // Scrub any legacy PII-bearing draft on the first subsequent load.
    sessionStorage.setItem(SESSION_KEY, JSON.stringify(privateDraft(parsed)))
    return {
      flow: { ...emptyFlow(), ...privateDraft(parsed) },
      storageAvailable: true,
      expired: false,
    }
  } catch {
    return { flow: emptyFlow(), storageAvailable: false, expired: false }
  }
}

function saveFlow(flow) {
  try {
    sessionStorage.setItem(SESSION_KEY, JSON.stringify(privateDraft(flow)))
    return true
  } catch {
    return false
  }
}

function clearSavedFlow() {
  return clearRegistrationDraft()
}

function participantPayload(participant) {
  return {
    category_id: Number(participant.categoryId),
    full_name: participant.fullName,
    address: participant.address,
    phone: participant.phone,
    ...privacyPayload(participant, localDateInputValue()),
    sex: participant.sex,
    academic_status: participant.academicStatus,
    occupation: participant.occupation,
    marital_status: participant.maritalStatus,
  }
}

function formatNgn(amount) {
  const value = Number(amount)
  if (!Number.isFinite(value)) return '—'
  return new Intl.NumberFormat('en-NG', {
    style: 'currency',
    currency: 'NGN',
    minimumFractionDigits: 2,
  }).format(value)
}

function formatDate(value) {
  if (!value) return 'To be announced'
  const date = new Date(`${value}T00:00:00`)
  return Number.isNaN(date.getTime())
    ? 'To be announced'
    : new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }).format(date)
}

function formatLagosDateTime(value) {
  if (!value) return 'To be announced'
  const date = new Date(value)
  return Number.isNaN(date.getTime())
    ? 'To be announced'
    : new Intl.DateTimeFormat('en-GB', {
      dateStyle: 'long',
      timeStyle: 'short',
      timeZone: 'Africa/Lagos',
    }).format(date)
}

function localDateInputValue() {
  const now = new Date()
  const month = String(now.getMonth() + 1).padStart(2, '0')
  const day = String(now.getDate()).padStart(2, '0')
  return `${now.getFullYear()}-${month}-${day}`
}

function getErrorMessage(error, fallback) {
  if (error?.message) return error.message
  return fallback
}

function paymentReferenceFromError(error) {
  return error?.body?.payment_reference
    || error?.body?.detail?.payment_reference
    || null
}

function FlowMessage({ children, kind = 'info' }) {
  if (!children) return null
  return <p className={`dic-flow-message is-${kind}`} role={kind === 'error' ? 'alert' : 'status'}>{children}</p>
}

function RegistrationProgress({ current }) {
  const steps = [['Registration', 'form'], ['Review', 'summary'], ['Checkout', 'checkout'], ['Confirmation', 'confirmation']]
  return <nav className="dic-steps" aria-label="Registration progress">{steps.map(([label, step], index) => <div className={step === current ? 'is-current' : index < steps.findIndex(([, value]) => value === current) ? 'is-complete' : ''} aria-current={step === current ? 'step' : undefined} key={step}><b>0{index + 1}</b><span>{label}</span></div>)}</nav>
}

function DICLanding({ options, optionsState, onRegister, onRetry }) {
  const [promoUrls,setPromoUrls]=useState([])
  const [themeArtwork,setThemeArtwork]=useState(null)
  const canRegister = optionsState === 'ready' && options?.registration_is_open && !!options.categories?.length
  const theme = options?.general_information?.theme || 'The Outliers'
  return <div className="dic-page dic-campaign"><section className="dic-hero"><Container><div className="dic-hero-grid"><div className="dic-hero-copy">
      <span className="eyebrow">30TH EDITION · 2026</span>
      <h1 className="dic-event-title">{options?.name || 'Darul Islam Camp 2026'}</h1>
      <p className="dic-hero-lead">Islamic learning. Reflection. Community.</p>
      <div className="dic-quick-links" aria-label="Camp activities"><Link className="button dic-join-kahoot" to="/dic/competition/join">Join Kahoot <span aria-hidden="true">↗</span></Link><Link className="button dic-camp-presentations" to="/dic/presentations">Camp Presentations</Link></div>
      <div className="dic-theme-panel">
        <span className="dic-theme-orbit" aria-hidden="true"/>
        <span className="eyebrow">THIS YEAR’S THEME</span>
        <h2 className="dic-theme">{theme}</h2>
        {theme.trim().toLowerCase() === 'the outliers' && <p>Thriving in the Drift,<br/>Leading as the Best Nation.</p>}
        {themeArtwork&&<a className="dic-theme-artwork-link" href={backendUrl(themeArtwork.url)} target="_blank" rel="noopener noreferrer">View official theme artwork <span aria-hidden="true">↗</span></a>}
      </div>
      <div className="dic-hero-actions">
        <button className="button dic-campaign-register" type="button" onClick={onRegister} disabled={!canRegister}>Register for DIC <span aria-hidden="true">↗</span></button>
        <a className="dic-campaign-details-link" href="#dic-camp-details">Explore camp details <span aria-hidden="true">↓</span></a>
      </div>
    </div><div id="dic-camp-details" className="dic-campaign-details"><DICInfoPanel options={options} optionsState={optionsState} onRegister={onRegister} onRetry={onRetry} /></div>
      {optionsState === 'ready' && <CampCountdown edition={options} compact showDates={false} />}
    </div></Container></section><section className="dic-campaign-about"><Container><div className="dic-campaign-about-layout"><div><span className="eyebrow">ABOUT THE CAMP</span><h2>More than a camp.</h2></div><p>Darul Islam Camp is an annual Islamic educational and spiritual development programme organised by Da&apos;wãnã Islamic Foundation. Through learning, reflection, practical activities and meaningful interactions, participants strengthen their faith, develop their character and build lasting connections.</p></div></Container></section><DICEditorial onEditorialReady={setPromoUrls} onRegister={onRegister} canRegister={optionsState === 'ready' && options?.registration_is_open && !!options.categories?.length} /><section className="dic-areas"><Container><span className="eyebrow">Camp focus</span><h2>Learn. Reflect. Connect.</h2><div className="dic-area-grid">{[['01', 'Islamic learning', 'Deepen your understanding of Islamic knowledge.'], ['02', 'Spiritual development', 'Reflect, renew and grow in faith.'], ['03', 'Youth engagement', 'Learn, lead and participate with purpose.'], ['04', 'Community connection', 'Build meaningful bonds through shared experiences.']].map(([number, title, copy]) => <article key={number}><span className="dic-focus-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">{number==='01'?<path d="M12 6c-3-2-6-2-9-1v14c3-1 6-1 9 1 3-2 6-2 9-1V5c-3-1-6-1-9 1v14"/>:number==='02'?<path d="M12 3v4m0 10v4M3 12h4m10 0h4M6 6l3 3m6 6 3 3M6 18l3-3m6-6 3-3"/>:number==='03'?<path d="m3 17 6-6 4 4 8-9m-6 0h6v6"/>:<><circle cx="9" cy="8" r="3"/><circle cx="17" cy="9" r="2.5"/><path d="M3 20v-2a6 6 0 0 1 12 0v2m2-7a5 5 0 0 1 4 5v2"/></>}</svg></span><h3>{title}</h3><p>{copy}</p></article>)}</div></Container></section><CampShowcase /><PublishedCarousels destination="dic_landing" /><PublishedStudioArchive destination="dic_landing" excludeUrls={themeArtwork?[...promoUrls,themeArtwork.url]:promoUrls} onThemeArtwork={setThemeArtwork} /><PublishedStudioArchive destination="dic_resources" /><PublishedCarousels destination="dic_memories" /><PhotoMosaic destination="dic_memories" /><section className="dic-process"><Container><div className="dic-register-bar"><div><strong>Darul Islam Camp registration</strong><span>{options ? `${formatDate(options.camp_start_date)} – ${formatDate(options.camp_end_date)} · ${options.registration_is_open ? 'Registration open' : 'Registration closed'}` : 'Registration information is not currently available.'}</span></div><button className="button dic-campaign-register" type="button" onClick={onRegister} disabled={optionsState !== 'ready' || !options?.registration_is_open || !options.categories?.length}>Register for DIC <span aria-hidden="true">→</span></button></div>{optionsState === 'error' && <FlowMessage kind="error">Registration information could not be loaded. Please try again later.</FlowMessage>}{optionsState === 'ready' && (!options.registration_is_open || !options.categories.length) && <FlowMessage>{options.registration_is_open ? 'No registration categories are currently available.' : 'Registration is not currently open.'}</FlowMessage>}</Container></section></div>
}

export function ParticipantForm({ initial, categories, options, onBack, onSave, isEditing, tutor = false, bookingContact, onBookingContact }) {
  const [participant, setParticipant] = useState(() => ({ ...emptyParticipant, ...initial,
    ageChoice: initial?.ageChoice || (initial?.dob ? ageOnDate(initial.dob, localDateInputValue()) >= 18 ? 'adult_dob' : 'minor' : '') }))
  const [privacyError, setPrivacyError] = useState('')
  const update = (event) => {
    setPrivacyError('')
    setParticipant((current) => ({ ...current, [event.target.name]: event.target.value,
      ...(event.target.name === 'ageChoice' && event.target.value === 'adult_private' ? { dob: '' } : {}) }))
  }
  const submit = (event) => {
    event.preventDefault()
    try { privacyPayload(participant, localDateInputValue()); if (tutor && (participant.ageChoice === 'minor' || (participant.dob && ageOnDate(participant.dob, localDateInputValue()) < 18))) throw new Error('Tutors must be adults aged 18 or older.'); onSave(participant) }
    catch (error) { setPrivacyError(error.message) }
  }
  const today = localDateInputValue()
  return <section className="dic-flow"><Container><p className="dic-breadcrumb"><Link to="/">Home</Link> &nbsp;›&nbsp; <Link to="/dic">DIC</Link> &nbsp;›&nbsp; Registration</p><div className="dic-flow-hero"><div><span className="eyebrow">{options?.name || 'Darul Islam Camp 2026'}</span><h1>{isEditing ? 'Edit participant' : 'Participant registration'}</h1><p>{tutor ? 'One authorized tutor per invitation. No payment is required; accommodation is arranged offline by the committee.' : 'Add your booking contact and participant details.'}</p></div></div>{options?.early_bird_cutoff_at_lagos && <FlowMessage>Early-bird price applies only when payment is successfully completed before {formatLagosDateTime(options.early_bird_cutoff_at_lagos)} (Africa/Lagos).</FlowMessage>}{!tutor && <RegistrationProgress current="form" />}<form className="dic-form" onSubmit={submit}><FlowMessage kind="error">{privacyError}</FlowMessage>{!tutor && bookingContact && <PrimaryRegistrantFields contactOnly contact={bookingContact} onChange={onBookingContact} participants={[participant]} housingReference={options?.housing_age_reference_date} />}<h2>Participant information</h2><h3>Personal information</h3><div className="dic-form-grid"><Field label="Full Name" name="fullName" value={participant.fullName} onChange={update} wide placeholder="Enter full name" /><Field label="Address" name="address" value={participant.address} onChange={update} wide placeholder="Enter address" /><Field label="Phone" name="phone" value={participant.phone} onChange={update} type="tel" placeholder="Phone number" /><AgeDisclosureFields participant={participant} today={today} onChange={update} adultOnly={tutor} /><fieldset className="dic-field dic-radio-field"><legend>Sex <b>*</b></legend><div>{['Male', 'Female'].map((sex) => <label key={sex}><input type="radio" name="sex" value={sex} checked={participant.sex === sex} onChange={update} required />{sex}</label>)}</div></fieldset><OptionalMeasurements participant={participant} onChange={update} /><h3 className="dic-form-section-title">Background</h3><Field label="Academic Status" name="academicStatus" value={participant.academicStatus} onChange={update} options={academicOptions} /><Field label="Occupation" name="occupation" value={participant.occupation} onChange={update} options={occupations} /><Field label="Marital Status" name="maritalStatus" value={participant.maritalStatus} onChange={update} options={maritalOptions} />{!tutor && <CategorySelection categories={categories} value={participant.categoryId} onChange={update} earlyBirdCutoff={options?.early_bird_cutoff_at} />}</div><div className="dic-form-actions"><button className="text-link" type="button" onClick={onBack}>← Back</button><button className="button" type="submit">{tutor ? 'Complete complimentary registration' : isEditing ? 'Save changes' : 'Continue to summary'} <span aria-hidden="true">→</span></button></div></form></Container></section>
}

function ParticipantCard({ participant, index, category, fee, priceType, onEdit, onRemove, locked }) {
  return <article className="participant-card"><div className="participant-card-copy"><span className="participant-number">Participant {index + 1}</span><h3>{participant.fullName}</h3><span className="status-pill">{participant.academicStatus}</span><p>{participant.email} · {participant.phone}</p><p>{privacySummary(participant)}</p><p>Height: {participant.height ? `${participant.height} cm` : "Not supplied"} ? Weight: {participant.weight ? `${participant.weight} kg` : "Not supplied"}</p>{participantBackground(participant) && <p>{participantBackground(participant)}</p>}<p>Category: <strong>{category?.name || 'Unavailable category'}</strong></p><p>Registration fee: <strong>{fee === null ? 'Not available' : formatNgn(fee)}{priceType ? ` · ${priceType === 'early_bird' ? 'Early bird' : 'Regular'}` : ''}</strong></p></div>{!locked && <div className="participant-actions"><button type="button" onClick={onEdit}>Edit</button><button className="remove" type="button" onClick={onRemove}>Remove</button></div>}</article>
}

function RegistrationSummary({ flow, categories, onAdd, onEdit, onRemove, onCheckout, options, busy, error, registrationCredentials, onCredentials, credentialErrors, failedSaveAttempt }) {
  const feedback = useRef(null)
  const fieldMessages = registrationCredentialErrorSummary(credentialErrors)
  const saveMessages = fieldMessages.length ? fieldMessages : error ? [error] : []
  useEffect(() => {
    if (failedSaveAttempt) feedback.current?.focus()
  }, [failedSaveAttempt])
  const locked = Boolean(flow.orderId || busy || flow.submissionUncertain)
  const serverItems = flow.orderSummary?.items || []
  const total = flow.orderSummary
    ? flow.orderSummary.total_amount_ngn
    : estimateRegistrationTotal(flow.participants, categories)
  return <section className="dic-summary"><Container><div className="dic-flow-hero"><div><span className="eyebrow">DARUL ISLAM CAMP · DIC</span><h1>Registration summary</h1><p>Review each participant before continuing to checkout.</p></div></div>{options?.early_bird_cutoff_at_lagos && <FlowMessage>Early-bird price is secured only when payment completes before {formatLagosDateTime(options.early_bird_cutoff_at_lagos)} (Africa/Lagos).</FlowMessage>}<RegistrationProgress current="summary" /><FlowMessage kind={locked ? 'info' : 'error'}>{locked ? 'Booking details are locked while the order is being saved or recovered.' : null}</FlowMessage><div className="dic-add-note"><span>Registering together? Add another participant to this booking.</span>{!locked && <button className="button button-small" type="button" onClick={onAdd}>+ Add participant</button>}</div><div className="dic-summary-layout"><div><div className="dic-summary-heading"><h2>Registered participants</h2><span>{flow.participants.length} {flow.participants.length === 1 ? 'participant' : 'participants'}</span></div>{flow.participants.map((participant, index) => { const category = categories.find((item) => String(item.id) === String(participant.categoryId)); const item = serverItems[index]; const fee = item ? item.fee_ngn : categoryFee(category); return <ParticipantCard key={participant.id} participant={participant} index={index} category={item ? { name: item.category_name } : category} fee={fee} priceType={item?.price_type} locked={locked} onEdit={() => onEdit(index)} onRemove={() => onRemove(index)} /> })}</div><aside className="summary-box"><h2>Registration summary</h2><p>{options?.name || 'Darul Islam Camp'}</p><hr /><div className="dic-summary-line"><span>Participants</span><strong>{flow.participants.length}</strong></div><div className="dic-summary-line"><span>{flow.orderSummary ? 'Confirmed total' : 'Estimated total'}</span><strong>{total === null ? 'Pricing incomplete' : formatNgn(total)}</strong></div><small>{total === null ? 'Pricing is incomplete for one or more participants. Review the selected categories.' : flow.orderSummary ? 'This is the accepted total for your booking.' : 'Your final fee is confirmed when the order is created.'}</small>{flow.orderId ? <button className="button" type="button" onClick={onCheckout}>Continue to checkout →</button> : <form onSubmit={onCheckout}>
    <PrimaryRegistrantFields readOnly contact={flow.primaryRegistrant} credentials={registrationCredentials} onCredentials={onCredentials} credentialsLocked={busy} credentialErrors={credentialErrors} />
    {saveMessages.length > 0 && <div className="dic-registration-save-error" ref={feedback} role="alert" tabIndex={-1}>
      <strong>Registration needs attention</strong>
      {saveMessages.map((message, index) => <p key={index}>{message}</p>)}
    </div>}
    <button className="button" type="submit" disabled={busy || total === null}>{busy ? 'Saving registration…' : 'Save registration and continue'}</button>
    </form>}{!locked && <button className="button button-outline" type="button" onClick={onAdd}>+ Add another participant</button>}</aside></div></Container></section>
}

function CheckoutSummary({ flow, categories, options }) {
  const items = flow.orderSummary?.items || []
  const total = flow.orderSummary ? flow.orderSummary.total_amount_ngn : estimateRegistrationTotal(flow.participants, categories)
  const participants = flow.participants.length ? flow.participants : items.map(item => ({
    id: item.participant_id, fullName: item.participant_snapshot?.full_name,
  }))
  return <div className="checkout-summary"><h2>Registration summary</h2><p>{options?.name || 'Darul Islam Camp'} · {formatDate(options?.camp_start_date)} – {formatDate(options?.camp_end_date)} · {options?.venue || 'Venue to be announced'}</p>{participants.map((participant, index) => { const category = categories.find((item) => String(item.id) === String(participant.categoryId)); const item = items[index]; const fee = item?.fee_ngn ?? categoryFee(category); return <div className="checkout-row" key={participant.id}><span>{participant.fullName}<small>{participantBackground(participant)}</small><small>{item?.category_name || category?.name || 'Category unavailable'}{item?.price_type ? ` · ${item.price_type === 'early_bird' ? 'Early-bird price' : 'Regular price'}` : ''}</small></span><strong>{fee === undefined || fee === null ? 'Not available' : formatNgn(fee)}</strong></div>})}<div className="checkout-row checkout-total"><span>{flow.orderSummary ? 'Total' : 'Current estimated total'}</span><strong>{total === null ? 'Pricing incomplete' : formatNgn(total)}</strong></div>{total === null && <p role="status">Pricing is incomplete for one or more participants. Review the selected categories before submitting.</p>}{options?.early_bird_cutoff_at_lagos && <small>Early-bird fee is secured only by payment completed before {formatLagosDateTime(options.early_bird_cutoff_at_lagos)} (Africa/Lagos).</small>}</div>
}

function Checkout({ flow, categories, options, accessToken, busy, error, paymentNotice, repricingOffer, onAcceptRepricing, onBack, onInitialize, onRetryGrant, onVerify, onCheckoutClosed, onNewRegistration }) {
  const [expiryClock, setExpiryClock] = useState(() => Date.now())
  useEffect(() => { const timer = setInterval(() => setExpiryClock(Date.now()), 1000); return () => clearInterval(timer) }, [])
  const orderExpired = registrationExpired(flow.orderSummary?.lifecycle, expiryClock)
  const canVerify = Boolean(accessToken && flow.paymentReference)
  return <section className="dic-summary"><Container><div className="dic-flow-hero"><div><span className="eyebrow">DARUL ISLAM CAMP · REGISTRATION</span><h1>Checkout</h1><p>Review your grouped registration.</p></div></div><RegistrationProgress current="checkout" /><div className="checkout-box"><PrimaryRegistrantFields readOnly contact={flow.primaryRegistrant} /><CheckoutSummary flow={flow} categories={categories} options={options} /><FlowMessage kind="error">{error}</FlowMessage><FlowMessage kind={paymentNotice?.kind || 'info'}>{paymentNotice?.text}</FlowMessage>{repricingOffer && <div className="payment-placeholder" role="alert"><strong>Updated amount requires your approval</strong><p>Your early-bird quote expired before payment was completed. The registration and participant details are preserved. An earlier Paystack authorization may still be active; do not use its old checkout link. A payment will be accepted only if Paystack confirms its amount and completion time.</p>{repricingOffer.items.map((item, index) => <p key={`${item.category_name}-${index}`}>{item.category_name} — {item.price_type === 'early_bird' ? 'Early bird' : 'Regular'}: {formatNgn(item.fee_ngn)}</p>)}<p><strong>Revised total: {formatNgn(repricingOffer.total_amount_ngn)}</strong></p><button className="button" type="button" onClick={onAcceptRepricing} disabled={busy}>{busy ? 'Updating secure quote…' : 'Accept revised amount and continue'}</button></div>}{flow.orderId && accessToken && <div className="payment-placeholder"><strong>{flow.paymentStatus === 'paid' ? 'Payment verified' : 'Paystack checkout'}</strong><p>{flow.paymentStatus === 'paid' ? 'The registration service has confirmed this payment.' : 'Checkout opens in a separate tab so this page can securely verify your payment when you return. A redirect alone never confirms payment.'}</p>{flow.paymentReference && <span>Payment reference: {flow.paymentReference}</span>}{flow.authorizationUrl && flow.returnReady && !repricingOffer && !orderExpired && <><a className="button button-outline dic-checkout-link" href={flow.authorizationUrl} target="_blank" rel="noopener noreferrer">Open Paystack checkout in a new tab ↗</a><button className="text-link dic-checkout-closed" type="button" onClick={onCheckoutClosed}>I cancelled or closed checkout</button></>}</div>}<div className="dic-form-actions">{flow.participants.length > 0 && <button className="text-link" type="button" onClick={onBack} disabled={busy}>← Back to summary</button>}{flow.paymentStatus === 'paid' ? <button className="button" type="button" disabled>Payment confirmed</button> : orderExpired ? <><p role="status">This registration expired after 24 hours. Do not pay again. Staff can reconcile an existing payment.</p>{canVerify && <button className="button" type="button" onClick={onVerify} disabled={busy}>Verify existing payment</button>}<button className="text-link" type="button" onClick={onNewRegistration}>Start a separate registration</button></> : repricingOffer ? null : flow.authorizationUrl && !flow.returnReady ? <button className="button" type="button" onClick={onRetryGrant} disabled={busy}>{busy ? 'Securing return session?' : 'Retry secure return setup'}</button> : canVerify ? <div className="dic-payment-actions">{!orderExpired && flow.paymentStatus === 'failed' && <button className="button button-outline" type="button" onClick={onInitialize} disabled={busy}>{busy ? 'Starting…' : 'Try payment again'}</button>}<button className="button" type="button" onClick={onVerify} disabled={busy}>{busy ? 'Verifying with Paystack…' : 'I have returned — verify payment'}</button></div> : <button className="button" type="button" onClick={onInitialize} disabled={busy}>{busy ? 'Connecting to Paystack…' : 'Pay Now'}</button>}</div></div></Container></section>
}

function Confirmation({ flow, onReset }) {
  const paid = flow.paymentStatus === 'paid'
  return <section className="dic-summary"><Container><RegistrationProgress current="confirmation" /><div className="confirmation-box"><span className="confirmation-icon" aria-hidden="true">{paid ? '✓' : '!'}</span><span className="eyebrow">{paid ? 'PAYMENT VERIFIED' : 'PAYMENT NOT VERIFIED'}</span><h1>{paid ? 'DIC registration confirmed' : 'Registration awaiting payment verification'}</h1><p>{paid ? `Your ${flow.participants.length === 1 ? 'participant registration has' : `${flow.participants.length} participant registrations have`} been confirmed by the registration service.` : 'A successful redirect is not proof of payment. Return to checkout and verify the payment with the registration service before treating this registration as complete.'}</p>{paid && <ul className="dic-confirmation-participants">{flow.participants.map((participant) => <li key={participant.id}><strong>{participant.fullName}</strong><span>{participantBackground(participant)}</span></li>)}</ul>}{flow.orderId && <strong>Order reference: {flow.orderId}</strong>}{paid && <button className="button" type="button" onClick={onReset}>Return to DIC</button>}</div></Container></section>
}

function getStep(pathname) {
  if (pathname.endsWith('/recover')) return 'recovery'
  if (pathname.endsWith('/confirmation')) return 'confirmation'
  if (pathname.endsWith('/checkout')) return 'checkout'
  if (pathname.endsWith('/summary')) return 'summary'
  if (pathname.startsWith('/dic/register')) return 'form'
  return 'landing'
}

function RegularDIC() {
  const location = useLocation()
  const navigate = useNavigate()
  const step = getStep(location.pathname)
  const [loadedFlow] = useState(loadFlow)
  const [flow, setFlow] = useState(loadedFlow.flow)
  const [accessToken, setAccessToken] = useState(null)
  const [options, setOptions] = useState(null)
  const [optionsState, setOptionsState] = useState('loading')
  const [optionsError, setOptionsError] = useState('')
  const [editing, setEditing] = useState(null)
  const [busy, setBusy] = useState(false)
  const savingOrder = useRef(false)
  const startingPayment = useRef(false)
  const [error, setError] = useState(loadedFlow.expired && (loadedFlow.flow.orderId || loadedFlow.flow.submissionUncertain) ? 'An earlier order may still need a payment-status check.' : '')
  // Credentials never enter flow, sessionStorage, router state or payment data.
  const [credentialErrors, setCredentialErrors] = useState({})
  const [failedSaveAttempt, setFailedSaveAttempt] = useState(0)
  const [registrationCredentials, setRegistrationCredentials] = useState({ username: '', password: '', password_confirmation: '' })
  const [paymentNotice, setPaymentNotice] = useState(
    loadedFlow.storageAvailable ? null : { kind: 'error', text: 'This browser could not retain a temporary recovery draft. Keep this tab open until payment is verified.' },
  )
  const [repricingOffer, setRepricingOffer] = useState(null)

  const persistFlow = useCallback((nextFlow) => {
    const saved = { ...nextFlow, expiresAt: Date.now() + DRAFT_LIFETIME_MS }
    setFlow(saved)
    if (!saveFlow(saved)) {
      setPaymentNotice({
        kind: 'error',
        text: 'The temporary recovery draft could not be saved. Keep this tab open until payment is verified.',
      })
    }
  }, [])

  const receiveOptions = useCallback((data) => {
    setOptions(data)
    setOptionsState('ready')
    setOptionsError('')
  }, [])
  const rejectOptions = useCallback((loadError) => {
    setOptions(null)
    setOptionsState(loadError.statusCode === 404 ? 'none' : 'error')
    setOptionsError(loadError.statusCode === 404 ? 'No active DIC edition is currently configured.' : getErrorMessage(loadError, 'Registration information is unavailable.'))
  }, [])
  const loadOptions = () => getRegistrationOptions().then(receiveOptions).catch(rejectOptions)

  useEffect(() => {
    let active = true
    getRegistrationOptions()
      .then((data) => { if (active) receiveOptions(data) })
      .catch((loadError) => { if (active) rejectOptions(loadError) })
    return () => { active = false }
  }, [receiveOptions, rejectOptions])

  const retryOptions = () => {
    setOptionsState('loading')
    setOptionsError('')
    loadOptions()
  }

  const go = (next) => navigate(next === 'confirmation' && flow.orderId ? `/dic/register/confirmation/${flow.orderId}` : routeFor[next])
  const updateParticipants = (participants, resetOrder = false) => {
    const nextFlow = {
      ...flow,
      participants,
      ...(resetOrder ? {
        idempotencyKey: newUuidV4(),
        orderId: null,
        orderSummary: null,
        paymentReference: null,
        paymentStatus: 'pending',
        submissionUncertain: false,
      } : {}),
    }
    persistFlow(nextFlow)
  }
  const saveParticipant = (participant) => {
    const participants = editing === null
      ? [...flow.participants, { ...participant, id: newUuidV4() }]
      : flow.participants.map((item, index) => index === editing ? { ...participant, id: item.id } : item)
    updateParticipants(participants, true)
    setEditing(null)
    go('summary')
  }
  const add = () => { setEditing(null); go('form') }
  const edit = (index) => { setEditing(index); go('form') }
  const reset = () => {
    setCredentialErrors({})
    setFailedSaveAttempt(0)
    setRegistrationCredentials({ username: '', password: '', password_confirmation: '' })
    clearSavedFlow()
    setAccessToken(null)
    setError('')
    setPaymentNotice(null)
    setRepricingOffer(null)
    const fresh = emptyFlow()
    setFlow(fresh)
    saveFlow(fresh)
    setEditing(null)
    go('landing')
  }

  const establishReturnGrant = async (nextFlow, token) => {
    // Keep the initialized attempt in memory; expose its link only after the
    // cookie-bound grant succeeds. Retrying this function never initializes.
    const retained = { ...nextFlow, returnReady: false }
    persistFlow(retained)
    try {
      await preparePaymentReturn(retained.orderId, token)
      persistFlow({ ...retained, returnReady: true })
      setError('')
      setPaymentNotice(retained.authorizationUrl
        ? { kind: 'info', text: 'Your secure Paystack checkout is ready. Open it in a new tab, then return here to verify payment.' }
        : { kind: 'info', text: 'Your secure return session is ready. Verify the existing attempt before starting another payment.' })
      const checkout = paystackCheckoutUrl(retained.authorizationUrl)
      if (checkout && retained.paymentStatus !== 'paid') window.location.assign(checkout)
    } catch (returnError) {
      setPaymentNotice({ kind: 'error', text: paymentReturnSetupMessage(returnError) })
    }
  }

  const retryReturnGrant = async () => {
    if (busy || !flow.orderId || !accessToken || !flow.authorizationUrl) return
    setBusy(true)
    try { await establishReturnGrant(flow, accessToken) }
    finally { setBusy(false) }
  }

  const initializeForOrder = async (orderId, token, orderSummary = flow.orderSummary) => {
    const paymentFlow = { ...flow, orderId, orderSummary, draftVersion: 2, paymentRequested: true, expiresAt: Date.now() + DRAFT_LIFETIME_MS }
    // Persist the request boundary before any provider initialization can start.
    if (!saveFlow(paymentFlow)) {
      setPaymentNotice({ kind: 'error', text: 'This browser could not save payment progress. Enable site storage before starting payment.' })
      return
    }
    persistFlow(paymentFlow)
    try {
      const attempt = await initializePayment(orderId, token)
      const nextFlow = {
        ...paymentFlow,
        orderId,
        orderSummary,
        paymentReference: attempt.payment_reference,
        paymentStatus: attempt.payment_status,
        authorizationUrl: attempt.authorization_url,
        submissionUncertain: false,
      }
      await establishReturnGrant(nextFlow, token)
    } catch (paymentError) {
      if ([401, 404].includes(paymentError.statusCode)) {
        setAccessToken(null)
        setError('Sign in to restore secure access to this booking.')
        return
      }
      const notStarted = paymentError.body?.payment_not_initiated === true
      if (notStarted) persistFlow({ ...paymentFlow, paymentRequested: false })
      if (paymentError.body?.repricing_required && paymentError.body?.quote) {
        const nextFlow = {
          ...paymentFlow,
          paymentRequested: !notStarted,
          orderId,
          orderSummary,
          authorizationUrl: null,
          submissionUncertain: false,
        }
        persistFlow(nextFlow)
        setRepricingOffer(paymentError.body)
        setError('')
        setPaymentNotice({
          kind: 'info',
          text: 'The early-bird quote expired before payment was completed. Review and explicitly accept the updated amount to continue.',
        })
        return
      }
      const reference = paymentReferenceFromError(paymentError)
      if (reference) {
        const nextFlow = { ...paymentFlow, orderId, orderSummary, paymentReference: reference, authorizationUrl: null, submissionUncertain: false }
        persistFlow(nextFlow)
      }
      setError('')
      setPaymentNotice({
        kind: 'error',
        text: paymentError.statusCode === 503
          ? notStarted ? 'Payment was not started. Try again or start a new registration.' : 'Payment status is uncertain. Check the existing payment before trying again.'
          : reference
            ? 'The payment attempt needs verification before it can be retried. Use the verification button below.'
            : getErrorMessage(paymentError, 'A payment attempt could not be started. Your order has not been marked paid.'),
      })
    }
  }

  const acceptRepricing = async () => {
    if (busy || !repricingOffer || !flow.orderId || !accessToken) return
    setBusy(true)
    setError('')
    setPaymentNotice(null)
    try {
      const result = await acceptOrderPricing(
        flow.orderId,
        repricingOffer.quote,
        accessToken,
      )
      if (result.repricing_required) {
        setRepricingOffer(result)
        setPaymentNotice({
          kind: 'info',
          text: 'The price changed again. Review the latest amount and accept it to continue.',
        })
        return
      }
      setRepricingOffer(null)
      const orderSummary = {
        ...flow.orderSummary,
        total_amount_ngn: result.total_amount_ngn,
        items: repricingOffer.items.map((item) => ({
          category_name: item.category_name,
          fee_ngn: item.fee_ngn,
          price_type: item.price_type,
        })),
      }
      persistFlow({
        ...flow,
        orderSummary,
        paymentReference: null,
        authorizationUrl: null,
      })
      await initializeForOrder(flow.orderId, accessToken, orderSummary)
    } catch (pricingError) {
      if (pricingError.body?.repricing_required && pricingError.body?.quote) {
        setRepricingOffer(pricingError.body)
        setPaymentNotice({
          kind: 'info',
          text: 'The amount changed again. Review the latest quote and confirm it before continuing.',
        })
      } else {
        setError(getErrorMessage(pricingError, 'The revised price could not be accepted. No new payment was started.'))
      }
    } finally {
      setBusy(false)
    }
  }

  const createOrder = async (event) => {
    event.preventDefault()
    if (savingOrder.current || busy || !flow.participants.length) return
    if (flow.orderId) { go('checkout'); return }
    // Read the actual fields submitted by the browser, including password-manager autofill.
    const fields = new FormData(event.currentTarget)
    const credentials = {
      username: fields.get('accountUsername'), password: fields.get('accountPassword'),
      password_confirmation: fields.get('accountConfirmation'), mode: fields.get('accountMode'),
    }
    savingOrder.current = true
    setRegistrationCredentials(credentials)
    setCredentialErrors({})
    setBusy(true)
    setError('')
    setPaymentNotice(null)
    try {
      const payload = registrationSubmission(flow, credentials, primaryRegistrantPayload, participantPayload, registrationCredentialsPayload)
      // Save the idempotency hint before submission. A lost response must not
      // silently send a new booking under a different key after a refresh.
      const submitting = { ...flow, submissionUncertain: true }
      if (!saveFlow(submitting)) throw new Error('Enable browser storage before saving the registration.')
      const created = await createRegistrationOrder(payload, flow.idempotencyKey)
      setRegistrationCredentials({ username: '', password: '', password_confirmation: '' })
      const { access_token: token, ...orderSummary } = created
      persistFlow({ ...flow, orderId: created.order_id, orderSummary, paymentStatus: created.payment_status,
        submissionUncertain: false, expiresAt: Date.now() + DRAFT_LIFETIME_MS })
      setAccessToken(token)
      if (created.payment_status === 'paid') {
        try {
          await preparePaymentReturn(created.order_id, token)
          clearSavedFlow()
          navigate(`/dic/register/confirmation/${created.order_id}`)
          return
        } catch {
          setPaymentNotice({ kind: 'info', text: 'Payment is confirmed. The booking is available in your participant portal.' })
        }
      }
      go('checkout')
    } catch (createError) {
      const uncertain = createError.statusCode === 0 || createError.statusCode >= 500
        || (createError.statusCode >= 200 && createError.statusCode < 300)
      if (uncertain) persistFlow({ ...flow, submissionUncertain: true })
      else saveFlow(flow)
      const fields = registrationFieldErrors(createError)
      setCredentialErrors(fields)
      setError(Object.keys(fields).length ? '' : registrationSaveError(createError, 'Your registration could not be saved. Review the account details and retry.'))
      setFailedSaveAttempt(attempt => attempt + 1)
    } finally {
      savingOrder.current = false
      setBusy(false)
    }
  }

  const recoverCheckout = async ({ order_id: orderId, accessToken: token }) => {
    if (!token || (flow.orderId && flow.orderId !== orderId)) return
    setBusy(true)
    setError('')
    try {
      const order = await getRegistrationOrder(orderId, token)
      const items = order.items.map(item => ({ ...item, category_name: item.category_name_snapshot,
        fee_ngn: item.current_fee_ngn ?? item.fee_snapshot_ngn, price_type: item.current_price_type }))
      persistFlow({
        ...flow, orderId, orderSummary: { ...order, items }, paymentStatus: order.payment_status,
        primaryRegistrant: { fullName: order.primary_registrant.full_name, email: order.primary_registrant.email,
          phone: order.primary_registrant.phone },
        submissionUncertain: false,
      })
      setAccessToken(token)
    } catch (error) {
      setError(getErrorMessage(error, 'This saved booking could not be opened.'))
    } finally { setBusy(false) }
  }

  const verifyCurrentPayment = async () => {
    if (!accessToken || !flow.orderId || !flow.paymentReference || busy) return
    setBusy(true)
    setError('')
    setPaymentNotice(null)
    try {
      await preparePaymentReturn(flow.orderId, accessToken)
      const result = await verifyPayment(flow.orderId, flow.paymentReference, accessToken)
      const nextFlow = { ...flow, paymentStatus: result.payment_status }
      persistFlow(nextFlow)
      if (result.payment_status === 'paid') {
        clearSavedFlow()
        go('confirmation')
      } else if (result.attempt_status === 'failed') {
        setPaymentNotice({ kind: 'error', text: 'The payment was not completed. You may start a new payment attempt.' })
      } else if (['reconcile', 'amount_mismatch'].includes(result.attempt_status)) {
        setPaymentNotice({
          kind: 'error',
          text: 'The provider reports a charge that needs administrator reconciliation. Your registration is not confirmed; do not retry payment until it has been reviewed.',
        })
      } else {
        setPaymentNotice({ kind: 'info', text: 'Payment is still pending with Paystack. Wait briefly, then verify again. Your registration is not yet confirmed.' })
      }
    } catch (verifyError) {
      setPaymentNotice({
        kind: 'error',
        text: verifyError.statusCode === 404
          ? 'This order access or payment attempt is no longer available. Restore the secure checkout session to continue.'
          : getErrorMessage(verifyError, 'Payment could not be verified. No successful registration has been recorded.'),
      })
    } finally {
      setBusy(false)
    }
  }

  const startAnotherPayment = async () => {
    if (!flow.orderId || !accessToken || busy || startingPayment.current) return
    startingPayment.current = true
    setBusy(true)
    setError('')
    setPaymentNotice(null)
    try { await initializeForOrder(flow.orderId, accessToken) }
    finally { startingPayment.current = false; setBusy(false) }
  }
  const reportCheckoutClosed = () => setPaymentNotice({
    kind: 'info',
    text: 'Checkout was closed. The provider may still be processing the transaction; verify its status before retrying or treating registration as complete.',
  })

  const participantFormAllowed = optionsState === 'ready'
    && options?.registration_is_open
    && options.categories?.length
  const currentStep = step === 'confirmation' && flow.paymentStatus !== 'paid' ? 'checkout' : step

  const paymentUncertain = paymentProtectionRequired(flow)
  const recoveryNeeded = paymentUncertain || Boolean(flow.orderId || (flow.submissionUncertain && !flow.participants.length))
  const startSeparateRegistration = () => {
    setCredentialErrors({})
    setFailedSaveAttempt(0)
    clearSavedFlow()
    setFlow(emptyFlow())
    setRegistrationCredentials({ username: '', password: '', password_confirmation: '' })
    setAccessToken(null)
    setError('')
    setPaymentNotice(null)
    setRepricingOffer(null)
    setEditing(null)
    go('form')
  }
  const checkoutRecovery = <section className="dic-summary"><Container><div className="checkout-box">
    <h1>Resume your registration</h1>
    <p>Your saved booking can be recovered without adding the campers again.</p>
    <FlowMessage kind="error">{error}</FlowMessage>
    {busy ? <FlowMessage>Opening your booking…</FlowMessage> :
      <AccountCheckoutRecovery orderId={flow.orderId} onRecovered={recoverCheckout} />}
    <div className="dic-form-actions">
      <Link to={flow.orderId ? `/dic/register/confirmation/${flow.orderId}` : '/dic/register/payment-return'}>Check payment status</Link>
      <button className="text-link" type="button" disabled={busy} onClick={startSeparateRegistration}>Start a separate registration</button>
    </div>
  </div></Container></section>
  if (step === 'recovery') return recoveryNeeded ? <Navigate to={routeFor.checkout} replace /> : <Navigate to={routeFor.form} replace />
  if (recoveryNeeded && ['landing', 'form'].includes(step)) return <Navigate to={routeFor.checkout} replace />
  if (step === 'landing') {
    return <DICLanding options={options} optionsState={optionsState} onRegister={() => { if (participantFormAllowed) { clearSavedFlow(); setFlow(emptyFlow()); setEditing(null); go('form') } }} onRetry={retryOptions} />
  }
  if (step === 'form') {
    if (optionsState === 'loading') return <section className="dic-flow"><Container><FlowMessage>Loading current registration categories…</FlowMessage></Container></section>
    if (!participantFormAllowed) return <section className="dic-flow"><Container><FlowMessage kind="error">{optionsError || (optionsState === 'ready' && !options?.registration_is_open ? 'Registration is not currently open.' : optionsState === 'ready' ? 'No registration categories are currently available.' : 'Registration categories could not be loaded. Return to DIC and retry.')}</FlowMessage><Link className="button" to="/dic">Return to DIC</Link></Container></section>
    return <ParticipantForm key={`${editing ?? 'new'}`} initial={editing === null ? emptyParticipant : flow.participants[editing] || emptyParticipant} categories={options.categories} options={options} isEditing={editing !== null} bookingContact={flow.primaryRegistrant} onBookingContact={primaryRegistrant => persistFlow({ ...flow, primaryRegistrant })} onBack={() => editing === null ? flow.participants.length ? go('summary') : go('landing') : go('summary')} onSave={saveParticipant} />
  }
  if (step === 'summary') {
    if (!flow.participants.length) return <Navigate to={recoveryNeeded ? routeFor.checkout : routeFor.form} replace />
    return <RegistrationSummary flow={flow} categories={options?.categories || []} options={options}
      onAdd={add} onEdit={edit} onRemove={index => updateParticipants(flow.participants.filter((_, i) => i !== index), true)}
      onCheckout={flow.orderId ? () => go('checkout') : createOrder} busy={busy} error={error}
      registrationCredentials={registrationCredentials} credentialErrors={credentialErrors} failedSaveAttempt={failedSaveAttempt}
      onCredentials={value => {
        setRegistrationCredentials(value)
        setCredentialErrors(previous => {
          if ((value.mode || 'create') !== (registrationCredentials.mode || 'create')) return {}
          const next = { ...previous }
          if (value.username !== registrationCredentials.username) delete next.username
          if (value.password !== registrationCredentials.password) { delete next.password; delete next.password_confirmation }
          if (value.password_confirmation !== registrationCredentials.password_confirmation) delete next.password_confirmation
          return next
        })
      }}/>
  }
  if (step === 'checkout' || step === 'confirmation' && currentStep === 'checkout') {
    if (recoveryNeeded && !accessToken && (flow.orderId || !flow.participants.length)) return checkoutRecovery
    if (!flow.orderId) return <Navigate to={flow.participants.length ? routeFor.summary : routeFor.form} replace />
    return <Checkout flow={flow} categories={options?.categories || []} options={options} accessToken={accessToken}
      busy={busy} error={error} paymentNotice={paymentNotice} repricingOffer={repricingOffer}
      onAcceptRepricing={acceptRepricing} onBack={() => go('summary')} onInitialize={startAnotherPayment}
      onRetryGrant={retryReturnGrant} onVerify={verifyCurrentPayment} onCheckoutClosed={reportCheckoutClosed} onNewRegistration={startSeparateRegistration}/>
  }
  return <><Confirmation flow={flow} onReset={reset} />{flow.orderId && <div className="container" style={{ paddingBottom: '2rem', textAlign: 'center' }}><div className="cp-portal-handoff-brand"><CamperBrand /></div><PortalContinuation orderReference={flow.orderId} /><p>Sign in with your chosen username and password when your booking is eligible. No email activation is required. Ordinary paid participants receive access after payment is verified; authorized complimentary tutors may receive access without payment. Contact-code recovery remains available for existing bookings.</p></div>}</>
}

export default function DIC() {
  const location = useLocation()
  const navigate = useNavigate()
  const [invitation] = useState(() => {
    if (typeof window === 'undefined' || window.location.pathname !== '/dic/register' || !window.location.hash.startsWith('#tutor=')) return null
    const value = window.location.hash.slice(7)
    return value
  })
  useEffect(() => {
    if (invitation !== null && location.pathname === '/dic/register' && location.hash.startsWith('#tutor=')) {
      navigate('/dic/register', { replace: true })
    }
  }, [invitation, navigate, location.pathname, location.hash])
  return invitation !== null && location.pathname === '/dic/register' ? <TutorRegistration invitation={invitation} ParticipantForm={ParticipantForm} /> : <RegularDIC />
}
