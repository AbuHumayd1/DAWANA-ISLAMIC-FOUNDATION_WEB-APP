import React,{useState} from 'react'
import {createRoot} from 'react-dom/client'
import verifiedHafs from '../../backend/dic_competitions/hafs/verses.json'
import {VoiceRehearsal} from './components/competitions/VoiceRehearsal'
import './components/competitions/competition.css'
import './components/competitions/competitionRedesign.css'
import './components/competitions/competitionArena.css'

// Preview-only public sample: exact lines and verse markers copied from the
// existing verified dataset at build time. No backend/event/score calls.
const sample=verifiedHafs.filter(v=>v[1].startsWith('1:'))
const rows=new Map(),ayah_starts=[];let offset=0
for(const v of sample){ayah_starts.push([offset,v[1]]);for(const [line,words] of v[3]){rows.set(line,[...(rows.get(line)??[]),...words]);offset+=words.length}}
const passage={start:sample[0][1],end:sample.at(-1)[1],lines:[...rows.values()],ayah_starts}
function Preview(){const [open,setOpen]=useState(true);return <main className="cc-centre" style={{maxWidth:980,margin:'auto',padding:16}}>
  <header style={{marginBottom:16}}><h1>DIC’26 · Voice rehearsal</h1><p>This preview is local-only. It does not connect to DAWANA registration, judging, competition or projector records.</p></header>
  {open?<VoiceRehearsal initialPassage={passage} onClose={()=>setOpen(false)}/>:<button className="cc-primary" type="button" onClick={()=>setOpen(true)}>Open rehearsal again</button>}
</main>}
createRoot(document.getElementById('root')).render(<Preview/>);
