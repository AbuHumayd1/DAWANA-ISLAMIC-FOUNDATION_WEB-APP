import { useState } from 'react'
import { headers, parseCompetitionImport, workbookRowsToCsv } from '../../services/competitionImport'
import { postOfficial } from './competitionApi'
import './kahootPapers.css'

export const kahootTiles = [
  ['', 'DIC Kahoot'], ['quran', 'Qur’an Challenge'], ['fiqh', 'Fiqh Challenge'],
  ['seerah', 'Seerah Challenge'], ['aqeedah', 'Aqeedah Challenge'], ['hadith', 'Hadith Challenge'],
  ['akhlaaq', 'Akhlaaq Challenge'], ['adhkaar', 'Adhkaar Challenge'], ['camp', 'Camp Challenge'], ['mixed', 'Combined Challenge'],
]

const gameIcons = {
  '': <><path d="M12 3v4m0 10v4M3 12h4m10 0h4"/><path d="m12 7 1.6 3.4L17 12l-3.4 1.6L12 17l-1.6-3.4L7 12l3.4-1.6Z"/></>,
  quran: <><path d="M12 6c-3-2-6-2-9-1v14c3-1 6-1 9 1 3-2 6-2 9-1V5c-3-1-6-1-9 1Z"/><path d="M12 6v14"/></>,
  fiqh: <><path d="M12 3v17m-5 0h10M5 6h14M5 6l-3 7h6L5 6Zm14 0-3 7h6l-3-7Z"/><path d="M2 13a3 3 0 0 0 6 0m8 0a3 3 0 0 0 6 0"/></>,
  seerah: <><path d="M4 19 20 5M4 5v14h16"/><circle cx="8" cy="15.5" r="2"/><circle cx="15" cy="9" r="2"/></>,
  aqeedah: <><path d="m12 3 9 5v8l-9 5-9-5V8Z"/><path d="m12 7 4.5 2.5v5L12 17l-4.5-2.5v-5Z"/></>,
  hadith: <><path d="M4 5h16v12H9l-5 4V5Z"/><path d="M8 9h8m-8 4h5"/></>,
  akhlaaq: <path d="M20 8c0 5-8 10-8 10S4 13 4 8a4 4 0 0 1 8-1 4 4 0 0 1 8 1Z"/>,
  adhkaar: <><circle cx="12" cy="12" r="4"/><path d="M12 2v3m0 14v3M2 12h3m14 0h3M5 5l2 2m10 10 2 2M19 5l-2 2M7 17l-2 2"/></>,
  camp: <><path d="M3 20 12 4l9 16H3Zm5 0 4-7 4 7M12 4V2m0 0h5l-1.5 2L17 6h-4"/></>,
  mixed: <><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/></>,
}

export function KahootTiles({choose}) {
  return <div className="cc-kahoot-topic-grid">{kahootTiles.map(([key,title])=>
    <button type="button" className={'cc-kahoot-tile'+(key==='mixed'?' cc-kahoot-tile-combined':'')} key={key} onClick={()=>choose(key,title)}>
      <span className="cc-kahoot-tile-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round">{gameIcons[key]}</svg></span>
      <span className="cc-kahoot-tile-title">{title}</span>
      <svg className="cc-kahoot-tile-arrow" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d="M9 6l6 6-6 6"/></svg>
    </button>
  )}</div>
}

function encode(file) {
  return new Promise((resolve,reject)=>{
    const reader=new FileReader()
    reader.onload=()=>resolve(String(reader.result).split(',')[1])
    reader.onerror=()=>reject(Error('Could not read this file.'))
    reader.readAsDataURL(file)
  })
}

