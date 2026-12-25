import test from 'node:test'
import assert from 'node:assert/strict'
import { emptyPresentation, presentationFields, presentationListState } from './presentationLibrary.js'

const data={editions:[{id:2,name:'Darul Islam Camp 2025'},{id:3,name:'Darul Islam Camp 2026'}],programmes:[
  {id:4,edition_id:2,title:'Opening Ceremony',lecturer:'Prior speaker',date:'2025-12-24'},
  {id:5,edition_id:3,title:'Opening Session',lecturer:'Existing speaker',date:'2026-12-24'},
]}
test('opening shortcut preselects only existing current-edition timetable metadata, and remains private',()=>{
  const fields=presentationFields(null,data,true)
  assert.deepEqual(fields,{...emptyPresentation,edition:3,title:'Opening Session Slides',session:'Opening Session',programme:5,speaker:'Existing speaker',date:'2026-12-24'})
  assert.equal(fields.visibility,'private')
  assert.equal(fields.distribution_authorised,false)
})
test('opening shortcut never fabricates ambiguous dates, people or timetable records',()=>{
  const fields=presentationFields(null,{...data,programmes:[...data.programmes,{id:6,edition_id:3,title:'Opening Ceremony',lecturer:'Other speaker',date:'2026-12-24'}]},true)
  assert.equal(fields.programme,'')
  assert.equal(fields.speaker,'')
  assert.equal(fields.date,'')
  assert.equal(fields.title,'Opening Session Slides')
})
test('ordinary uploads remain unnamed, private and independently editable',()=>{
  const fields=presentationFields(null,data)
  assert.deepEqual(fields,{...emptyPresentation,edition:3})
  assert.equal(emptyPresentation.edition,'')
})
test('editing retains existing metadata and does not replace title with opening shortcut',()=>{
  const row={id:'a',title:'Lecture',edition:2,programme:4,category_id:8,visibility:'campers',distribution_authorised:true}
  const fields=presentationFields(row,data,true)
  assert.equal(fields.title,'Lecture')
  assert.equal(fields.edition,2)
  assert.equal(fields.programme,4)
  assert.equal(fields.category,8)
  assert.equal(fields.visibility,'campers')
  assert.equal(fields.distribution_authorised,true)
})
test('empty library, filtered empty results and pagination are distinct',()=>{
  const context={data:{results:[],next:false},q:'',category:'',edition:'',date:'',sort:'newest',page:1,shared:''}
  assert.deepEqual(presentationListState(context),{filtered:false,emptyLibrary:true,paginated:false})
  assert.deepEqual(presentationListState({...context,q:'other'}),{filtered:true,emptyLibrary:false,paginated:false})
  assert.deepEqual(presentationListState({...context,page:2}),{filtered:false,emptyLibrary:false,paginated:true})
  assert.deepEqual(presentationListState({...context,data:{results:[{id:'a'}],next:true}}),{filtered:false,emptyLibrary:false,paginated:true})
  assert.equal(presentationListState({...context,shared:'a'}).emptyLibrary,false)
})
