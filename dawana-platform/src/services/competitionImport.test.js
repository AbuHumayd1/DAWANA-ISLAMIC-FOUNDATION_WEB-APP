import {test} from 'node:test'
import assert from 'node:assert/strict'
import {parseCompetitionImport,headers,workbookRowsToCsv} from './competitionImport.js'
test('CSV import handles Excel header, quotes, commas and newlines',()=>{
  const rows=parseCompetitionImport(headers.join(',')+'\nLive,"Question, with\nnewline",A,B,C,D,A,"Ref ""one""",Subject,Easy',['Live'])
  assert.equal(rows.length,1);assert.deepEqual(rows[0].errors,[]);assert.equal(rows[0].question.reference,'Ref "one"');assert.equal(rows[0].question.correct,0)
})
test('TSV import reports duplicate, invalid bank and answer row errors',()=>{
  const rows=parseCompetitionImport('live\tQuestion\tA\tB\tC\tD\tA\tRef\nlive\tQuestion\tA\tB\tC\tD\tB\tRef\nother\tBad\tA\tA\tC\tD\tZ\t',['live'])
  assert.deepEqual(rows[0].errors,[]);assert.ok(rows[1].errors.includes('Duplicate question'));assert.ok(rows[2].errors.includes('Unknown bank'));assert.ok(rows[2].errors.includes('Correct answer must be A–D'))
})
test('existing draft or approved questions cannot be duplicated',()=>{
  assert.ok(parseCompetitionImport('live,prompt,A,B,C,D,A,Ref',['live'],[{bank:'live',prompt:'PROMPT'}])[0].errors.includes('Duplicate question'))
})

test('worksheet cells preserve commas and quotes through the import preview',()=>{
  const rows=workbookRowsToCsv([headers,['live','Question, "quoted"','1','2','3','4','B','Ref',null,null]])
  const parsed=parseCompetitionImport(rows,['live'])
  assert.deepEqual(parsed[0].errors,[]);assert.equal(parsed[0].question.prompt,'Question, "quoted"')
  assert.equal(parsed[0].question.correct,1)
})
