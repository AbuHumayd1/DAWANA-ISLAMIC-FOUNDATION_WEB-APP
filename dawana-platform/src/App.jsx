import { lazy, Suspense } from 'react'
import { BrowserRouter, Route, Routes } from 'react-router-dom'
import { Layout } from './components/layout/SiteChrome'
import Home from './pages/Home'
import Programs from './pages/Programs'
import Events from './pages/Events'
import Projects from './pages/Projects'
import DIC from './pages/DIC'
import PaymentReturn from './pages/PaymentReturn'
import Media from './pages/Media'
import GetInvolved from './pages/GetInvolved'
import Contact from './pages/Contact'
import FAQ from './pages/FAQ'
import Donate from './pages/Donate'
import CamperFeedback from './pages/CamperFeedback'
import './App.css'

// Staff and portal screens download only when someone opens them.
const Operations = lazy(() => import('./pages/Operations'))
const PresentationLibrary = lazy(() => import('./components/dic/PresentationLibrary'))
const MediaStudio = lazy(() => import('./pages/MediaStudio'))
const ParticipantPortal = lazy(() => import('./pages/ParticipantPortal'))

const CompetitionJoin = lazy(() => import('./components/competitions/CompetitionPublic').then(m => ({default:m.CompetitionJoin})))
const HifzParticipant = lazy(() => import('./components/competitions/HifzParticipant'))
const JudgeDesk = lazy(() => import('./components/competitions/JudgeDesk'))
const CompetitionPlay = lazy(() => import('./components/competitions/CompetitionPublic').then(m => ({default:m.CompetitionPlay})))

function App() {
  return <BrowserRouter><Suspense fallback={<p role="status">Loading…</p>}><Routes><Route path="/dic/competition/join" element={<Suspense fallback={<p>Connecting to DIC Kahoot…</p>}><CompetitionJoin /></Suspense>} /><Route path="/dic/competition/play/:id" element={<Suspense fallback={<p>Connecting to DIC…</p>}><CompetitionPlay /></Suspense>} /><Route path="/dic/competition/projector/:id" element={<Suspense fallback={<p>Connecting projector…</p>}><CompetitionPlay projector /></Suspense>} /><Route path="/dic/competition/participant/:id" element={<Suspense fallback={null}><HifzParticipant key={window.location.pathname}/></Suspense>} /><Route path="/dic/competition/judges/:id" element={<Suspense fallback={<p>Opening judging desk…</p>}><JudgeDesk key={window.location.pathname}/></Suspense>} /><Route path="/dic/operations/*" element={<Operations />} /><Route path="/media-studio/*" element={<MediaStudio />} /><Route path="*" element={<PublicApplication />} /></Routes></Suspense></BrowserRouter>
}

function PublicApplication() {
  return <Layout><Routes><Route path="/" element={<Home />} /><Route path="/programs" element={<Programs />} /><Route path="/events" element={<Events />} /><Route path="/projects" element={<Projects />} /><Route path="/dic/feedback" element={<CamperFeedback />} /><Route path="/dic/participant/*" element={<ParticipantPortal />} /><Route path="/dic/register/payment-return" element={<PaymentReturn />} /><Route path="/dic/register/confirmation" element={<PaymentReturn />} /><Route path="/dic/register/confirmation/:orderId" element={<PaymentReturn />} /><Route path="/dic/presentations" element={<PresentationLibrary />} /><Route path="/dic/*" element={<DIC />} /><Route path="/media" element={<Media />} /><Route path="/get-involved" element={<GetInvolved />} /><Route path="/contact" element={<Contact />} /><Route path="/faq" element={<FAQ />} /><Route path="/donate" element={<Donate />} /><Route path="*" element={<PlaceholderPage />} /></Routes></Layout>
}

function PlaceholderPage() {
  return <section className="placeholder-page"><span className="eyebrow">Da&apos;wãnã Islamic Foundation</span><h1>This page is being prepared.</h1><p>More details will be added as official content becomes available.</p></section>
}

export default App

