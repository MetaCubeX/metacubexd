import type { FsLike } from './paths'
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { BrowserWindow, nativeImage, shell } from 'electron'
import { applyWindowSecurity } from './window-security'
import {
  DEFAULT_WINDOW_BOUNDS,
  loadWindowState,
  MIN_WINDOW_BOUNDS,
  saveWindowState,
} from './window-state'

export interface WindowManagerOptions {
  mainDir: string
  userData: string
  appPath: string
  isPackaged: boolean
  fs: FsLike
  getRendererUrl: () => string | null
  isQuitting: () => boolean
  notify: (title: string, detail: unknown) => void
}

export interface DesktopWindowManager {
  getWindow: () => BrowserWindow | null
  devAppIcon: () => Electron.NativeImage | null
  createWindow: () => void
  focusWindow: () => void
  toggleWindowVisibility: () => void
  notifyBackendInvalidate: (reason?: string) => void
  dispose: () => void
}

export function resolvePreloadPath(mainDir: string): string {
  return join(mainDir, '..', 'preload', 'index.mjs')
}

export function createWindowManager(
  opts: WindowManagerOptions,
): DesktopWindowManager {
  const {
    mainDir,
    userData,
    appPath,
    isPackaged,
    fs,
    getRendererUrl,
    isQuitting,
    notify,
  } = opts

  let win: BrowserWindow | null = null
  let saveWindowTimer: ReturnType<typeof setTimeout> | null = null

  function windowStatePath(): string {
    return join(userData, 'window-state.json')
  }

  function devAppIcon(): Electron.NativeImage | null {
    if (isPackaged) return null
    const img = nativeImage.createFromPath(join(appPath, 'build', 'icon.png'))
    return img.isEmpty() ? null : img
  }

  function showCloseTipOnce(): void {
    const marker = join(userData, 'close-tip-shown')
    if (existsSync(marker)) return
    try {
      writeFileSync(marker, '1', 'utf8')
    } catch {
      /* best-effort; worst case the tip shows again next time */
    }
    const where = process.platform === 'darwin' ? 'menu bar' : 'tray'
    notify(
      'MetaCubeXD is still running',
      `The window was closed; the proxy keeps running in the ${where}. Quit from the ${where} menu.`,
    )
  }

  function notifyBackendInvalidate(reason?: string): void {
    if (!win || win.isDestroyed()) return
    win.webContents.send('backend:invalidate', reason ? { reason } : {})
  }

  function persistWindowBounds(immediate = false): void {
    if (!win || win.isDestroyed()) return
    const bounds = {
      ...win.getNormalBounds(),
      ...(win.isMaximized() ? { maximized: true } : {}),
      ...(win.webContents.getZoomLevel() !== 0
        ? { zoomLevel: win.webContents.getZoomLevel() }
        : {}),
    }
    const write = (): void => {
      try {
        saveWindowState(fs, windowStatePath(), bounds)
      } catch {
        /* best-effort geometry persistence */
      }
    }
    if (immediate) {
      if (saveWindowTimer) {
        clearTimeout(saveWindowTimer)
        saveWindowTimer = null
      }
      write()
      return
    }
    if (saveWindowTimer) clearTimeout(saveWindowTimer)
    saveWindowTimer = setTimeout(() => {
      saveWindowTimer = null
      write()
    }, 300)
  }

  function createWindow(): void {
    const devIcon = devAppIcon()
    const bounds = loadWindowState(fs, windowStatePath(), DEFAULT_WINDOW_BOUNDS)
    const titleBarOptions: Electron.BrowserWindowConstructorOptions =
      process.platform === 'darwin'
        ? { titleBarStyle: 'hidden', trafficLightPosition: { x: 12, y: 9 } }
        : { frame: false }

    win = new BrowserWindow({
      width: bounds.width,
      height: bounds.height,
      minWidth: MIN_WINDOW_BOUNDS.width,
      minHeight: MIN_WINDOW_BOUNDS.height,
      ...(bounds.x !== undefined && bounds.y !== undefined
        ? { x: bounds.x, y: bounds.y }
        : {}),
      show: false,
      backgroundColor: '#11181f',
      ...titleBarOptions,
      ...(devIcon ? { icon: devIcon } : {}),
      webPreferences: {
        preload: resolvePreloadPath(mainDir),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
      },
    })

    const rendererUrl = getRendererUrl()
    if (rendererUrl) {
      applyWindowSecurity({
        webContents: win.webContents,
        allowedOrigin: new URL(rendererUrl).origin,
        openExternal: (url) => void shell.openExternal(url),
        setPermissionRequestHandler: (handler) =>
          win?.webContents.session.setPermissionRequestHandler(handler),
      })
    }

    const sendMaximizeState = () =>
      win?.webContents.send('window:maximize-changed', win.isMaximized())
    win.on('maximize', sendMaximizeState)
    win.on('unmaximize', sendMaximizeState)
    win.once('ready-to-show', () => {
      if (bounds.maximized) win?.maximize()
      win?.show()
    })
    if (bounds.zoomLevel !== undefined) {
      const zoom = bounds.zoomLevel
      win.webContents.once('did-finish-load', () => {
        win?.webContents.setZoomLevel(zoom)
      })
    }
    win.on('resize', () => persistWindowBounds())
    win.on('move', () => persistWindowBounds())
    win.on('close', (event) => {
      persistWindowBounds(true)
      if (win?.isFullScreen()) {
        event.preventDefault()
        win.once('leave-full-screen', () => {
          if (!win || win.isDestroyed()) return
          win.close()
        })
        win.setFullScreen(false)
        return
      }
      if (!isQuitting()) showCloseTipOnce()
    })
    win.on('closed', () => {
      win = null
    })
    void win.loadURL(rendererUrl ?? 'about:blank')
  }

  function focusWindow(): void {
    if (!win || win.isDestroyed()) {
      createWindow()
      return
    }
    if (win.isMinimized()) win.restore()
    win.show()
    win.focus()
    notifyBackendInvalidate('show')
  }

  function toggleWindowVisibility(): void {
    if (win && !win.isDestroyed() && win.isVisible() && !win.isMinimized()) {
      win.close()
    } else {
      focusWindow()
    }
  }

  function dispose(): void {
    if (saveWindowTimer) {
      clearTimeout(saveWindowTimer)
      saveWindowTimer = null
    }
  }

  return {
    getWindow: () => win,
    devAppIcon,
    createWindow,
    focusWindow,
    toggleWindowVisibility,
    notifyBackendInvalidate,
    dispose,
  }
}
