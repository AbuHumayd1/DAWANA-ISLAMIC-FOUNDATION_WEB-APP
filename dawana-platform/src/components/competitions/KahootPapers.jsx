import { useState } from 'react'
import { headers, parseCompetitionImport, workbookRowsToCsv } from '../../services/competitionImport'
import { postOfficial } from './competitionApi'

export const kahootTiles = [
  ['', 'DIC Kahoot'], ['quran', 'Qur’an Challenge'], ['fiqh', 'Fiqh Challenge'],
  ['seerah', 'Seerah Challenge'], ['aqeedah', 'Aqeedah Challenge'], ['hadith', 'Hadith Challenge'],
  ['akhlaaq', 'Akhlaaq Challenge'], ['adhkaar', 'Adhkaar Challenge'], ['mixed', 'Combined Challenge'],
]

export function KahootTiles({choose}) {
  const icons={'':'✦',quran:'◫',fiqh:'◇',seerah:'✧',aqeedah:'◈',hadith:'▤',akhlaaq:'❖',adhkaar:'☼',mixed:'✦'}
  return <div className="cc-kahoot-topic-grid" style={{display:'grid',gridTemplateColumns:'repeat(auto-fit, minmax(min(100%, 190px), 1fr))',gap:12}}>{kahootTiles.map(([key,title])=>
    <button type="button" className="cc-button" key={key} onClick={()=>choose(key,title)} style={{display:'grid',gridTemplateColumns:'auto 1fr auto',alignItems:'center',textAlign:'start',gap:12,minHeight:80,padding:'16px'}}>
      <span aria-hidden="true" style={{fontSize:24}}>{icons[key]}</span><strong>{title}</strong><span aria-hidden="true">→</span>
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
  return <section className="cc-card">
    <h2>Upload questions</h2>
    <p>Word (.docx) or Excel/CSV, up to 200 questions. Use numbered questions, A–D options and Answer: A lines for Word.</p>
    <a download="kahoot-question-template.csv" href={'data:text/csv;charset=utf-8,'+encodeURIComponent(headers.join(',')+'\n')}>Spreadsheet template</a>
    <label>Question paper <input type="file" disabled={busy} accept=".docx,.xlsx,.csv,.tsv" onChange={e=>{upload(e.target.files?.[0]);e.target.value=''}}/></label>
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
