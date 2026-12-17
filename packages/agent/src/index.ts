import type { ScriptRunner } from './script'
import type { CreateSupervisorOptions } from './supervisor'
import type {
  ControlFeature,
  KernelControl,
  KernelManager,
  SystemProxyController,
  TunController,
} from './types'
import { createBackupScheduler } from './backup-scheduler'
import { createControlRouter } from './http'
import { MIHOMO_VERSION } from './kernel/assets'
import { createProfileConfigEditor } from './profile-editor'
import { createProfileStore } from './profiles'
import { applyActiveRefresh } from './refresh-apply'
import { createProfileScheduler } from './scheduler'
import { createScriptRunner } from './script'
import { createSupervisor } from './supervisor'

export const AGENT_VERSION = '0.0.0'

export { isControlTokenValid, parseBearer, safeEqual } from './auth'
export { createControlRouter } from './http'
export type { ControlRouterDeps } from './http'
export { ARCH_MAP, MIHOMO_VERSION, mihomoAsset } from './kernel/assets'
export {
  fetchKernel,
  isVersionTag,
  listMihomoVersions,
} from './kernel/fetch-kernel'
export { fetchGeoAssets, GEO_ASSET_URLS } from './kernel/geo'
export { mergeConfigs } from './merge'
export {
  createProfileConfigEditor,
  ProfileEditorConflictError,
  ProfileEditorValidationError,
} from './profile-editor'
export type {
  ProfileConfigEditor,
  ProfileConfigEditorOptions,
  ProfileEditorApplyResult,
  ProfileEditorPreview,
  ProfileEditorSnapshot,
} from './profile-editor'
export {
  createProfileStore,
  ProfileInvalidOperationError,
  ProfileNotFoundError,
} from './profiles'
export { applyActiveRefresh } from './refresh-apply'
export type { ApplyActiveRefreshOptions } from './refresh-apply'
export { createProfileScheduler } from './scheduler'
export type {
  ProfileRefreshResult,
  ProfileScheduler,
  ProfileSchedulerDeps,
} from './scheduler'
export { createScriptRunner } from './script'
export type {
  CreateScriptRunnerOptions,
  ScriptRun,
  ScriptRunner,
} from './script'
export { createSupervisor } from './supervisor'
export type { CreateSupervisorOptions, SupervisorDeps } from './supervisor'
export { buildTunConfig, TunPreconditionError } from './tun'
export * from './types'
export { validateCandidateYaml } from './validate-candidate'
export { createWebdavClient } from './webdav'
export type { WebdavClient, WebdavClientOptions } from './webdav'

export type CreateAgentOptions = CreateSupervisorOptions & {
  profilesDir: string
  agentToken?: string
  scheduledBackup?: boolean
  // Runs enabled 'script' profiles during composition. Defaults to a real
  // worker-backed runner; tests inject a fake to avoid spawning workers.
  scriptRunner?: ScriptRunner
  systemProxy?: SystemProxyController // OS proxy controller; enables 'system-proxy'
  kernelControl?: () => KernelControl
  kernelManager?: KernelManager // kernel version mgmt; enables 'kernel-version'
  tunController?: TunController // TUN mode controller; enables 'tun'
}

export interface AgentInfo {
  hasAgent: true
  version: string
  platform: { os: string; arch: string }
  kernel: { bundled: boolean; path: string; version?: string }
  features: ControlFeature[]
}

export function createAgent(opts: CreateAgentOptions) {
  const profiles = createProfileStore({
    dir: opts.profilesDir,
    activeConfigPath: opts.activeConfigPath,
    // Without a runner, script profiles are silently skipped during compose —
    // the user's script transforms never apply. Default to a real one so the
    // feature works across every Runtime Form (server/desktop) out of the box.
    scriptRunner: opts.scriptRunner ?? createScriptRunner(),
  })
  const supervisor = createSupervisor(opts)
  const backupScheduler =
    opts.scheduledBackup && opts.agentToken
      ? createBackupScheduler({ homeDir: opts.homeDir, profiles })
      : undefined
  const profileEditor = createProfileConfigEditor({
    profiles,
    supervisor,
    homeDir: opts.homeDir,
  })
  const { systemProxy, kernelManager, tunController } = opts
  const info = (): AgentInfo => {
    const features: ControlFeature[] = [
      'profiles',
      'logs-sse',
      'kernel-control',
      // homeDir always exists, so geo-asset download is always available.
      'geo-assets',
      // WebDAV backup/restore is always available — credentials arrive per-request.
      'webdav-backup',
      ...(backupScheduler ? (['scheduled-webdav-backup'] as const) : []),
      // Runtime config viewer reads the activeConfigPath file — always available.
      'runtime-config',
      // Config-section editor reads/writes top-level keys of the active profile.
      'config-sections',
      'visual-config-editor',
    ]
    if (systemProxy) features.push('system-proxy')
    if (kernelManager) features.push('kernel-version')
    if (tunController) features.push('tun')

    return {
      hasAgent: true,
      version: AGENT_VERSION,
      platform: { os: process.platform, arch: process.arch },
      kernel: {
        bundled: true,
        path: opts.binaryPath,
        // Fall back to the bundled kernel's version when the supervisor has not
        // observed a running kernel yet (fresh launch / stopped without ever
        // starting). Otherwise the dashboard shows "-" for the kernel version
        // until the kernel runs once, even though the bundled version is known.
        version: supervisor.getState().version ?? MIHOMO_VERSION,
      },
      features,
    }
  }
  const router = createControlRouter({
    supervisor,
    profiles,
    profileEditor,
    info,
    homeDir: opts.homeDir,
    activeConfigPath: opts.activeConfigPath,
    token: opts.agentToken,
    backupScheduler,
    kernelControl: opts.kernelControl,
    systemProxy,
    kernelManager,
    tunController,
  })
  // Wire the auto-update scheduler to the same profiles store. NOT started here
  // — the server boot plugin starts it (the Desktop App builds its own scheduler
  // so it can surface per-refresh notifications, and does NOT start this one).
  //
  // Validate and conditionally apply the active Remote Profile before completing
  // its refresh result. The scheduler awaits this work and isolates failures.
  const scheduler = createProfileScheduler({
    profiles,
    apply: (id) =>
      applyActiveRefresh(profiles, supervisor, id, { homeDir: opts.homeDir }),
  })
  return {
    supervisor,
    profiles,
    profileEditor,
    router,
    info,
    scheduler,
    backupScheduler,
    systemProxy,
    kernelManager,
    tunController,
  }
}