export function KahootPapers({topic, bank, canApprove, onSaved}) {
  const [rows,setRows]=useState([])
  const [fileName,setFileName]=useState('')
  const [review,setReview]=useState(false)
  const [busy,setBusy]=useState(false)
  const [message,setMessage]=useState('')
  const patch=(i,change)=>{setRows(r=>r.map((q,j)=>i===j?{...q,...change}:q));setReview(false)}
  async function upload(file) {
    if(!file || busy)return
    setMessage('');setBusy(true);setReview(false);setRows([])
    try {
      if(file.size>2*1024*1024)throw Error('Choose a file smaller than 2 MB.')
      let questions
      if(/\.docx$/i.test(file.name)) {
        const data=await postOfficial('/bank/',{action:'preview_word',content:await encode(file)})
        questions=data.rows
      } else {
        let csv
        if(/\.xlsx$/i.test(file.name)){const {readSheet}=await import('read-excel-file/browser');csv=workbookRowsToCsv(await readSheet(file))}
        else if(/\.(csv|tsv)$/i.test(file.name))csv=await file.text()
        else throw Error('Choose a Word or spreadsheet file.')
        const parsed=parseCompetitionImport(csv,[bank])
        if(parsed.some(r=>r.errors.includes('Expected 8–10 columns')))throw Error('Use the spreadsheet template with eight to ten columns.')
        questions=parsed.map(row=>({...row.question,correct:row.errors.some(error=>error.includes('Correct answer'))?-1:row.question.correct}))
      }
      if(!questions.length||questions.length>200)throw Error('Choose 1–200 questions.')
      setRows(questions.map(q=>({...q,reference:q.reference||file.name.slice(0,300),correct:q.correct??-1,options:Array.from({length:4},(_,i)=>q.options?.[i]||''),subject:topic})))
      setFileName(file.name)
    }catch(e){setMessage(e.message)}
    finally{setBusy(false)}
  }
  const valid=rows.length>0&&rows.every(q=>q.prompt?.trim()&&q.prompt.length<=1000&&q.reference?.trim()&&q.reference.length<=300&&q.options.length===4&&q.options.every(o=>o?.trim()&&o.length<=600)&&new Set(q.options.map(o=>o.trim().toLowerCase())).size===4&&Number.isInteger(q.correct)&&q.correct>=0&&q.correct<=3)
  async function save() {
    if(busy||!valid||!review)return
    setBusy(true);setMessage('')
    try {
      const payload=rows.map(q=>({bank,prompt:q.prompt,options:q.options,correct:q.correct,reference:q.reference,subject:topic,difficulty:q.difficulty||''}))
      const ids=await postOfficial('/bank/',{action:canApprove?'import_reviewed':'import',confirmed:true,rows:payload})
      setRows([]);setReview(false);setMessage(ids.ids.length+(canApprove?' approved questions added.':' drafts saved for approval.'))
      await onSaved?.()
    }catch(e){setMessage(e.message)}
    finally{setBusy(false)}
  }
  if(!bank||!topic||topic==='mixed')return null
  return <section className="cc-card cc-kahoot-paper">
    <h2>Upload questions</h2>
    <p className="cc-kahoot-paper-hint">Word, Excel or CSV · Up to 200 questions</p>
    <label className="cc-kahoot-file"><span>Question paper</span><input type="file" disabled={busy} accept=".docx,.xlsx,.csv,.tsv" onChange={e=>{upload(e.target.files?.[0]);e.target.value=''}}/></label>
    <div className="cc-kahoot-paper-footer"><small>Word: numbered questions, A–D and answer key.</small><a className="cc-kahoot-template" download="kahoot-question-template.csv" href={'data:text/csv;charset=utf-8,'+encodeURIComponent(headers.join(',')+'\n')}>Excel template</a></div>
    {fileName&&rows.length>0&&<p>{fileName} · {rows.length} questions</p>}
    {message&&<p role="status">{message}</p>}
    {rows.map((q,i)=><div className="cc-repeat" key={i}>
      <label className="cc-field">Question {i+1}<textarea value={q.prompt||''} onChange={e=>patch(i,{prompt:e.target.value})}/></label>
      {q.options.map((o,j)=><label className="cc-field" key={j}>{'ABCD'[j]}<input value={o} onChange={e=>patch(i,{options:q.options.map((v,k)=>k===j?e.target.value:v)})}/></label>)}
      <label className="cc-field">Correct answer<select value={q.correct} onChange={e=>patch(i,{correct:Number(e.target.value)})}><option value={-1}>Choose correct answer</option>{Array.from('ABCD',(c,j)=><option value={j} key={c}>{c}</option>)}</select></label>
      <label className="cc-field">Reference<input value={q.reference} onChange={e=>patch(i,{reference:e.target.value})}/></label>
      <button type="button" className="cc-button" onClick={()=>{setRows(r=>r.filter((_,j)=>i!==j));setReview(false)}}>Remove</button>
    </div>)}
    {!!rows.length&&<><label><input type="checkbox" checked={review} onChange={e=>setReview(e.target.checked)}/> I reviewed every question, answer and reference.</label><button type="button" className="cc-primary" disabled={busy||!valid||!review} onClick={save}>{canApprove?'Save approved questions':'Save drafts'}</button></>}
  </section>
}
