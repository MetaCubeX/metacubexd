import type {
  DesktopHotkeysBridge,
  DesktopHotkeysPayload,
  DesktopSettingsBridge,
  DesktopShellSettingsPayload,
  DesktopWindowControlsBridge,
} from '~/types/global'

export type DesktopWindowControls = DesktopWindowControlsBridge
export type DesktopShellSettings = DesktopShellSettingsPayload
export type {
  DesktopHotkeysBridge,
  DesktopHotkeysPayload,
  DesktopSettingsBridge,
}

const NOOP_CONTROLS: DesktopWindowControls = {
  minimize: () => {},
  toggleMaximize: () => {},
  close: () => {},
  isMaximized: () => Promise.resolve(false),
  onMaximizeChange: () => () => {},
}

/**
 * Detect the Electron desktop shell and expose its window-control bridge.
 */
export function useDesktop() {
  const bridge = typeof window !== 'undefined' ? window.metacubexd : undefined

  const isDesktop = bridge?.isDesktop === true
  const platform = bridge?.platform ?? null
  const isMac = platform === 'darwin'

  const windowControls: DesktopWindowControls = {
    ...NOOP_CONTROLS,
    ...(bridge?.window ?? {}),
  }

  const settings = bridge?.settings ?? null
  const hotkeys = bridge?.hotkeys ?? null

  return { isDesktop, platform, isMac, windowControls, settings, hotkeys }
}
