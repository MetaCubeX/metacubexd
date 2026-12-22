import { afterEach, describe, expect, it, vi } from 'vitest'
import { updateDashboardServiceWorker } from '../dashboardUpdate'

class Worker extends EventTarget {
  state: ServiceWorkerState = 'installing'
  postMessage = vi.fn()

  changeState(state: ServiceWorkerState) {
    this.state = state
    this.dispatchEvent(new Event('statechange'))
  }
}

function register(worker?: Worker, waiting = false) {
  const registration = {
    update: vi.fn().mockResolvedValue(undefined),
    installing: waiting ? null : worker,
    waiting: waiting ? worker : null,
  }
  const getRegistration = vi.fn().mockResolvedValue(registration)
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: { getRegistration },
  })
  return { registration, getRegistration }
}

afterEach(() => {
  Reflect.deleteProperty(navigator, 'serviceWorker')
})

describe('dashboard service worker update', () => {
  it('does nothing when service workers are unavailable', async () => {
    await expect(updateDashboardServiceWorker()).resolves.toBeUndefined()
  })

  it('does nothing when this page has no registration', async () => {
    const { getRegistration } = register()
    getRegistration.mockResolvedValue(undefined)
    await expect(updateDashboardServiceWorker()).resolves.toBeUndefined()
  })

  it('checks for an update even when no worker is waiting yet', async () => {
    const { registration } = register()
    await updateDashboardServiceWorker()
    expect(registration.update).toHaveBeenCalledOnce()
  })

  it('waits for installation and activation before allowing a reload', async () => {
    const worker = new Worker()
    register(worker)
    const listen = vi.spyOn(worker, 'addEventListener')
    const remove = vi.spyOn(worker, 'removeEventListener')
    const finished = vi.fn()
    const update = updateDashboardServiceWorker().then(finished)
    await vi.waitFor(() => expect(listen).toHaveBeenCalledOnce())
    expect(finished).not.toHaveBeenCalled()
    expect(worker.postMessage).not.toHaveBeenCalled()

    worker.changeState('installed')
    expect(worker.postMessage).toHaveBeenCalledWith({ type: 'SKIP_WAITING' })
    expect(finished).not.toHaveBeenCalled()
    worker.changeState('activating')
    expect(finished).not.toHaveBeenCalled()
    worker.changeState('activated')
    await update
    expect(finished).toHaveBeenCalledOnce()
    expect(remove).toHaveBeenCalledWith('statechange', listen.mock.calls[0]![1])
  })

  it('activates a worker that is already waiting', async () => {
    const worker = new Worker()
    worker.state = 'installed'
    register(worker, true)
    const update = updateDashboardServiceWorker()
    await vi.waitFor(() => expect(worker.postMessage).toHaveBeenCalledOnce())
    worker.changeState('activated')
    await update
  })

  it('rejects a failed installation instead of reloading stale content', async () => {
    const worker = new Worker()
    register(worker)
    const listen = vi.spyOn(worker, 'addEventListener')
    const update = updateDashboardServiceWorker()
    const rejected = expect(update).rejects.toThrow(
      'Dashboard service worker update failed',
    )
    await vi.waitFor(() => expect(listen).toHaveBeenCalledOnce())
    worker.changeState('redundant')
    await rejected
  })

  it('propagates an update check failure', async () => {
    const { registration } = register()
    registration.update.mockRejectedValue(new Error('Network error'))
    await expect(updateDashboardServiceWorker()).rejects.toThrow(
      'Network error',
    )
  })
})
