import type {
  KernelState,
  MihomoSupervisor,
  ProfileStore,
} from '@metacubexd/agent/types'
import type { DesktopTunController } from '../tun-controller'
import { describe, expect, it, vi } from 'vitest'
import {
  createDesktopKernelControl,
  createDesktopKernelFacade,
} from '../kernel-facade'

function makeHarness(tunMode = false) {
  let inTun = tunMode
  const state: KernelState = {
    status: inTun ? 'stopped' : 'running',
    externalController: '127.0.0.1:9090',
    secret: 's',
    version: '1.19.27',
  }
  const supervisor = {
    getState: vi.fn(() => state),
    start: vi.fn(async () => state),
    stop: vi.fn(async () => state),
    restart: vi.fn(async () => state),
    validate: vi.fn(async () => ({ valid: true, message: '' })),
  } as unknown as MihomoSupervisor

  const profiles = {
    getActiveId: vi.fn(async () => 'old-id'),
    setActive: vi.fn(async () => {}),
    rollback: vi.fn(async () => true),
  } as unknown as ProfileStore

  const tunController = {
    enable: vi.fn(async () => {
      inTun = true
    }),
    disable: vi.fn(async () => {
      inTun = false
    }),
    restart: vi.fn(async () => {}),
    status: vi.fn(async () => ({
      enabled: inTun,
      mode: inTun ? ('tun' as const) : ('sidecar' as const),
    })),
  } as unknown as DesktopTunController

  const facade = createDesktopKernelFacade({
    supervisor,
    profiles,
    tunController,
    isTunMode: () => inTun,
    activeConfigPath: '/tmp/active.yaml',
  })

  return { facade, supervisor, profiles, tunController }
}

describe('createDesktopKernelFacade', () => {
  it('uses the helper for the dashboard without leaking stale sidecar state', async () => {
    const { facade, supervisor, tunController } = makeHarness(true)
    const sidecar = supervisor.getState()
    const control = createDesktopKernelControl(supervisor, facade, {
      isTunMode: () => true,
      onStateChange: vi.fn(),
      getHelperState: async () => ({ status: 'running', startedAt: 123 }),
    })
    Object.assign(sidecar, { pid: 99, lastExitCode: 1, lastError: 'old' })
    const expected = {
      status: 'running',
      startedAt: 123,
      version: sidecar.version,
      secret: sidecar.secret,
      externalController: sidecar.externalController,
    }
    expect(await control.getState()).toEqual(expected)
    expect(await control.start()).toEqual(expected)
    expect(tunController.restart).not.toHaveBeenCalled()
    expect(await control.restart()).toEqual(expected)
    expect(tunController.restart).toHaveBeenCalledOnce()
    expect(supervisor.start).not.toHaveBeenCalled()
    expect(supervisor.restart).not.toHaveBeenCalled()
  })

  it('keeps the original sidecar states outside TUN', async () => {
    const { facade, supervisor } = makeHarness()
    const control = createDesktopKernelControl(supervisor, facade, {
      isTunMode: () => false,
      onStateChange: vi.fn(),
      getHelperState: async () => null,
    })
    expect(await control.getState()).toEqual(supervisor.getState())
    await control.restart()
    expect(supervisor.restart).toHaveBeenCalledOnce()
  })

  it('reports running in tray state while TUN owns the kernel', () => {
    const { facade } = makeHarness(true)
    expect(facade.getTrayState()).toEqual({
      status: 'running',
      version: '1.19.27',
    })
  })

  it('routes start/stop/restart through tunController when in TUN mode', async () => {
    const { facade, supervisor, tunController } = makeHarness(true)
    await facade.start()
    expect(tunController.restart).toHaveBeenCalledTimes(1)
    expect(supervisor.start).not.toHaveBeenCalled()

    await facade.restart()
    expect(tunController.restart).toHaveBeenCalledTimes(2)
    expect(supervisor.restart).not.toHaveBeenCalled()

    await facade.stop()
    expect(tunController.disable).toHaveBeenCalledTimes(1)
    expect(supervisor.stop).toHaveBeenCalledTimes(1)
  })

  it('validates before restarting and rolls back to previous profile on invalid config', async () => {
    const { facade, supervisor, profiles, tunController } = makeHarness(true)
    vi.mocked(supervisor.validate).mockResolvedValueOnce({
      valid: false,
      message: 'syntax error',
    })

    await expect(facade.activateProfile('new-id')).rejects.toThrow(
      'syntax error',
    )
    expect(profiles.setActive).toHaveBeenCalledWith('new-id')
    expect(profiles.setActive).toHaveBeenCalledWith('old-id')
    expect(tunController.restart).not.toHaveBeenCalled()
  })

  it('restarts via tunController after validating an activated profile', async () => {
    const { facade, supervisor, profiles, tunController } = makeHarness(true)
    await facade.activateProfile('new-id')
    expect(profiles.setActive).toHaveBeenCalledWith('new-id')
    expect(supervisor.validate).toHaveBeenCalledWith('/tmp/active.yaml')
    expect(tunController.restart).toHaveBeenCalledTimes(1)
    expect(supervisor.restart).not.toHaveBeenCalled()
  })
})
