import { test } from 'node:test'
import assert from 'node:assert/strict'
import { leaderboardLayout } from './competitionLeaderboard.js'

test('all 21 rankings fit the desktop host preview and projector', () => {
  for (const [width,height] of [[890,320],[620,290],[1180,470],[1800,780]]) {
    const layout=leaderboardLayout(21,width,height)
    assert.equal(layout.pages,1)
    assert.ok(layout.pageSize>=21)
  }
})
test('large and narrow lobbies retain every rank without scrolling', () => {
  for (const [count,width,height] of [[300,900,400],[21,320,430],[0,300,100]]) {
    const {columns,pageSize,pages}=leaderboardLayout(count,width,height)
    assert.ok(columns>=1 && pageSize>=1 && pages>=1)
    const entries=Array.from({length:count},(_,i)=>i+1)
    const rendered=Array.from({length:pages},(_,i)=>entries.slice(i*pageSize,(i+1)*pageSize)).flat()
    assert.deepEqual(rendered,entries)
  }
})
