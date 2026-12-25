import type {
  KernelState,
  MihomoSupervisor,
  ProfileStore,
} from '@metacubexd/agent/types'
import type { DesktopTunController } from '../tun-controller'
import type { TunRuntime } from '../tun-runtime'
import { describe, expect, it, vi } from 'vitest'
import { createDesktopKernelFacade } from '../kernel-facade'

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
    setSection: vi.fn(),
    resetActive: vi.fn(),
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
    recover: (reset: () => Promise<void>) => reset(),
    status: vi.fn(async () => ({
      enabled: inTun,
      mode: inTun ? ('tun' as const) : ('sidecar' as const),
    })),
  } as unknown as DesktopTunController

  const getHelperState = vi.fn<TunRuntime['getHelperState']>(async () =>
    inTun ? { status: 'stopped' } : null,
  )
  const facade = createDesktopKernelFacade({
    supervisor,
    profiles,
    tunRuntime: {
      controller: tunController,
      isTunMode: () => inTun,
      getHelperState,
      onStateChange: vi.fn(),
    },
    activeConfigPath: '/tmp/active.yaml',
  })

  return { facade, supervisor, profiles, tunController, getHelperState }
}

describe('createDesktopKernelFacade', () => {
  it('uses the helper for the dashboard without leaking stale sidecar state', async () => {
    const { facade, supervisor, tunController, getHelperState } =
      makeHarness(true)
    const helper = { status: 'running', startedAt: 123 } as const
    getHelperState.mockResolvedValue(helper)
    const expected = { ...supervisor.getState(), ...helper }
    Object.assign(supervisor.getState(), {
      pid: 99,
      lastExitCode: 1,
      lastError: 'old',
    })
    expect(await facade.getState()).toEqual(expected)
    await facade.start()
    expect(tunController.restart).not.toHaveBeenCalled()
    expect(supervisor.start).not.toHaveBeenCalled()
  })

  it('removes saved TUN settings before reset, tolerating a missing active ID', async () => {
    const { facade, profiles } = makeHarness(true)
    await facade.recover()
    expect(profiles.setSection).toHaveBeenCalledWith('old-id', 'tun', null)
    expect(profiles.setSection).toHaveBeenCalledBefore(
      vi.mocked(profiles.resetActive),
    )
    vi.mocked(profiles.getActiveId).mockResolvedValue(undefined)
    await facade.recover()
    expect(profiles.setSection).toHaveBeenCalledOnce()
    expect(profiles.resetActive).toHaveBeenCalledTimes(2)
  })

  it('reports running in tray state while TUN owns the kernel', () => {
    const { facade } = makeHarness(true)
    expect(facade.getTrayState()).toEqual({
      status: 'running',
      version: '1.19.27',
    })
  })

  it('reflects a stopped helper and its subsequent recovery in the tray', async () => {
    const { facade, getHelperState } = makeHarness(true)
    await facade.getState()
    expect(facade.getTrayState().status).toBe('stopped')
    getHelperState.mockResolvedValueOnce({ status: 'running', startedAt: 123 })
    await facade.getState()
    expect(facade.getTrayState().status).toBe('running')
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
    expect(await facade.getState()).toEqual(supervisor.getState())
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
