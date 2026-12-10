import type { SystemProxyController } from '@metacubexd/agent/types'
import type { FsLike } from './paths'
import type { SysproxyGuard } from './sysproxy-guard'
import { join } from 'node:path'
import { createSystemProxyController } from './sysproxy'
import { readSysProxyBypass, writeSysProxyBypass } from './sysproxy-config'
import { createSysproxyGuard } from './sysproxy-guard'

export interface DesktopSystemProxyOptions {
  userData: string
  mixedPort: number
  fs: FsLike
  notify: (title: string, detail: unknown) => void
}

export interface DesktopSystemProxyBundle {
  systemProxy: SystemProxyController
  guard: SysproxyGuard
}

/**
 * Wire the Desktop App's OS System Proxy controller together with persisted
 * default bypass rules (`sysproxy.json`) and the anti-override `SysproxyGuard`.
 */
export function createDesktopSystemProxy(
  opts: DesktopSystemProxyOptions,
): DesktopSystemProxyBundle {
  const { userData, mixedPort, fs, notify } = opts
  const sysproxyConfigPath = join(userData, 'sysproxy.json')
  let defaultBypass = readSysProxyBypass(sysproxyConfigPath, fs)

  const baseSystemProxy = createSystemProxyController({
    host: '127.0.0.1',
    port: mixedPort,
  })

  const enableWithBypass = (bypass?: string[]): Promise<void> =>
    baseSystemProxy.enable(bypass && bypass.length > 0 ? bypass : defaultBypass)

  const guard = createSysproxyGuard({
    controller: { ...baseSystemProxy, enable: enableWithBypass },
    onError: (err) => notify('System proxy guard failed', err),
  })

  const setDefaultBypass = (bypass: string[]): void => {
    if (JSON.stringify(bypass) === JSON.stringify(defaultBypass)) return
    try {
      writeSysProxyBypass(sysproxyConfigPath, fs, bypass)
    } catch (err) {
      notify('Failed to save proxy bypass list', err)
      return
    }
    defaultBypass = [...bypass]
  }

  const systemProxy: SystemProxyController = {
    ...baseSystemProxy,
    enable: async (bypass) => {
      if (bypass && bypass.length > 0) setDefaultBypass(bypass)
      await enableWithBypass(bypass)
      guard.start()
    },
    disable: async () => {
      guard.stop()
      await baseSystemProxy.disable()
    },
    setAutoProxy: async (url) => {
      guard.stop()
      await baseSystemProxy.setAutoProxy(url)
    },
    disableAutoProxy: async () => {
      guard.stop()
      await baseSystemProxy.disableAutoProxy()
    },
    describe: () => {
      const d = baseSystemProxy.describe()
      return d.bypass.length > 0 ? d : { ...d, bypass: [...defaultBypass] }
    },
    setDefaultBypass,
  }

  return { systemProxy, guard }
}
