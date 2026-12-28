// The server grants the deadline only after an authorized screen is ready.
// A pending clock shows its full allotment, never a running local countdown.
export function clockReading(game,time) {
  const left=game.pending_clock?.seconds ?? game.pending_remaining ??
    (game.paused ? game.remaining : game.deadline == null ? null :
      game.deadline-(game.server_time+Math.max(0,time-(game.receivedAt||time))/1000))
  return {
    seconds:left==null?null:Math.max(0,Math.ceil(left)),
    running:!game.paused && game.pending_remaining==null && !game.pending_clock && game.deadline!=null,
  }
}

export function shouldTick(previous,seconds,running) {
  return running && seconds>0 && previous!=null && seconds<previous
}
