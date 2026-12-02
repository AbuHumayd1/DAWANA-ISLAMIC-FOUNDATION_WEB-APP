import { resolveMediaUrl } from '../../services/mediaUrl'
import { useEffect, useState } from 'react'
import { Container } from '../layout/SiteChrome'
import './CampShowcase.css'
import MediaGlide from '../media/MediaGlide'

const base = (import.meta.env.VITE_API_BASE_URL || '/api/v1').replace(/\/+$/, '')

/** Flyer-first, bounded carousel. No edition selector, status badges, or directory cards. */
export function LecturerCard({ lecturer }) {
  return <a className="showcase-flyer" href={resolveMediaUrl(lecturer.image_url)}
    target="_blank" rel="noopener noreferrer"
    aria-label={`Open full lecturer flyer for ${lecturer.name || 'camp lecturer'}`}>
    <img src={resolveMediaUrl(lecturer.image_url)}
      alt={lecturer.alt_text || lecturer.name || 'Camp lecturer flyer'}
      loading="lazy" decoding="async" />
  </a>
}

export function LecturerRail({ lecturers, historical = false }) {
  if (!lecturers.length) return null
  return <div className="showcase-rail showcase-native">
    <MediaGlide count={lecturers.length} label={historical ? 'Lecturers from earlier camp editions' : 'Upcoming camp lecturers'} className="showcase-lecturer-track" loop centered>
      {lecturers.map((lecturer,index)=><div className="showcase-lecturer-slide" key={lecturer.id ?? index}><LecturerCard lecturer={lecturer}/></div>)}
    </MediaGlide>
    <p className="showcase-rail-hint">Tap a flyer to view it at full size.</p>
    {/* The shared controls provide Pause slides and Resume slides. */}
  </div>
}

export default function CampShowcase() {
  const [data, setData] = useState({ upcoming: [], previous: [], activities: [] })
  const [status, setStatus] = useState('loading')
  useEffect(() => {
    const controller = new AbortController()
    fetch(`${base}/dic/showcase/`, { credentials: 'omit', cache: 'no-store', signal: controller.signal })
      .then(async response => {
        if (!response.ok) throw new Error('Showcase unavailable')
        const result = await response.json()
        if (![result.upcoming, result.previous, result.activities].every(Array.isArray)) throw new Error('Invalid showcase')
        if (controller.signal.aborted) return
        setData(result)
        setStatus('ready')
      }).catch(error => { if (error.name !== 'AbortError') setStatus('error') })
    return () => controller.abort()
  }, [])
  // Empty modules should not occupy full-screen placeholders in the public landing page.
  if (status !== 'ready') return null
  return <div className="dic-showcase">
    {data.upcoming.length > 0 && <section className="showcase-upcoming" aria-labelledby="showcase-upcoming-title"><Container>
      <span className="eyebrow">DIC LECTURERS</span>
      <h2 id="showcase-upcoming-title">Meet the camp lecturers</h2>
      <LecturerRail lecturers={data.upcoming} />
    </Container></section>}
    {data.previous.length > 0 && <section className="showcase-previous" aria-labelledby="showcase-previous-title"><Container>
      <span className="eyebrow">FROM THE CAMP ARCHIVE</span>
      <h2 id="showcase-previous-title">Lecturers from previous editions</h2>
      <LecturerRail lecturers={data.previous} historical />
    </Container></section>}
    {data.activities.length > 0 && <section className="showcase-activities" aria-labelledby="showcase-activities-title"><Container>
      <span className="eyebrow">LEARN · CONNECT · GROW</span><h2 id="showcase-activities-title">What to expect at camp</h2>
      <MediaGlide count={data.activities.length} label="Camp activities" className="showcase-activity-grid" loop>{data.activities.map(item => <article className="showcase-activity" key={item.id}>
        {item.image_url && <a className="showcase-activity-image" href={resolveMediaUrl(item.image_url)} target="_blank" rel="noopener noreferrer"><img src={resolveMediaUrl(item.image_url)} alt={item.alt_text || item.title} loading="lazy" decoding="async" /></a>}
        <div><small>{item.category}</small><h3>{item.title}</h3>{item.description && <details className="showcase-activity-description"><summary>About this activity</summary><p>{item.description}</p></details>}</div>
      </article>)}</MediaGlide>
    </Container></section>}
  </div>
}
