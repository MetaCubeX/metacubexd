import type { createSupervisor } from '@metacubexd/agent'
import type { ProfileStore } from '@metacubexd/agent/types'
import type { HelperInstallOptions } from './helper/installer'
import type { HelperKernelStartOptions } from './helper/server'
import { exec as nodeExec } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { TunPreconditionError } from '@metacubexd/agent'
import { createHelperClient } from './helper/client'
import { createHelperElevate } from './helper/elevate'
import { createHelperInstaller } from './helper/installer'
import { resolveHelperEntry } from './helper/paths'
import { makeToken } from './secrets'
import { createTunConfigWriter } from './tun-config'
import { createTunRuntime } from './tun-runtime'

const HELPER_LABEL = 'io.github.metacubexd.helper'
const HELPER_SERVICE_NAME = 'metacubexd-helper'
const execAsync = promisify(nodeExec)

export function resolveHelperPaths(): {
  socketPath: string
  secretFile: string
} {
  if (process.platform === 'win32') {
    return {
      socketPath: `\\\\.\\pipe\\${HELPER_SERVICE_NAME}`,
      secretFile: join(
        process.env.ProgramData || 'C:\\ProgramData',
        HELPER_SERVICE_NAME,
        'helper.secret',
      ),
    }
  }
  if (process.platform === 'darwin') {
    return {
      socketPath: `/tmp/${HELPER_SERVICE_NAME}.sock`,
      secretFile: `/Library/Application Support/${HELPER_LABEL}/helper.secret`,
    }
  }
  return {
    socketPath: `/run/${HELPER_SERVICE_NAME}.sock`,
    secretFile: `/etc/${HELPER_SERVICE_NAME}/helper.secret`,
  }
}

export function readPersistedTunRestoreStack(
  tunStatePath: string,
  tunAutoRestore: boolean,
  notify: (title: string, detail: unknown) => void,
): string | null {
  try {
    if (!existsSync(tunStatePath)) return null
    const raw: unknown = JSON.parse(readFileSync(tunStatePath, 'utf8'))
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
    const last = raw as { mode?: unknown; stack?: unknown }
    if (last.mode === 'tun') {
      if (tunAutoRestore) {
        return typeof last.stack === 'string' ? last.stack : 'mixed'
      }
      notify(
        'TUN mode was active',
        'Re-enable TUN from the dashboard to resume routing all traffic.',
      )
    }
  } catch (err) {
    notify('Failed to read persisted TUN state', err)
  }
  return null
}

export interface DesktopTunWiringOptions {
  userData: string
  homeDir: string
  activeConfigPath: string
  isPackaged: boolean
  resourcesPath: string
  appPath: string
  getBinaryPath: () => string
  supervisor: ReturnType<typeof createSupervisor>
  profiles: ProfileStore
  tunAutoRestore: boolean
  routeExclusions: (id: string) => boolean | undefined
  notify: (title: string, detail: unknown) => void
}

export function createDesktopTunWiring(opts: DesktopTunWiringOptions) {
  const {
    userData,
    homeDir,
    activeConfigPath,
    isPackaged,
    resourcesPath,
    appPath,
    getBinaryPath,
    supervisor,
    profiles,
    tunAutoRestore,
    notify,
  } = opts

  const helperExec = (cmd: string) => execAsync(cmd)
  const helperElevate = createHelperElevate({
    platform: process.platform,
    exec: helperExec,
  })

  const tunPaths = resolveHelperPaths()
  const tunStatePath = join(userData, 'tun-state.json')
  const helperSecretPath = join(userData, 'helper-secret.txt')
  const helperSecret = existsSync(helperSecretPath)
    ? readFileSync(helperSecretPath, 'utf8').trim()
    : (() => {
        const secret = makeToken()
        try {
          writeFileSync(helperSecretPath, secret, 'utf8')
        } catch {
          /* best-effort; a failed persist just re-mints next launch */
        }
        return secret
      })()

  const helperInstaller = createHelperInstaller({
    platform: process.platform,
    exec: helperExec,
    elevate: helperElevate,
    paths: {
      label: HELPER_LABEL,
      serviceName: HELPER_SERVICE_NAME,
      secretPath: tunPaths.secretFile,
    },
  })

  let teardownRef: ReturnType<typeof createTunRuntime>['teardown'] | null = null
  const tunRuntime = createTunRuntime({
    installer: helperInstaller,
    connectClient: (onDisconnect) =>
      createHelperClient({
        socketPath: tunPaths.socketPath,
        secret: helperSecret,
        onDisconnect,
      }),
    supervisor,
    setSection: createTunConfigWriter({
      withManagedConfig: supervisor.withManagedConfig,
      routeExclusions: opts.routeExclusions,
      validate: (path) => supervisor.validate(path),
      profiles,
      activeConfigPath,
    }),
    precheck: async () => {
      if (!(await profiles.getActiveId())) {
        throw new TunPreconditionError('tun: no active profile to edit')
      }
    },
    kernelOptions: (): HelperKernelStartOptions => ({
      binaryPath: getBinaryPath(),
      homeDir,
      configPath: activeConfigPath,
    }),
    installOptions: (): HelperInstallOptions => ({
      electronBin: process.execPath,
      helperEntry: resolveHelperEntry({
        isPackaged,
        resourcesPath,
        appPath,
      }),
      socketPath: tunPaths.socketPath,
      secret: helperSecret,
    }),
    persist: async (state) => {
      try {
        writeFileSync(tunStatePath, JSON.stringify(state), 'utf8')
      } catch (err) {
        notify('Failed to persist TUN state', err)
      }
    },
    logError: (err) => notify('TUN network recovery failed', err),
    onHelperDisconnect: () => {
      notify(
        'TUN helper disconnected',
        'Recovering the network — routing falls back to the sidecar.',
      )
      void teardownRef?.recoverNetwork()
    },
  })
  teardownRef = tunRuntime.teardown

  const tunRestoreStack = readPersistedTunRestoreStack(
    tunStatePath,
    tunAutoRestore,
    notify,
  )

  return {
    helperInstaller,
    tunRuntime,
    tunRestoreStack,
  }
}
