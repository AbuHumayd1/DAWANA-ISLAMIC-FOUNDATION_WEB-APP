import test from 'node:test'
import assert from 'node:assert/strict'
import { findEligibleCampers, toggleMemorisedJuz, validMemorisedSelection } from './hifzRegistration.js'

const campers = [
  {id:'1',name:'Synthetic Ada Bello',participant_number:'DIC-001'},
  {id:'2',name:'Synthetic Musa Ali',participant_number:'DIC-002'},
  {id:'3',name:'Synthetic Ada Yusuf',participant_number:'DIC-003'},
]
test('empty query does not render the full camper roster; registered campers are excluded', () => {
  const registered = new Set(['1'])
  assert.deepEqual(findEligibleCampers(campers,registered,'  '),[])
  assert.deepEqual(findEligibleCampers(campers,registered,'ADA').map(c=>c.id),['3'])
  assert.deepEqual(findEligibleCampers(campers,registered,'DIC-002').map(c=>c.id),['2'])
  assert.deepEqual(findEligibleCampers(campers,registered,'ali   musa').map(c=>c.id),['2'])
  assert.deepEqual(findEligibleCampers(campers,registered,'unknown'),[])
})
test('one Juz selection can be changed with a single tap',()=>{
  assert.deepEqual(toggleMemorisedJuz([],1,1),[1])
  assert.deepEqual(toggleMemorisedJuz([1],30,1),[30])
  assert.deepEqual(toggleMemorisedJuz([30],30,1),[])
})
test('multiple ajzā’ are unique, removable, and limited to the category',()=>{
  assert.deepEqual(toggleMemorisedJuz([1],30,2),[1,30])
  assert.deepEqual(toggleMemorisedJuz([1,30],2,2),[1,30])
  assert.deepEqual(toggleMemorisedJuz([1,30],1,2),[30])
  assert.deepEqual(toggleMemorisedJuz([1,30],2,3),[1,30,2])
})
test('registration requires exactly the unique valid memorised ajzā’ of the selected category',()=>{
  for(const count of [1,2,3]) {
    assert.equal(validMemorisedSelection([1,2,30].slice(0,count),count),true)
    assert.equal(validMemorisedSelection([1,2,30].slice(0,count-1),count),false)
  }
  for(const parts of [[1,1],[0,2],[1,31],[1,2.5],['1',2]]) assert.equal(validMemorisedSelection(parts,2),false)
  assert.equal(validMemorisedSelection([1,2,3,4],4),false)
})
