import type { SystemProxyController } from '@metacubexd/agent/types'

export interface SysproxyGuardOptions {
  /** The OS system-proxy controller to watch + re-assert. */
  controller: SystemProxyController
  /** Poll interval in ms; default 5000. */
  intervalMs?: number
  /** Injected recurring timer; defaults to setInterval. */
  setTimer?: (fn: () => void, ms: number) => ReturnType<typeof setInterval>
  /** Injected timer clear; defaults to clearInterval. */
  clearTimer?: (handle: ReturnType<typeof setInterval>) => void
  /** Optional error callback for transient OS proxy read/re-assert errors. */
  onError?: (err: unknown) => void
}

export interface SysproxyGuard {
  start: () => void
  stop: () => void
}

export function createSysproxyGuard(opts: SysproxyGuardOptions): SysproxyGuard {
  const { controller, onError } = opts
  const intervalMs = opts.intervalMs ?? 5000
  const setTimer = opts.setTimer ?? ((fn, ms) => setInterval(fn, ms))
  const clearTimer = opts.clearTimer ?? ((h) => clearInterval(h))

  let handle: ReturnType<typeof setInterval> | undefined
  let running = false
  let inFlight = false

  async function tick(): Promise<void> {
    if (!running || inFlight) return
    inFlight = true
    try {
      const enabled = await controller.isEnabled()
      if (!running) return
      if (!enabled) await controller.enable()
    } catch (err) {
      if (running) onError?.(err)
    } finally {
      inFlight = false
    }
  }

  return {
    start() {
      if (running) return
      running = true
      handle = setTimer(() => {
        void tick()
      }, intervalMs)
    },
    stop() {
      running = false
      if (handle !== undefined) {
        clearTimer(handle)
        handle = undefined
      }
    },
  }
}
