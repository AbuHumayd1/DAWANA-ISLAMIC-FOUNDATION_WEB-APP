export const emptyPresentation = Object.freeze({
  title:'', speaker:'', session:'', description:'', date:'', edition:'', category:'', programme:'',
  visibility:'private', distribution_authorised:false,
})

export function presentationFields(row, data, opening=false) {
  if(row) return {...emptyPresentation,...row,category:row.category_id,programme:row.programme||''}
  const editions=data?.editions||[]
  // Only preselect a uniquely identifiable camp edition, never fabricate dates or speakers.
  const current=editions.filter(c=>/\b2026\b|[’']26\b/.test(c.name))
  const selected=current.length===1?current[0]:editions.length===1?editions[0]:null
  const fields={...emptyPresentation,edition:selected?.id||''}
  if(!opening) return fields
  fields.title='Opening Session Slides'
  fields.session='Opening Session'
  const matches=(data?.programmes||[]).filter(p=>selected&&String(p.edition_id)===String(selected.id)&&/^(?:DIC\s*[’']?26\s*[:–—-]\s*)?opening (?:session|ceremony)\s*$/i.test(String(p.title||p.description||'').trim()))
  if(matches.length===1){
    const p=matches[0]
    Object.assign(fields,{programme:p.id,session:p.title||p.description,speaker:p.lecturer||'',date:p.date||''})
  }
  return fields
}

export function presentationListState({data,q,category,edition,date,sort,page,shared}) {
  const filtered=Boolean(q||category||edition||date||sort!=='newest')
  return {
    filtered,
    emptyLibrary:Boolean(data&&!data.results.length&&!filtered&&page===1&&!shared),
    paginated:Boolean(data&&(page>1||data.next)),
  }
}
