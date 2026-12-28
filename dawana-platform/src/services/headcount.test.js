import test from 'node:test'
import assert from 'node:assert/strict'
import { searchCampers } from './headcount.js'

const rows = [
  { participant_id: '1', name: 'Aisha Bello', participant_number: 'DIC-1', academic_class: 'Upper', house: 'Umar' },
  { participant_id: '2', name: 'Aisha Bello', participant_number: 'DIC-2', academic_class: null, house: null },
]

test('headcount search ignores case and word order and keeps same-named people apart', () => {
  assert.equal(searchCampers(rows, 'bello AISHA').length, 2)
  assert.deepEqual(searchCampers(rows, 'dic-2').map(row => row.participant_id), ['2'])
  assert.deepEqual(searchCampers(rows, 'upper').map(row => row.participant_id), ['1'])
  assert.deepEqual(searchCampers(undefined, ''), [])
})
