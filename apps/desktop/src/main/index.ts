import type {
  KernelManager,
  SystemProxyController,
  TunController,
} from '@metacubexd/agent/types'
import type { Tray } from 'electron'
import type { ControlServer } from './control-server'
import type { FailedHotkey } from './hotkeys'
import type { DesktopKernelFacade } from './kernel-facade'
import type { FsLike } from './paths'
import type { DesktopWindowManager } from './window-manager'
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createAgent } from '@metacubexd/agent'
import {
  app,
  clipboard,
  dialog,
  globalShortcut,
  ipcMain,
  Menu,
  Notification,
  shell,
} from 'electron'
import { buildAppMenu } from './app-menu'
import { resolveMihomoBinary } from './binary-path'
import { resolveBootPorts } from './boot-ports'
import { getProxyMode, nextProxyMode, setProxyMode } from './clash-config'
import { runShutdownCleanup } from './cleanup'
import { startControlServer, stopControlServer } from './control-server'
import { createDeepLinkHandler } from './deep-link-handler'
import { registerDesktopIpc } from './desktop-ipc'
import {
  DEFAULT_DESKTOP_SETTINGS,
  loadDesktopSettings,
  mergeDesktopSettings,
  saveDesktopSettings,
} from './desktop-settings'
import { pickFreePorts } from './free-port'
import {
  DEFAULT_HOTKEYS,
  loadHotkeyBindings,
  registerHotkeys,
  sanitizeHotkeyBindings,
  saveHotkeyBindings,
} from './hotkeys'
import { createDesktopKernelFacade } from './kernel-facade'
import { createKernelManager } from './kernel-manager'
import { createLogFileSink } from './log-file'
import { createLoginItemController } from './login-item'
import { createKernelCrashWatcher, createNotifier } from './notifier'
import { bootstrapDataDir } from './paths'
import { createDesktopProfileScheduler } from './profile-scheduler'
import { buildProxyEnvCommand } from './proxy-env'
import { makeToken } from './secrets'
import { createShutdownOrchestrator } from './shutdown-orchestrator'
import { runSilentUpdateCheck } from './silent-update'
import { shouldStartHidden } from './startup'
import { createDesktopSystemProxy } from './sysproxy-service'
import { createTrafficPoller, formatTraySpeed } from './traffic-poller'
import { createTray, trayIconPath } from './tray'
import { createTunRefresh } from './tun-refresh'
import { createDesktopTunWiring } from './tun-wiring'
import { checkForUpdates } from './update-check'
import { registerWindowControls } from './window-controls'
import { createWindowManager } from './window-manager'

const mainDir = fileURLToPath(new URL('.', import.meta.url))

const fsAdapter: FsLike = {
  existsSync,
  mkdirSync: (p) => void mkdirSync(p, { recursive: true }),
  readFileSync: (p) => readFileSync(p, 'utf8'),
  writeFileSync: (p, data) => writeFileSync(p, data, 'utf8'),
}

const logFsAdapter = {
  existsSync,
  mkdirSync: (p: string) => void mkdirSync(p, { recursive: true }),
  appendFileSync: (p: string, data: string) => appendFileSync(p, data, 'utf8'),
  statSize: (p: string) => statSync(p).size,
  renameSync,
  unlinkSync,
}

interface AppContext {
  agent: ReturnType<typeof createAgent>
  kernelFacade: DesktopKernelFacade
  controlServer: ControlServer
  profileScheduler: ReturnType<typeof createDesktopProfileScheduler>
  systemProxy: SystemProxyController
  sysproxyGuard: ReturnType<typeof createDesktopSystemProxy>['guard']
  tunController: TunController
  tunTeardown: ReturnType<
    typeof createDesktopTunWiring
  >['tunRuntime']['teardown']
  trafficPoller: ReturnType<typeof createTrafficPoller>
  rendererUrl: string
  desktopSettingsPath: string
}

let ctx: AppContext | null = null
let tray: Tray | null = null
let windowManager: DesktopWindowManager | null = null
let appLog: ReturnType<typeof createLogFileSink> | null = null
let desktopSettings = { ...DEFAULT_DESKTOP_SETTINGS }
let lastSpeedLine: string | null = null
let silentUpdateTimer: ReturnType<typeof setTimeout> | null = null
let isQuitting = false

function defaultConfigSource(): string {
  return app.isPackaged
    ? join(process.resourcesPath, 'default-config.yaml')
    : join(app.getAppPath(), 'resources', 'default-config.yaml')
}

