import type { App, H3Event } from 'h3'
import type { readFile as defaultReadFile } from 'node:fs/promises'
import type { BackupScheduler } from './backup-scheduler'
import type { AgentInfo } from './index'
import type { ProfileConfigEditor } from './profile-editor'
import type {
  KernelControl,
  KernelManager,
  MihomoSupervisor,
  ProfileStore,
  SystemProxyController,
  TunController,
} from './types'
import type { createWebdavClient as defaultCreateWebdavClient } from './webdav'
import {
  createApp,
  createRouter,
  defineEventHandler,
  getHeader,
  getQuery,
  setResponseStatus,
} from 'h3'
import { isControlTokenValid } from './auth'
import { registerBackupRoutes } from './routes/backup'
import { registerCapabilityRoutes } from './routes/capabilities'
import { registerConfigRoutes } from './routes/config'
import { registerEditorRoutes } from './routes/editor'
import { CONTROL_PREFIX } from './routes/helpers'
import { registerKernelRoutes } from './routes/kernel'
import { registerProfileRoutes } from './routes/profiles'

export interface ControlRouterDeps {
  supervisor: MihomoSupervisor
  profiles: ProfileStore
  profileEditor?: ProfileConfigEditor // capability-gated visual profile editor
  info: () => AgentInfo | Record<string, unknown>
  homeDir: string // writable dir for materializing validate candidate files
  activeConfigPath: string // file the kernel runs with -f (supervisor-injected at spawn)
  token?: string
  backupScheduler?: BackupScheduler
  systemProxy?: SystemProxyController // OS proxy controller; capability-gated
  kernelControl?: () => KernelControl
  kernelManager?: KernelManager // kernel version mgmt; capability-gated
  tunController?: TunController // TUN mode controller; capability-gated
  geoFetch?: typeof fetch // override for tests; defaults to global fetch
  createWebdavClient?: typeof defaultCreateWebdavClient // override for tests
  readFile?: typeof defaultReadFile // override for tests; defaults to fs/promises readFile
}

export function createControlRouter(deps: ControlRouterDeps): App {
  const app = createApp()
  const router = createRouter()
  const { token } = deps

  function isPublic(path: string): boolean {
    return (
      path === `${CONTROL_PREFIX}/health` || path === `${CONTROL_PREFIX}/info`
    )
  }

  function authorized(event: H3Event): boolean {
    if (!token) return true // in-process (Desktop App) — no network surface
    return isControlTokenValid(
      getHeader(event, 'authorization'),
      getQuery(event).token,
      token,
    )
  }

  app.use(
    defineEventHandler((event) => {
      const path = (event.path ?? '').split('?')[0] ?? ''
      if (!path.startsWith(CONTROL_PREFIX)) return
      if (isPublic(path)) return
      if (!authorized(event)) {
        setResponseStatus(event, 401)
        return { error: 'unauthorized' }
      }
    }),
  )

  registerKernelRoutes(router, deps)
  registerProfileRoutes(router, deps)
  registerEditorRoutes(router, deps.profileEditor)
  registerConfigRoutes(router, deps)
  registerBackupRoutes(router, deps)
  registerCapabilityRoutes(router, deps)

  app.use(router)
  return app
}
