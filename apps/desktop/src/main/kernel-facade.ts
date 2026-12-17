import type {
  KernelControl,
  KernelState,
  KernelStatus,
  MihomoSupervisor,
  ProfileStore,
} from '@metacubexd/agent/types'
import type { DesktopTunController } from './tun-controller'
import type { TunRuntime } from './tun-runtime'

export interface DesktopKernelFacadeOptions {
  supervisor: MihomoSupervisor
  profiles: ProfileStore
  tunController: DesktopTunController
  isTunMode: () => boolean
  activeConfigPath: string
}

export interface DesktopKernelFacade {
  start: () => Promise<void>
  stop: () => Promise<void>
  restart: () => Promise<void>
  getTrayState: () => { status: KernelStatus; version?: string }
  activateProfile: (id: string) => Promise<void>
}

/**
 * Owner-aware kernel operations for Desktop App entrypoints (tray, app menu,
 * deep-link import, kernel-version switching). Prevents UI/shell actions from
 * bypassing TUN ownership and spawning a colliding unprivileged sidecar while
 * the privileged helper owns Mihomo.
 */
export function createDesktopKernelFacade(
  opts: DesktopKernelFacadeOptions,
): DesktopKernelFacade {
  const { supervisor, profiles, tunController, isTunMode, activeConfigPath } =
    opts

  async function restart(): Promise<void> {
    await tunController.restart()
  }

  return {
    async start() {
      if (isTunMode()) {
        await tunController.restart()
      } else {
        await supervisor.start()
      }
    },
    async stop() {
      if (isTunMode()) {
        // Disabling TUN tears down the privileged helper kernel and falls back
        // to the sidecar, which we then stop cleanly.
        await tunController.disable()
      }
      await supervisor.stop()
    },
    restart,
    getTrayState() {
      const s = supervisor.getState()
      if (isTunMode()) {
        return s.version
          ? { status: 'running', version: s.version }
          : { status: 'running' }
      }
      return s.version
        ? { status: s.status, version: s.version }
        : { status: s.status }
    },
    async activateProfile(id: string) {
      const previousActiveId = await profiles.getActiveId()
      await profiles.setActive(id)
      const validation = await supervisor.validate(activeConfigPath)
      if (!validation.valid) {
        if (previousActiveId && previousActiveId !== id) {
          await profiles.setActive(previousActiveId).catch(() => {})
        } else {
          await profiles.rollback().catch(() => {})
        }
        throw new Error(validation.message || 'profile validation failed')
      }
      await restart()
    },
  }
}

/** Route the dashboard through the same kernel owner as the tray. */
export function createDesktopKernelControl(
  supervisor: MihomoSupervisor,
  facade: DesktopKernelFacade,
  tun: Pick<TunRuntime, 'getHelperState' | 'onStateChange' | 'isTunMode'>,
): KernelControl {
  async function getState(): Promise<KernelState> {
    const helper = await tun.getHelperState()
    const sidecar = supervisor.getState()
    if (!helper) return sidecar
    // The helper uses the same managed endpoint. Its IPC version is not the
    // Mihomo version, and the old sidecar PID and exit details no longer apply.
    const { externalController, secret, version } = sidecar
    return { ...helper, externalController, secret, version }
  }

  return {
    getState,
    onStateChange: tun.onStateChange,
    async start() {
      if (!tun.isTunMode()) return supervisor.start()
      const state = await getState()
      if (state.status !== 'stopped') return state
      await facade.start()
      return getState()
    },
    async stop() {
      await facade.stop()
      return getState()
    },
    async restart() {
      if (!tun.isTunMode()) return supervisor.restart()
      await facade.restart()
      return getState()
    },
  }
}
