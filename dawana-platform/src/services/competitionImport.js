// CSV supports quoted fields, escaped quotes and embedded newlines. TSV is accepted
// for Excel clipboard paste. Imports remain drafts and are validated again on the server.
export const headers=['bank','question','A','B','C','D','correct','reference','subject','difficulty']
export function parseCompetitionImport(text, banks, existing=[]){
  const value=text.replace(/^\uFEFF/,'').trim()
  if(!value)return []
  const sep=value.split(/\r?\n/,1)[0].includes('\t')?'\t':','
  const lines=[];let row=[],cell='',quoted=false
  for(let i=0;i<value.length;i++){
    const c=value[i]
    if(c==='"'){if(quoted&&value[i+1]==='"'){cell+='"';i++}else quoted=!quoted}
    else if(!quoted&&c===sep){row.push(cell.trim());cell=''}
    else if(!quoted&&(c==='\n'||c==='\r')){if(c==='\r'&&value[i+1]==='\n')i++;row.push(cell.trim());lines.push(row);row=[];cell=''}
    else cell+=c
  }
  if(quoted)throw Error('Unclosed quoted field.')
  row.push(cell.trim());lines.push(row)
  const seen=new Set(existing.map(r=>r.bank+'\0'+r.prompt.trim().toLowerCase()))
  const hasHeader=lines[0][0]?.toLowerCase()==='bank'
  return lines.slice(hasHeader?1:0).map((cells,i)=>{
    const [bank,prompt,a,b,c,d,answer,reference,subject='',difficulty='']=cells
    const options=[a,b,c,d];const correct='ABCD'.indexOf((answer||'').toUpperCase())
    const errors=[];const key=bank+'\0'+(prompt||'').toLowerCase()
    if(cells.length<8||cells.length>10)errors.push('Expected 8–10 columns')
    if(!banks.includes(bank))errors.push('Unknown bank')
    if(!prompt||prompt.length>1000)errors.push('Invalid question')
    if(options.some(o=>!o||o.length>600)||new Set(options.map(o=>o?.toLowerCase())).size!==4)errors.push('Four distinct choices required')
    if(correct<0||(answer||'').length!==1)errors.push('Correct answer must be A–D')
    if(!reference||reference.length>300)errors.push('Reference required (max 300 characters)')
    if(subject.length>120||difficulty.length>20)errors.push('Classification too long')
    if(seen.has(key))errors.push('Duplicate question')
    seen.add(key)
    return {line:i+(hasHeader?2:1),errors,question:{bank,prompt,options,correct,reference,subject,difficulty}}
  })
}

export function workbookRowsToCsv(rows) {
  if(rows.length>201)throw Error('Import up to 200 questions per workbook.')
  return rows.map(row=>row.map(value=>'"'+String(value??'').replaceAll('"','""')+'"').join(',')).join('\n')
}
