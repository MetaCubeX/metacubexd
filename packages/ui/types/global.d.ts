export interface DesktopWindowControlsBridge {
  minimize: () => void
  toggleMaximize: () => void
  close: () => void
  isMaximized: () => Promise<boolean>
  onMaximizeChange: (cb: (maximized: boolean) => void) => () => void
}

export interface DesktopShellSettingsPayload {
  silentUpdateCheck: boolean
  tunAutoRestore: boolean
  tunRouteExclusions?: Record<string, boolean>
  showTraySpeed: boolean
}

export interface DesktopSettingsBridge {
  get: () => Promise<DesktopShellSettingsPayload>
  set: (
    patch: Partial<DesktopShellSettingsPayload>,
  ) => Promise<DesktopShellSettingsPayload>
}

export interface DesktopHotkeysPayload {
  bindings: Record<string, string>
  defaults: Record<string, string>
  failed: { action: string; accelerator: string }[]
}

export interface DesktopHotkeysBridge {
  get: () => Promise<DesktopHotkeysPayload>
  set: (bindings: Record<string, string>) => Promise<DesktopHotkeysPayload>
}

export interface MetacubexdBridge {
  isDesktop?: boolean
  platform?: string
  githubToken?: string
  endpoint?: { url: string; secret: string }
  control?: { base: string; token?: string }
  window?: Partial<DesktopWindowControlsBridge>
  settings?: DesktopSettingsBridge
  hotkeys?: DesktopHotkeysBridge
  onBackendInvalidate?: (
    cb: (payload: { reason?: string }) => void,
  ) => () => void
}

export interface MetacubexdRuntimeConfig {
  defaultBackendURL?: string
  controlToken?: string
  githubToken?: string
}

declare global {
  interface Window {
    metacubexd?: MetacubexdBridge
    __METACUBEXD_CONFIG__?: MetacubexdRuntimeConfig
  }
}