const notifier = createNotifier({
  Notification,
  onClick: () => windowManager?.focusWindow(),
})

function notify(title: string, body: unknown): void {
  const text = body instanceof Error ? body.message : String(body)
  appLog?.write(`${title}: ${text}`, 'notify')
  if (!Notification.isSupported()) return
  notifier.notify(title, text)
}

const deepLinks = createDeepLinkHandler({
  getTarget: () =>
    ctx
      ? {
          profiles: ctx.agent.profiles,
          activateProfile: (id) => ctx!.kernelFacade.activateProfile(id),
        }
      : null,
  focusWindow: () => windowManager?.focusWindow(),
  notify,
  notifyInvalidate: (reason) => windowManager?.notifyBackendInvalidate(reason),
})

function runKernelAction(
  label: string,
  action: (() => Promise<void>) | undefined,
): void {
  if (!action) return
  void action().catch((err) => notify(label, err))
}

async function boot(): Promise<AppContext> {
  const userData = app.getPath('userData')
  const paths = bootstrapDataDir(userData, defaultConfigSource(), fsAdapter)

  const desktopSettingsPath = join(userData, 'desktop-settings.json')
  desktopSettings = loadDesktopSettings(desktopSettingsPath, fsAdapter)

  const overridePath = join(userData, 'mihomo-bin-override.txt')
  const userOverride = existsSync(overridePath)
    ? readFileSync(overridePath, 'utf8').trim()
    : undefined
  let currentBinaryPath = resolveMihomoBinary({
    platform: process.platform,
    isPackaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
    appPath: app.getAppPath(),
    userOverride,
  })
  if (process.platform !== 'win32' && existsSync(currentBinaryPath)) {
    try {
      chmodSync(currentBinaryPath, 0o755)
    } catch {
      /* best-effort; agent also chmods on first spawn */
    }
  }

  const { controlPort, clashPort, mixedPort } = resolveBootPorts(
    await pickFreePorts(3),
  )
  const controlToken = makeToken()
  const clashSecret = makeToken()

  const { systemProxy, guard: sysproxyGuard } = createDesktopSystemProxy({
    userData,
    mixedPort,
    fs: fsAdapter,
    notify,
  })

  // Stable delegates passed into createAgent so capability-gated routes register
  // up front and resolve to the real implementations once agent exists.
  let realKernelManager: KernelManager | null = null
  const kernelManagerDelegate: KernelManager = {
    listVersions: () => {
      if (!realKernelManager) throw new Error('kernel manager not ready')
      return realKernelManager.listVersions()
    },
    switch: (version) => {
      if (!realKernelManager) throw new Error('kernel manager not ready')
      return realKernelManager.switch(version)
    },
  }

  let realTunController: TunController | null = null
  const tunControllerDelegate: TunController = {
    enable: (o) => {
      if (!realTunController) throw new Error('tun controller not ready')
      return realTunController.enable(o)
    },
    disable: () => {
      if (!realTunController) throw new Error('tun controller not ready')
      return realTunController.disable()
    },
    status: () => {
      if (!realTunController) throw new Error('tun controller not ready')
      return realTunController.status()
    },
    uninstall: () => {
      if (!realTunController?.uninstall)
        throw new Error('tun controller not ready')
      return realTunController.uninstall()
    },
  }

  const agent = createAgent({
    binaryPath: currentBinaryPath,
    homeDir: paths.homeDir,
    activeConfigPath: paths.activeConfigPath,
    profilesDir: paths.profilesDir,
    agentToken: controlToken,
    externalController: `127.0.0.1:${clashPort}`,
    secret: clashSecret,
    mixedPort,
    systemProxy,
    kernelManager: kernelManagerDelegate,
    tunController: tunControllerDelegate,
  })

  const { helperInstaller, tunRuntime, tunRestoreStack } =
    createDesktopTunWiring({
      userData,
      homeDir: paths.homeDir,
      activeConfigPath: paths.activeConfigPath,
      isPackaged: app.isPackaged,
      resourcesPath: process.resourcesPath,
      appPath: app.getAppPath(),
      getBinaryPath: () => currentBinaryPath,
      supervisor: agent.supervisor,
      profiles: agent.profiles,
      tunAutoRestore: desktopSettings.tunAutoRestore,
      routeExclusions: (id) => desktopSettings.tunRouteExclusions?.[id],
      notify,
    })
  realTunController = tunRuntime.controller

  const kernelFacade = createDesktopKernelFacade({
    supervisor: agent.supervisor,
    profiles: agent.profiles,
    tunRuntime,
    activeConfigPath: paths.activeConfigPath,
  })

  tunControllerDelegate.kernel = kernelFacade

  realKernelManager = createKernelManager({
    supervisor: agent.supervisor,
    os: process.platform,
    arch: process.arch,
    kernelsDir: join(userData, 'kernels'),
    overridePath,
    githubToken: process.env.GITHUB_TOKEN,
    onBinarySwitched: (binPath) => {
      currentBinaryPath = binPath
    },
    restartKernel: () => kernelFacade.restart(),
  })

  const crashWatcher = createKernelCrashWatcher(notify)
  agent.supervisor.on('state', (state) => {
    if (tunRuntime.isTunMode()) return
    crashWatcher(state)
  })

  const logsDir = join(userData, 'logs')
  const kernelLog = createLogFileSink({
    dir: logsDir,
    fileName: 'kernel.log',
    fs: logFsAdapter,
  })
  appLog = createLogFileSink({
    dir: logsDir,
    fileName: 'app.log',
    fs: logFsAdapter,
  })
  agent.supervisor.on('log', (l) => kernelLog.write(l.line, l.stream))

  const profileScheduler = createDesktopProfileScheduler({
    profiles: agent.profiles,
    supervisor: agent.supervisor,
    tunController: tunRuntime.controller,
    applyTun:
      process.platform === 'darwin'
        ? createTunRefresh({
            supervisor: agent.supervisor,
            profiles: agent.profiles,
            getHelperState: tunRuntime.getHelperState,
            activeConfigPath: paths.activeConfigPath,
            homeDir: paths.homeDir,
            mixedPort,
            routeExclusions: (id) => desktopSettings.tunRouteExclusions?.[id],
          })
        : undefined,
    homeDir: paths.homeDir,
    notify,
  })
  profileScheduler.start()

  const rendererDevUrl =
    !app.isPackaged && process.env.MCXD_RENDERER_DEV_URL
      ? process.env.MCXD_RENDERER_DEV_URL
      : null
  const rendererDir = join(mainDir, '..', '..', 'renderer')
  const controlServer = await startControlServer(
    agent.router,
    controlPort,
    rendererDir,
    !!rendererDevUrl,
  )
  const rendererUrl = rendererDevUrl ?? `http://127.0.0.1:${controlPort}/`

  process.env.MCXD_CONTROL_BASE = `http://127.0.0.1:${controlPort}/api/control`
  process.env.MCXD_CONTROL_TOKEN = controlToken
  process.env.MCXD_CLASH_URL = `http://127.0.0.1:${clashPort}`
  process.env.MCXD_CLASH_SECRET = clashSecret
  process.env.MCXD_MIXED_PORT = String(mixedPort)

  const trafficPoller = createTrafficPoller({
    endpoint: { url: `http://127.0.0.1:${clashPort}`, secret: clashSecret },
    onSample: (sample) => {
      lastSpeedLine = formatTraySpeed(sample)
      if (process.platform === 'darwin') {
        tray?.setTitle(lastSpeedLine, { fontType: 'monospacedDigit' })
      }
    },
  })
  if (desktopSettings.showTraySpeed) trafficPoller.start()

  void agent.supervisor
    .start()
    .then(async () => {
      try {
        if (await systemProxy.isEnabled()) await systemProxy.enable()
      } catch (err) {
        notify('System proxy failed to resume', err)
      }
      if (tunRestoreStack !== null) {
        try {
          if (await helperInstaller.isInstalled()) {
            await tunRuntime.controller.enable({ stack: tunRestoreStack })
            notify(
              'TUN mode restored',
              'Routing all traffic through TUN again.',
            )
          } else {
            notify(
              'TUN mode was active',
              'Re-enable TUN from the dashboard to resume routing all traffic.',
            )
          }
        } catch (err) {
          notify('TUN auto-restore failed', err)
        }
      }
    })
    .catch((err) => notify('Kernel failed to start', err))

  return {
    agent,
    kernelFacade,
    controlServer,
    profileScheduler,
    systemProxy,
    sysproxyGuard,
    tunController: tunControllerDelegate,
    tunTeardown: tunRuntime.teardown,
    trafficPoller,
    rendererUrl,
    desktopSettingsPath,
  }
}

