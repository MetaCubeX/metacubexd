import type { KernelState, MihomoSupervisor } from '@metacubexd/agent'

const READY_TIMEOUT_MS = 10_000
const RETRY_DELAY_MS = 5_000
const MAX_WAIT_MS = 60_000

function backoff(baseMs: number, attempt: number): number {
  return Math.min(baseMs * 2 ** attempt, MAX_WAIT_MS)
}

function isReadyTimeout(state: KernelState): boolean {
  return state.status === 'errored' && state.lastError === 'ready timeout'
}

/**
 * Start the Bundled Kernel on boot and keep trying while it is only too slow to
 * become ready, e.g. right after a host reboot (#2314). The supervisor restarts
 * a kernel that exits, but gives up after a single ready timeout, including one
 * that follows such a restart.
 *
 * The state is read again before every try, so the loop ends once the kernel
 * runs, is stopped, or stays failed for another reason. Returns a cancel
 * function.
 */
export function startKernelOnBoot(
  supervisor: Pick<MihomoSupervisor, 'start' | 'getState'>,
): () => void {
  let cancelled = false
  let timer: ReturnType<typeof setTimeout> | undefined

  async function start(attempt: number): Promise<void> {
    try {
      const s = await supervisor.start({
        readyTimeoutMs: backoff(READY_TIMEOUT_MS, attempt),
      })
      console.log(`[kernel] ${s.status}${s.pid ? ` (pid ${s.pid})` : ''}`)
      if (cancelled || s.status !== 'errored') return
      const delayMs = backoff(RETRY_DELAY_MS, attempt)
      const reason = s.lastError ?? `exit code ${s.lastExitCode}`
      console.log(`[kernel] ${reason}, checking again in ${delayMs / 1000}s`)
      checkAfter(delayMs, attempt + 1)
    } catch (err) {
      console.error('[kernel] failed to start on boot:', err)
    }
  }

  function checkAfter(
    delayMs: number,
    attempt: number,
    lastLook = false,
  ): void {
    timer = setTimeout(() => {
      const state = supervisor.getState()
      if (isReadyTimeout(state)) void start(attempt)
      // Someone else is (re)starting the kernel: look again once that settles.
      else if (state.status === 'starting' || state.status === 'stopping')
        checkAfter(delayMs, attempt)
      // The supervisor may be about to restart a kernel that exited, so look
      // once more before treating the failure as final.
      else if (state.status === 'errored' && !lastLook)
        checkAfter(delayMs, attempt, true)
    }, delayMs)
    timer.unref()
  }

  void start(0)
  return () => {
    cancelled = true
    clearTimeout(timer)
  }
}
