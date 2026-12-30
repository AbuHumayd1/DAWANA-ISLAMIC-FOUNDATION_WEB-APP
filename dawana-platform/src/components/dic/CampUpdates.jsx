import { CamperPlaceholder, useCamperRead } from './CamperReadContext'

export default function CampUpdates({ item, compact = false, onReadMore }) {
  const {data,error,retry}=useCamperRead('/camp-updates/?item_id='+encodeURIComponent(item),{poll:30000})
  return <section className="cp-card cp-announcements"><div className="cp-card-title"><div><span className="cp-kicker">GOOD TO KNOW</span><h2>Camp announcements</h2></div>{compact ? <button onClick={onReadMore}>Read more ↗</button> : <button onClick={retry}>Refresh announcements</button>}</div>
    {error && <p role="alert">{error}</p>}{!data && !error && <CamperPlaceholder label="Preparing announcements"/>}
    {data && !data.announcements_ready && <p>Announcements are awaiting setup.</p>}
    {data?.announcements_ready && !data.announcements.length && <p>No published announcements for your camp edition.</p>}
    {(compact ? data?.announcements.slice(0, 2) : data?.announcements)?.map(row => <article key={row.id}><span className="cp-announcement-dot" aria-hidden="true" /><div><h3>{row.title}</h3><p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{compact && row.body.length > 180 ? row.body.slice(0, 180) + '…' : row.body}</p></div></article>)}
  </section>
}