async function shutdownKernel(): Promise<void> {
  if (silentUpdateTimer) {
    clearTimeout(silentUpdateTimer)
    silentUpdateTimer = null
  }
  windowManager?.dispose()
  ctx?.profileScheduler.stop()
  ctx?.trafficPoller.stop()
  await Promise.race([
    ctx?.tunTeardown.recoverNetwork(isQuitting ? 'quit' : undefined) ??
      Promise.resolve(),
    new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 3000)
      timer.unref?.()
    }),
  ])
  ctx?.sysproxyGuard.stop()
  await runShutdownCleanup({
    systemProxy: ctx?.systemProxy,
    stopKernel: () => ctx?.agent.supervisor.stop() ?? Promise.resolve(),
    stopControlServer: () =>
      ctx ? stopControlServer(ctx.controlServer) : Promise.resolve(),
  })
}

async function toggleSystemProxy(): Promise<void> {
  if (!ctx) return
  try {
    if (await ctx.systemProxy.isEnabled()) {
      await ctx.systemProxy.disable()
    } else {
      await ctx.systemProxy.enable()
    }
  } catch (err) {
    notify('System proxy toggle failed', err)
  }
}

async function cycleProxyMode(): Promise<void> {
  const url = process.env.MCXD_CLASH_URL
  if (!url) return
  const endpoint = { url, secret: process.env.MCXD_CLASH_SECRET ?? '' }
  const next = nextProxyMode(await getProxyMode(fetch, endpoint))
  if (!(await setProxyMode(fetch, endpoint, next))) {
    notify('Proxy mode switch failed', 'the kernel did not accept the change')
    return
  }
  windowManager?.notifyBackendInvalidate('mode')
}

