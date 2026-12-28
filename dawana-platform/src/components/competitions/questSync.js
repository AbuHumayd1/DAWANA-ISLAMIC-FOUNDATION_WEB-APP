// Same-origin windows can wake their own authenticated poll immediately after a
// committed competition action. Never send state, answers, marks or bearer tokens.
// Devices in other browser contexts continue using server-authoritative polling.
export function openCompetitionWakeup(id, wake, Channel = globalThis.BroadcastChannel) {
  let channel
  // Preserve the established channel name for Quest windows from the previous build.
  try { if (Channel) channel = new Channel('dic-quest-changed:' + id) } catch { /* polling fallback */ }
  if (channel) channel.onmessage = ({data}) => {
    if (data && Number.isSafeInteger(data.version) && data.version >= 0) wake(data.version)
  }
  return {
    publish(version) {
      if (Number.isSafeInteger(version) && version >= 0) {
        try { channel?.postMessage({version}) } catch { /* polling fallback */ }
      }
    },
    close() { if (channel) { channel.onmessage = null; channel.close() } },
  }
}

// One request at a time. A hint arriving during an outstanding GET is retained
// so a pre-commit response cannot postpone the next read by a full interval.
export function createRefreshLoop(read, { minWakeInterval = 150, now = Date.now,
  schedule = setTimeout, cancel = clearTimeout } = {}) {
  let stopped = false, pending = false, queued = false, timer = null, lastStart = -Infinity
  function later(delay) {
    if (stopped) return
    if (timer !== null) cancel(timer)
    timer = schedule(tick, delay)
  }
  async function tick() {
    timer = null
    if (stopped || pending) return
    pending = true
    lastStart = now()
    let delay = null
    try { delay = await read() }
    finally {
      pending = false
      if (!stopped && delay !== null) {
        const next = queued ? Math.max(0, minWakeInterval - (now() - lastStart)) : delay
        queued = false
        // The notification has already arrived; do not route it through a
        // background-window timer when no debounce delay is needed.
        if (next === 0) void tick()
        else later(next)
      } else { stopped = true; queued = false }
    }
  }
  return {
    start: tick,
    wake() {
      if (stopped) return
      if (pending) { queued = true; return }
      const wait = Math.max(0, minWakeInterval - (now() - lastStart))
      if (wait === 0) {
        if (timer !== null) cancel(timer)
        timer = null
        void tick()
      } else later(wait)
    },
    stop() { stopped = true; queued = false; if (timer !== null) cancel(timer); timer = null },
  }
}

// Dedicated host / projector / house / judge screens carry few connections.
// Aim for a *request-start* cadence rather than adding the entire network round
// trip to the wait. Reserve breathing room after each read (75 ms for the
// lightweight Quest/Hifz projector, 150 ms elsewhere), including on slow links.
// Never overlap reads or keep a server worker open for
// long-poll/SSE (the existing WSGI deployment has four threads).
//
// A Kahoot can have 300 players. Preserve their existing adaptive cadence so
// accelerating the single host and projector does not multiply audience load.
export function competitionRefreshDelay(game, role, normal, elapsed = 0) {
  if (!game || ['draft', 'finished'].includes(game.phase)) return normal
  let cadence
  // The single independent Quest/Hifz projector has a lightweight authenticated
  // heartbeat on the server; reduce its inter-read gap without increasing
  // the host/house polling cadence or overlapping requests.
  if ((game.kind === 'quest' || game.kind==='quran'&&game.phase==='reciting') && role === 'display') {
    return Math.max(75, (game.kind==='quran'&&game.phase==='reciting'?150:200) - Math.max(0, Number.isFinite(elapsed) ? elapsed : 0))
  }
  if (game.kind === 'quest' && ['host','seat'].includes(role)) cadence = 300
  if (game.kind === 'live' && ['host','display'].includes(role)) cadence = game.phase === 'lobby' ? 400 : 300
  if (game.kind === 'quran' && ['host','display','judge','participant'].includes(role)) cadence = game.phase === 'ready' ? 500 : 400
  return cadence == null ? normal : Math.max(150, cadence - Math.max(0, Number.isFinite(elapsed) ? elapsed : 0))
}
