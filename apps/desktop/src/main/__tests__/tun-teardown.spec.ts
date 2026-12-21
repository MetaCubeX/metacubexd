import type { TunController } from '@metacubexd/agent/types'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { createTunController } from '../tun-controller'
import { createTunTeardown } from '../tun-teardown'
import { readPersistedTunRestoreStack } from '../tun-wiring'

/**
 * Build a fake TunController whose status()/disable() are recording stubs. None
 * of these touch the real OS: no elevation, no TUN device, no privileged spawn.
 * The default is sidecar mode; override `status` to report tun.
 */
function fakeTunController(
  overrides: Partial<TunController> = {},
): TunController {
  return {
    enable: vi.fn(async () => {}),
    disable: vi.fn(async () => {}),
    status: vi.fn(async () => ({ enabled: false, mode: 'sidecar' as const })),
    ...overrides,
  }
}

describe('createTunTeardown', () => {
  it('tears down on quit but keeps the previous stack for opt-in restore', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mcxd-tun-quit-'))
    const file = join(dir, 'tun-state.json')
    const removeTun = vi.fn(async () => {})
    const startSidecar = vi.fn(async () => {})
    const controller = createTunController({
      stopKernel: async () => {},
      injectTun: async () => {},
      startPrivileged: async () => {},
      removeTun,
      startSidecar,
      persist: (state) => writeFile(file, JSON.stringify(state)),
    })
    const teardown = createTunTeardown({ tunController: controller })
    const notify = vi.fn()
    try {
      await controller.enable({ stack: 'gvisor' })
      await teardown.recoverNetwork('quit')
      expect(removeTun).toHaveBeenCalledOnce()
      expect(startSidecar).toHaveBeenCalledOnce()
      expect((await controller.status()).mode).toBe('sidecar')
      expect(readPersistedTunRestoreStack(file, true, notify)).toBe('gvisor')
      expect(readPersistedTunRestoreStack(file, false, notify)).toBeNull()

      // Network recovery must still clear the saved intent.
      await controller.enable({ stack: 'mixed' })
      await teardown.recoverNetwork()
      expect(readPersistedTunRestoreStack(file, true, notify)).toBeNull()
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  describe('recoverNetwork()', () => {
    it('disables the controller when status reports tun mode', async () => {
      const tunController = fakeTunController({
        status: vi.fn(async () => ({
          enabled: true,
          mode: 'tun' as const,
          stack: 'gvisor',
        })),
      })
      const teardown = createTunTeardown({ tunController })

      await teardown.recoverNetwork()

      expect(tunController.status).toHaveBeenCalledTimes(1)
      expect(tunController.disable).toHaveBeenCalledTimes(1)
    })

    it('does nothing when status reports sidecar mode', async () => {
      const tunController = fakeTunController()
      const teardown = createTunTeardown({ tunController })

      await teardown.recoverNetwork()

      expect(tunController.status).toHaveBeenCalledTimes(1)
      expect(tunController.disable).not.toHaveBeenCalled()
    })

    it('logs a throwing disable() and does not propagate', async () => {
      const err = new Error('helper disconnect failed')
      const tunController = fakeTunController({
        status: vi.fn(async () => ({
          enabled: true,
          mode: 'tun' as const,
          stack: 'gvisor',
        })),
        disable: vi.fn(async () => {
          throw err
        }),
      })
      const logError = vi.fn()
      const teardown = createTunTeardown({ tunController, logError })

      // never throws out of recoverNetwork (anti-lockout: quit/crash must not be
      // blocked by a teardown failure)
      await expect(teardown.recoverNetwork()).resolves.toBeUndefined()

      // but the error IS surfaced to the logger (not silently swallowed)
      expect(logError).toHaveBeenCalledTimes(1)
      expect(logError).toHaveBeenCalledWith(err)
    })

    it('logs a throwing status() and does not propagate', async () => {
      const err = new Error('status read failed')
      const tunController = fakeTunController({
        status: vi.fn(async () => {
          throw err
        }),
      })
      const logError = vi.fn()
      const teardown = createTunTeardown({ tunController, logError })

      await expect(teardown.recoverNetwork()).resolves.toBeUndefined()

      expect(logError).toHaveBeenCalledTimes(1)
      expect(logError).toHaveBeenCalledWith(err)
      expect(tunController.disable).not.toHaveBeenCalled()
    })

    it('works without a logError dep (defaults to console.error)', async () => {
      const tunController = fakeTunController({
        status: vi.fn(async () => ({
          enabled: true,
          mode: 'tun' as const,
          stack: 'gvisor',
        })),
        disable: vi.fn(async () => {
          throw new Error('boom')
        }),
      })
      const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
      const teardown = createTunTeardown({ tunController })

      await expect(teardown.recoverNetwork()).resolves.toBeUndefined()

      expect(spy).toHaveBeenCalledTimes(1)
      spy.mockRestore()
    })
  })
})
