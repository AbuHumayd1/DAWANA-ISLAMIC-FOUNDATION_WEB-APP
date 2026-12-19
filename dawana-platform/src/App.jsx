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
import Operations from './pages/Operations'
import MediaStudio from './pages/MediaStudio'
import ParticipantPortal from './pages/ParticipantPortal'
import CamperFeedback from './pages/CamperFeedback'
import './App.css'

const rehearsalBuild = typeof __DIC_COMPETITION_REHEARSAL__ !== 'undefined' && __DIC_COMPETITION_REHEARSAL__
const rehearsalHost = import.meta.env.DEV || (typeof window !== 'undefined' && window.location.hostname.endsWith('.dawana-islamic-foundation-web-app.pages.dev'))
const CompetitionRehearsal = rehearsalBuild && rehearsalHost ? lazy(() => import('./components/competitions/CompetitionRehearsal')) : null
const CompetitionJoin = lazy(() => import('./components/competitions/CompetitionPublic').then(m => ({default:m.CompetitionJoin})))
const CompetitionPlay = lazy(() => import('./components/competitions/CompetitionPublic').then(m => ({default:m.CompetitionPlay})))

function App() {
  return <BrowserRouter><Routes>{CompetitionRehearsal && <Route path="/dic/competition/rehearsal" element={<Suspense fallback={<p>Loading design rehearsal…</p>}><CompetitionRehearsal /></Suspense>} />}<Route path="/dic/competition/join" element={<Suspense fallback={<p>Connecting to DIC Live…</p>}><CompetitionJoin /></Suspense>} /><Route path="/dic/competition/play/:id" element={<Suspense fallback={<p>Connecting to DIC…</p>}><CompetitionPlay /></Suspense>} /><Route path="/dic/operations/*" element={<Operations />} /><Route path="/media-studio/*" element={<MediaStudio />} /><Route path="*" element={<PublicApplication />} /></Routes></BrowserRouter>
}

function PublicApplication() {
  return <Layout><Routes><Route path="/" element={<Home />} /><Route path="/programs" element={<Programs />} /><Route path="/events" element={<Events />} /><Route path="/projects" element={<Projects />} /><Route path="/dic/feedback" element={<CamperFeedback />} /><Route path="/dic/participant/*" element={<ParticipantPortal />} /><Route path="/dic/register/payment-return" element={<PaymentReturn />} /><Route path="/dic/register/confirmation" element={<PaymentReturn />} /><Route path="/dic/register/confirmation/:orderId" element={<PaymentReturn />} /><Route path="/dic/*" element={<DIC />} /><Route path="/media" element={<Media />} /><Route path="/get-involved" element={<GetInvolved />} /><Route path="/contact" element={<Contact />} /><Route path="/faq" element={<FAQ />} /><Route path="/donate" element={<Donate />} /><Route path="*" element={<PlaceholderPage />} /></Routes></Layout>
}

function PlaceholderPage() {
  return <section className="placeholder-page"><span className="eyebrow">Da&apos;wãnã Islamic Foundation</span><h1>This page is being prepared.</h1><p>More details will be added as official content becomes available.</p></section>
}

export default App

