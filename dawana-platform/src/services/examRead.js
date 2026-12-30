// Render can take over a minute to resume. Never replay a mutation or a denial.
function pause(ms, signal) {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted()
    function cancel() {
      clearTimeout(timer)
      reject(signal.reason)
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', cancel)
      resolve()
    }, ms)
    signal.addEventListener('abort', cancel, { once: true })
  })
}

export async function examRead(kind, request, signal, onRetry, wait = pause) {
  const delays = [7000, 15000, 25000, 35000]
  for (let i = 0; ; i++) {
    signal.throwIfAborted()
    try {
      return await request()
    } catch (error) {
      signal.throwIfAborted()
      if (!['catalogue', 'roster', 'status'].includes(kind) ||
          error.status !== 503 || i >= delays.length) throw error
      onRetry()
      await wait(delays[i], signal)
    }
  }
}
