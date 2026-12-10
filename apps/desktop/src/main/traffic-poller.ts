import type { ClashEndpoint } from './clash-config'

export interface TrafficSample {
  up: number
  down: number
}

export interface TrafficPollerOptions {
  endpoint: ClashEndpoint
  onSample: (sample: TrafficSample) => void
  /** Injectable fetch for tests; defaults to the global fetch. */
  fetchImpl?: typeof fetch
  /** Delay before reconnecting after the stream ends/fails (default 5s). */
  retryDelayMs?: number
  /** Injectable delay for tests; defaults to an abort-aware setTimeout. */
  delay?: (ms: number) => Promise<void>
}

export interface TrafficPoller {
  start: () => void
  stop: () => void
}

const DEFAULT_RETRY_DELAY_MS = 5000

/** Parse one `/traffic` stream line; null on anything malformed (never throws). */
export function parseTrafficLine(line: string): TrafficSample | null {
  try {
    const parsed = JSON.parse(line) as { up?: unknown; down?: unknown }
    if (typeof parsed.up !== 'number' || typeof parsed.down !== 'number') {
      return null
    }
    return { up: parsed.up, down: parsed.down }
  } catch {
    return null
  }
}

export function formatRate(bytesPerSec: number): string {
  if (!Number.isFinite(bytesPerSec) || bytesPerSec < 0) return '0B'
  if (bytesPerSec < 1000) return `${Math.round(bytesPerSec)}B`
  const units = ['K', 'M', 'G', 'T']
  let value = bytesPerSec
  let unit = ''
  for (const u of units) {
    value /= 1024
    unit = u
    if (value < 1000) break
  }
  const text = value >= 100 ? String(Math.round(value)) : value.toFixed(1)
  return `${text}${unit}`
}

export function formatTraySpeed(sample: TrafficSample): string {
  return `↑ ${formatRate(sample.up)} ↓ ${formatRate(sample.down)}`
}

export function createTrafficPoller(opts: TrafficPollerOptions): TrafficPoller {
  const fetchImpl = opts.fetchImpl ?? fetch
  const retryDelayMs = opts.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS
  let running = false
  let generation = 0
  let controller: AbortController | null = null
  let cancelDelay: (() => void) | null = null

  function waitRetry(ms: number): Promise<void> {
    if (opts.delay) return opts.delay(ms)
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer)
        if (cancelDelay === done) cancelDelay = null
        resolve()
      }
      const timer = setTimeout(done, ms)
      timer.unref?.()
      cancelDelay = done
    })
  }

  async function readStream(
    signal: AbortSignal,
    loopGen: number,
  ): Promise<void> {
    const { url, secret } = opts.endpoint
    const res = await fetchImpl(`${url}/traffic`, {
      headers: secret ? { Authorization: `Bearer ${secret}` } : {},
      signal,
    })
    if (!res.ok || !res.body) return
    const reader = res.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) return
        buffer += decoder.decode(value, { stream: true })
        const lines = buffer.split('\n')
        buffer = lines.pop() ?? ''
        for (const line of lines) {
          const sample = parseTrafficLine(line.trim())
          if (sample && running && loopGen === generation) {
            opts.onSample(sample)
          }
        }
      }
    } finally {
      reader.releaseLock()
    }
  }

  async function loop(loopGen: number): Promise<void> {
    for (;;) {
      if (!running || loopGen !== generation) return
      const currentController = new AbortController()
      controller = currentController
      try {
        await readStream(currentController.signal, loopGen)
      } catch {
        /* best-effort: network error / abort — fall through to retry */
      }
      if (controller === currentController) controller = null
      if (!running || loopGen !== generation) return
      await waitRetry(retryDelayMs)
    }
  }

  return {
    start: () => {
      if (running) return
      running = true
      generation++
      void loop(generation)
    },
    stop: () => {
      running = false
      generation++
      controller?.abort()
      controller = null
      cancelDelay?.()
      cancelDelay = null
    },
  }
}
