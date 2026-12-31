import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
const source = path => fs.readFileSync(new URL(path, import.meta.url), 'utf8')
test('Camp Challenge entry supports the same direct reviewed upload and game setup as other topics', () => {
  const papers = source('../components/competitions/KahootPapers.jsx')
  const centre = source('../components/competitions/CompetitionCentre.jsx')
  assert.match(papers, /\['camp', 'Camp Challenge'\]/)
  assert.match(papers, /subject:topic/)
  assert.match(papers, /action:canApprove\?'import_reviewed':'import'/)
  assert.match(centre, /data.question_topic=gameTopic/)
  assert.match(centre, /<KahootPapers[^>]+topic=\{gameTopic\}/)
  assert.match(centre, /bankBase = mode==='classroom' \? selectedClass && 'live:'\+selectedClass.name : 'live'/)
})
