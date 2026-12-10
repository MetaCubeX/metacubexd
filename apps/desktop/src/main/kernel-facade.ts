import type {
  KernelStatus,
  MihomoSupervisor,
  ProfileStore,
} from '@metacubexd/agent/types'
import type { DesktopTunController } from './tun-controller'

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
