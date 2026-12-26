// Same-origin windows can wake their own authenticated poll immediately after a
// committed Quest action. Never send state, answer keys, scores or bearer tokens.
// Devices in other browser contexts continue using server-authoritative polling.
export function openQuestWakeup(id, wake, Channel = globalThis.BroadcastChannel) {
  let channel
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

// Quest has only a few active screens, unlike large audience multiplayer games.
// Keep compact sync responses and fast fallback during a match, including pauses.
export function questPollDelay(game, normal) {
  return game?.kind === 'quest' && !['draft', 'finished'].includes(game.phase) ? 450 : normal
}