async function runUpdateCheck(): Promise<void> {
  try {
    const result = await checkForUpdates(fetch, app.getVersion(), {
      githubToken: process.env.GITHUB_TOKEN,
    })
    if (!result.hasUpdate) {
      notify(
        'Up to date',
        `MetaCubeXD ${result.current} is the latest version.`,
      )
      return
    }
    const opts: Electron.MessageBoxOptions = {
      type: 'info',
      message: `Update available: ${result.latest}`,
      detail: `You are running ${result.current}. Download the new version from GitHub Releases.`,
      buttons: ['Download', 'Later'],
      defaultId: 0,
      cancelId: 1,
    }
    const win = windowManager?.getWindow()
    const { response } =
      win && !win.isDestroyed()
        ? await dialog.showMessageBox(win, opts)
        : await dialog.showMessageBox(opts)
    if (response === 0) void shell.openExternal(result.releaseUrl)
  } catch (err) {
    notify('Update check failed', err)
  }
}

if (process.platform === 'win32') {
  app.setAppUserModelId('one.metacubex.desktop')
}

for (const scheme of ['clash', 'clashmeta']) {
  if (process.defaultApp && process.argv[1]) {
    app.setAsDefaultProtocolClient(scheme, process.execPath, [
      resolve(process.argv[1]),
    ])
  } else {
    app.setAsDefaultProtocolClient(scheme)
  }
}

