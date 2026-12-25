import type {
  KernelControl,
  KernelStatus,
  MihomoSupervisor,
  ProfileStore,
} from '@metacubexd/agent/types'
import type { TunRuntime } from './tun-runtime'

export interface DesktopKernelFacadeOptions {
  supervisor: MihomoSupervisor
  profiles: ProfileStore
  tunRuntime: Pick<
    TunRuntime,
    'controller' | 'isTunMode' | 'getHelperState' | 'onStateChange'
  >
  activeConfigPath: string
}

export interface DesktopKernelFacade extends KernelControl {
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
  const { supervisor, profiles, tunRuntime, activeConfigPath } = opts
  const { controller: tunController, isTunMode, getHelperState } = tunRuntime

  let observed: KernelStatus | undefined
  tunRuntime.onStateChange(() => {
    observed = undefined
  })
  return {
    async getState() {
      const helper = await getHelperState()
      observed = helper?.status
      const sidecar = supervisor.getState()
      if (!helper) return sidecar
      // Both owners use the managed endpoint. The helper version is the IPC
      // version, and the sidecar's PID and exit details no longer apply.
      const { externalController, secret, version } = sidecar
      return { ...helper, externalController, secret, version }
    },
    onStateChange: tunRuntime.onStateChange,
    recover: () =>
      tunController.recover(async () => {
        // Clean the saved profile without parsing the possibly broken runtime
        // file. resetActive backs that file up verbatim and clears activeId.
        const id = isTunMode() && (await profiles.getActiveId())
        if (id) await profiles.setSection(id, 'tun', null)
        await profiles.resetActive()
      }),
    async start() {
      if (isTunMode()) {
        if ((await getHelperState())?.status === 'stopped')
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
    restart: tunController.restart,
    getTrayState() {
      const s = supervisor.getState()
      if (isTunMode()) {
        const status = observed ?? 'running'
        return s.version ? { status, version: s.version } : { status }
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
      await tunController.restart()
    },
  }
}
