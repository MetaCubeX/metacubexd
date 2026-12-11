import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const browserWindowCtor = vi.fn()

vi.mock('electron', () => ({
  BrowserWindow: class MockBrowserWindow {
    webContents = {
      send: vi.fn(),
      once: vi.fn(),
      getZoomLevel: vi.fn(() => 0),
      setZoomLevel: vi.fn(),
      on: vi.fn(),
      setWindowOpenHandler: vi.fn(),
      session: { setPermissionRequestHandler: vi.fn() },
    }

    constructor(options: Record<string, unknown>) {
      browserWindowCtor(options)
    }

    on = vi.fn()
    once = vi.fn()
    isDestroyed = vi.fn(() => false)
    isMaximized = vi.fn(() => false)
    isFullScreen = vi.fn(() => false)
    isVisible = vi.fn(() => true)
    isMinimized = vi.fn(() => false)
    getNormalBounds = vi.fn(() => ({ x: 0, y: 0, width: 1200, height: 800 }))
    loadURL = vi.fn(() => Promise.resolve())
  },
  nativeImage: {
    createFromPath: vi.fn(() => ({ isEmpty: () => true })),
  },
  shell: {
    openExternal: vi.fn(),
  },
}))

const { createWindowManager, resolvePreloadPath } =
  await import('../window-manager')

describe('window-manager preload path (#2306)', () => {
  beforeEach(() => {
    browserWindowCtor.mockClear()
  })

  it('resolves the ESM preload bundle with the .mjs extension', () => {
    const mainDir = '/app/resources/app.asar/out/main'
    expect(resolvePreloadPath(mainDir)).toBe(
      join(mainDir, '..', 'preload', 'index.mjs'),
    )
  })

  it('configures BrowserWindow with the .mjs preload path and sandbox disabled', () => {
    const mainDir = '/app/resources/app.asar/out/main'
    const manager = createWindowManager({
      mainDir,
      userData: '/tmp/user-data',
      appPath: '/app',
      isPackaged: true,
      fs: {
        existsSync: () => false,
        mkdirSync: () => {},
        readFileSync: () => '',
        writeFileSync: () => {},
      },
      getRendererUrl: () => 'http://127.0.0.1:21000/',
      isQuitting: () => false,
      notify: vi.fn(),
    })

    manager.createWindow()

    expect(browserWindowCtor).toHaveBeenCalledOnce()
    expect(browserWindowCtor).toHaveBeenCalledWith(
      expect.objectContaining({
        webPreferences: expect.objectContaining({
          preload: join(mainDir, '..', 'preload', 'index.mjs'),
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: false,
        }),
      }),
    )
  })
})