app.on('open-url', (event, url) => {
  event.preventDefault()
  deepLinks.handleFromUrl(url)
})

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', (_event, argv) => {
    deepLinks.handleFromArgv(argv)
    windowManager?.focusWindow()
  })

  app.whenReady().then(async () => {
    windowManager = createWindowManager({
      mainDir,
      userData: app.getPath('userData'),
      appPath: app.getAppPath(),
      isPackaged: app.isPackaged,
      fs: fsAdapter,
      getRendererUrl: () => ctx?.rendererUrl ?? null,
      isQuitting: () => isQuitting,
      notify,
    })

    const devIcon = windowManager.devAppIcon()
    if (devIcon && process.platform === 'darwin') app.dock?.setIcon(devIcon)

    let booted: AppContext
    try {
      booted = await boot()
      ctx = booted
    } catch (err) {
      dialog.showErrorBox(
        'Failed to start MetaCubeXD',
        err instanceof Error ? err.message : String(err),
      )
      app.quit()
      return
    }

    const startHidden = shouldStartHidden(
      process.argv,
      app.getLoginItemSettings(),
    )
    if (!startHidden) windowManager.createWindow()

    registerWindowControls({
      ipcMain,
      getWindow: () => windowManager?.getWindow() ?? null,
    })

    app.setAboutPanelOptions({
      applicationName: 'MetaCubeXD',
      applicationVersion: app.getVersion(),
      website: 'https://github.com/MetaCubeX/metacubexd',
    })

    const loginItem = createLoginItemController({
      platform: process.platform,
      app,
      linux: {
        fs: {
          existsSync,
          mkdirSync: (p) => void mkdirSync(p, { recursive: true }),
          writeFileSync,
          unlinkSync,
        },
        autostartDir: join(
          process.env.XDG_CONFIG_HOME || join(app.getPath('home'), '.config'),
          'autostart',
        ),
        execPath: process.env.APPIMAGE ?? process.execPath,
        name: 'metacubexd',
      },
    })

    tray = createTray({
      showWindow: () => windowManager?.focusWindow(),
      startKernel: () =>
        runKernelAction('Kernel start failed', () =>
          booted.kernelFacade.start(),
        ),
      stopKernel: () =>
        runKernelAction('Kernel stop failed', () => booted.kernelFacade.stop()),
      restartKernel: () =>
        runKernelAction('Kernel restart failed', () =>
          booted.kernelFacade.restart(),
        ),
      quit: () => app.quit(),
      iconPath: trayIconPath(),
      clash: {
        url: process.env.MCXD_CLASH_URL ?? '',
        secret: process.env.MCXD_CLASH_SECRET ?? '',
      },
      systemProxy: booted.systemProxy,
      tun: {
        async status() {
          const tun = await booted.tunController.status()
          // Reuse the existing tray poll to surface exhausted helper recovery.
          if (tun.enabled && process.platform === 'darwin')
            await booted.kernelFacade.getState()
          return tun
        },
        enable: async () => {
          try {
            await booted.tunController.enable({ stack: 'mixed' })
          } catch (err) {
            notify('TUN enable failed', err)
            throw err
          }
        },
        disable: async () => {
          try {
            await booted.tunController.disable()
          } catch (err) {
            notify('TUN disable failed', err)
            throw err
          }
        },
      },
      getKernelState: () => booted.kernelFacade.getTrayState(),
      onKernelState: (cb: () => void) =>
        booted.agent.supervisor.on('state', () => cb()),
      profiles: {
        list: async () =>
          (await booted.agent.profiles.list()).map((p) => ({
            id: p.id,
            name: p.name,
          })),
        activeId: () => booted.agent.profiles.getActiveId(),
        activate: async (id: string) => {
          try {
            const metas = await booted.agent.profiles.list()
            await booted.kernelFacade.activateProfile(id)
            const name = metas.find((m) => m.id === id)?.name ?? id
            notify('Profile activated', `${name} is now active.`)
            windowManager?.notifyBackendInvalidate('profile')
          } catch (err) {
            notify('Profile switch failed', err)
            throw err
          }
        },
      },
      copyProxyCommand: () => {
        const port = Number(process.env.MCXD_MIXED_PORT)
        if (!Number.isFinite(port) || port <= 0) return
        const cmd = buildProxyEnvCommand(process.platform, '127.0.0.1', port)
        clipboard.writeText(cmd)
        notify('Proxy command copied', cmd)
      },
      loginItem,
      getSpeedLine: () => lastSpeedLine,
      onBackendInvalidate: () => windowManager?.notifyBackendInvalidate('mode'),
    })

    Menu.setApplicationMenu(
      Menu.buildFromTemplate(
        buildAppMenu({
          platform: process.platform,
          actions: {
            showWindow: () => windowManager?.focusWindow(),
            startKernel: () =>
              runKernelAction('Kernel start failed', () =>
                booted.kernelFacade.start(),
              ),
            stopKernel: () =>
              runKernelAction('Kernel stop failed', () =>
                booted.kernelFacade.stop(),
              ),
            restartKernel: () =>
              runKernelAction('Kernel restart failed', () =>
                booted.kernelFacade.restart(),
              ),
            openExternal: (url) => void shell.openExternal(url),
            openDataFolder: () => void shell.openPath(app.getPath('userData')),
            openLogsFolder: () => {
              const dir = join(app.getPath('userData'), 'logs')
              mkdirSync(dir, { recursive: true })
              void shell.openPath(dir)
            },
            showAbout: () => app.showAboutPanel(),
            checkForUpdates: () => void runUpdateCheck(),
          },
        }),
      ),
    )

    app.on('activate', () => windowManager?.focusWindow())

    const hotkeysPath = join(app.getPath('userData'), 'hotkeys.json')
    const hotkeyActions = {
      toggleSystemProxy: () => void toggleSystemProxy(),
      cycleProxyMode: () => void cycleProxyMode(),
      toggleWindow: () => windowManager?.toggleWindowVisibility(),
    }
    let hotkeyBindings = loadHotkeyBindings(hotkeysPath, fsAdapter)
    let hotkeyFailed: FailedHotkey[] = []
    const applyHotkeys = (bindings: typeof hotkeyBindings): void => {
      globalShortcut.unregisterAll()
      const result = registerHotkeys({
        globalShortcut,
        bindings,
        actions: hotkeyActions,
      })
      hotkeyBindings = bindings
      hotkeyFailed = result.failed
    }
    applyHotkeys(hotkeyBindings)
    if (hotkeyFailed.length > 0) {
      notify(
        'Some hotkeys failed to register',
        hotkeyFailed.map((f) => `${f.accelerator} (${f.action})`).join(', '),
      )
    }

    registerDesktopIpc({
      ipcMain,
      settings: {
        get: () => ({ tunRouteExclusions: {}, ...desktopSettings }),
        set: (patch) => {
          const next = mergeDesktopSettings(desktopSettings, patch)
          const speedToggled =
            next.showTraySpeed !== desktopSettings.showTraySpeed
          try {
            saveDesktopSettings(booted.desktopSettingsPath, fsAdapter, next)
          } catch (err) {
            notify('Failed to save desktop settings', err)
            if (next.tunRouteExclusions !== desktopSettings.tunRouteExclusions)
              throw new Error('Failed to save TUN route preferences')
          }
          desktopSettings = next
          if (speedToggled) {
            if (next.showTraySpeed) {
              booted.trafficPoller.start()
            } else {
              booted.trafficPoller.stop()
              lastSpeedLine = null
              if (process.platform === 'darwin') tray?.setTitle('')
            }
          }
          return { ...desktopSettings }
        },
      },
      hotkeys: {
        get: () => ({
          bindings: { ...hotkeyBindings },
          defaults: { ...DEFAULT_HOTKEYS },
          failed: [...hotkeyFailed],
        }),
        set: (patch) => {
          const bindings = sanitizeHotkeyBindings(patch)
          try {
            saveHotkeyBindings(hotkeysPath, fsAdapter, bindings)
          } catch (err) {
            notify('Failed to save hotkeys', err)
          }
          applyHotkeys(bindings)
          return {
            bindings: { ...hotkeyBindings },
            defaults: { ...DEFAULT_HOTKEYS },
            failed: [...hotkeyFailed],
          }
        },
      },
    })

    if (desktopSettings.silentUpdateCheck) {
      silentUpdateTimer = setTimeout(() => {
        silentUpdateTimer = null
        void runSilentUpdateCheck({
          check: () =>
            checkForUpdates(fetch, app.getVersion(), {
              githubToken: process.env.GITHUB_TOKEN,
            }),
          statePath: join(app.getPath('userData'), 'update-check-state.json'),
          fs: fsAdapter,
          notifyUpdate: (r) =>
            notify(
              'Update available',
              `MetaCubeXD ${r.latest} is out (you run ${r.current}). Download it from GitHub Releases.`,
            ),
        })
      }, 15_000)
      silentUpdateTimer.unref?.()
    }

    deepLinks.flushPending()
    deepLinks.handleFromArgv(process.argv)
  })

  const shutdown = createShutdownOrchestrator({
    shutdown: shutdownKernel,
    hardCapMs: 5000,
    onFinally: () => tray?.destroy(),
    onError: (err) => notify('Shutdown failed', err),
  })

  app.on('before-quit', (event) => {
    isQuitting = true
    if (shutdown.hasRun()) return
    event.preventDefault()
    void shutdown.runOnce().finally(() => app.quit())
  })

  const onSignal = (): void => {
    void shutdown.runOnce().finally(() => process.exit(0))
  }
  process.on('SIGINT', onSignal)
  process.on('SIGTERM', onSignal)
  process.on('SIGHUP', onSignal)

  process.on('uncaughtException', (err) => {
    appLog?.write(String(err.stack ?? err), 'uncaught')
    notify('Unexpected error', err)
    void shutdown.runOnce().finally(() => process.exit(1))
  })
  process.on('unhandledRejection', (reason) => {
    appLog?.write(
      reason instanceof Error ? String(reason.stack ?? reason) : String(reason),
      'unhandled-rejection',
    )
    notify('Unhandled rejection', reason)
  })

  app.on('will-quit', () => {
    globalShortcut.unregisterAll()
  })

  app.on('window-all-closed', () => {
    // Keep running in tray on all platforms (kernel stays supervised).
  })
}
