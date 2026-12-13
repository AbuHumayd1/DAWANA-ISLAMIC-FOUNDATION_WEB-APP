import test from 'node:test'
import assert from 'node:assert/strict'
import { campVenue } from './campVenue.js'
test('confirmed DIC 2026 venue includes the street and directions', () => {
  const venue = campVenue({venue:'FAZIL OMAR Secondary School, Lagos',camp_start_date:'2026-12-23'})
  assert.match(venue.label,/24 Arowolo Street, Iwaya, Yaba/)
  const url = new URL(venue.directions)
  assert.equal(url.hostname,'www.google.com')
  assert.equal(url.searchParams.get('destination'),venue.label)
})
test('other editions and changed venues retain configured details', () => {
  for (const camp of [{venue:'Other school',camp_start_date:'2026-12-23'},{venue:'Fazil Omar',camp_start_date:'2027-12-23'}]) {
    assert.equal(campVenue(camp).label,camp.venue)
    assert.equal(campVenue(camp).directions,'')
  }
})
