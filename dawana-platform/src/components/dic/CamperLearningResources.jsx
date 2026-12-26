import CamperResources from './CamperResources'
import PresentationLibrary from './PresentationLibrary'
import './CamperLearningResources.css'

export default function CamperLearningResources({item,view,onNavigate,Icon}) {
  const recordings=view==='recordings'
  return <section className="cp-learning" aria-labelledby="cp-learning-heading">
    <header className="cp-learning-heading"><h1 id="cp-learning-heading">Learning Resources</h1></header>
    <nav className="cp-learning-tabs" aria-label="Learning resource types">
      <button type="button" aria-pressed={!recordings} onClick={()=>{if(recordings)onNavigate('presentations')}}><Icon name="slides" />Slides</button>
      <button type="button" aria-pressed={recordings} onClick={()=>{if(!recordings)onNavigate('recordings')}}><Icon name="audio" />Recordings</button>
    </nav>
    {/* Mount only the active library. Switching campers or sections cancels
        pending requests, releases previews and removes old audio elements. */}
    {recordings ? <CamperResources key={'recordings-'+item} item={item} />
      : <PresentationLibrary key={'slides-'+item} scope="camper" embedded learning />}
  </section>
}
