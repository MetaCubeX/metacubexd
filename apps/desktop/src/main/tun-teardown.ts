import type { DesktopTunController } from './tun-controller'

export interface TunTeardownOptions {
  /**
   * The desktop TunController (Wave B-1). recoverNetwork() reads its status and,
   * when in TUN mode, drives disable() to force back to the unprivileged
   * sidecar. Every OS/privilege/process side effect lives behind this injected
   * interface — the real helper-disconnect linkage arrives in B-3.
   */
  tunController: Pick<DesktopTunController, 'disable' | 'status'>
  /**
   * Log a teardown failure. Injected so tests assert it without touching the
   * console; defaults to console.error. Errors are LOGGED, never silently
   * swallowed, and never rethrown out of recoverNetwork.
   */
  logError?: (err: unknown) => void
}

export interface TunTeardown {
  /**
   * Best-effort: if currently in TUN mode, disable() it (tear the TUN down and
   * fall back to the sidecar). Backs both the UI "recover network" action and
   * the quit/crash paths, so it must NEVER throw — a teardown failure may not
   * block shutdown or the crash watchdog (anti-lockout). Failures are logged.
   */
  recoverNetwork: (reason?: 'quit') => Promise<void>
}

/**
 * A normal quit releases routing while leaving the last session available for
 * opt-in restore. Recovery after a failure still records sidecar mode.
 */
export function createTunTeardown(opts: TunTeardownOptions): TunTeardown {
  const { tunController } = opts
  const logError = opts.logError ?? ((err: unknown) => console.error(err))

  return {
    async recoverNetwork(reason) {
      try {
        // Queue quit behind any in-flight transition. The controller checks
        // the final mode inside the queue and skips a redundant disable.
        if (
          reason === 'quit' ||
          (await tunController.status()).mode === 'tun'
        ) {
          await tunController.disable(reason)
        }
      } catch (err) {
        // Best-effort: surface the failure (do not silently swallow) but never
        // let it propagate — the quit/crash paths must not be blocked.
        logError(err)
      }
    },
  }
}
