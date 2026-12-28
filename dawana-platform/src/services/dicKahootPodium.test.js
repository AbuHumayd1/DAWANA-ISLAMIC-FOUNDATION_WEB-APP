import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const stage = readFileSync(new URL('../components/competitions/CompetitionStage.jsx', import.meta.url), 'utf8')
const css = readFileSync(new URL('../components/competitions/competitionRedesign.css', import.meta.url), 'utf8')

function luminance(hex) {
  const channels = hex.slice(1).match(/../g).map(channel => parseInt(channel, 16) / 255)
  return channels.map(c => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
    .reduce((sum, channel, index) => sum + channel * [0.2126, 0.7152, 0.0722][index], 0)
}
function contrast(a, b) {
  const values = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (values[0] + 0.05) / (values[1] + 0.05)
}

test('Kahoot renders only published podium rows with their server-provided rank', () => {
  assert.match(stage, /game.kind==='live' && game.podium/)
  assert.match(stage, /game\.podium\.map\(row=>/)
  assert.match(stage, /data-place=\{row.place\} key=\{row.place\}/)
  assert.match(stage, /<h2>\{row.label\}<\/h2>/)
  assert.match(stage, /<strong>\{row.score\} pts<\/strong>/)
})

test('podium names and numeric scores have independently specified accessible contrast', () => {
  const rule = (selector) => css.match(new RegExp(selector.replace(/[.*+?^\${}()|[\]\\]/g, '\\$&')+'\\s*\\{([^}]+)\\}'))?.[1]
  const value = (declarations, property) => declarations?.match(new RegExp('(?:^|[;\\s])'+property+':(#[0-9a-f]{6})\\b','i'))?.[1]
  const entry = rule('.cc-arena.cc-live .cc-podium-entry')
  const winner = rule('.cc-arena.cc-live .cc-podium-entry[data-place="1"]')
  const name = rule('.cc-arena.cc-live .cc-podium-entry h2')
  const score = rule('.cc-arena.cc-live .cc-podium-entry strong')
  for (const background of [value(entry,'background'), value(winner,'background')]) {
    assert.ok(background, 'podium card background must be explicit')
    for (const foreground of [value(name,'color'), value(score,'color')]) {
      assert.ok(foreground, 'text color must not inherit theme heading')
      assert.ok(contrast(foreground,background) >= 4.5)
    }
  }
})

test('rank-driven layout elevates champion and adapts to the stage width', () => {
  assert.match(css, /\.cc-podium-entry\[data-place="1"\]\s*\{[^}]*min-height:/)
  assert.match(css, /\.cc-podium:has\(\[data-place="1"\]\):has\(\[data-place="2"\]\):has\(\[data-place="3"\]\)\s*\{\s*grid-template-columns:repeat\(3,minmax\(0,1fr\)\)/)
  assert.match(css, /@container \(max-width:640px\)\s*\{[\s\S]*?\.cc-podium-entry\[data-place="1"\] \{\s*grid-column:1\/-1;order:0/)
})

