import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useConfigActions } from '../useApi'

const { post, updateWorker } = vi.hoisted(() => ({
  post: vi.fn(),
  updateWorker: vi.fn(),
}))

vi.mock('ky', () => ({
  default: { create: () => ({ post }) },
}))
vi.mock('~/utils/dashboardUpdate', () => ({
  updateDashboardServiceWorker: updateWorker,
}))

beforeEach(() => {
  vi.clearAllMocks()
  post.mockResolvedValue(undefined)
  updateWorker.mockResolvedValue(undefined)
  vi.stubGlobal('useEndpointStore', () => ({ currentEndpoint: undefined }))
})

describe('dashboard upgrade', () => {
  it('keeps the upgrade busy until both download and cache activation finish', async () => {
    let finishDownload!: () => void
    let finishCacheUpdate!: () => void
    post.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finishDownload = resolve
        }),
    )
    updateWorker.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finishCacheUpdate = resolve
        }),
    )
    const actions = useConfigActions()
    const upgrade = actions.upgradeUIAPI()
    expect(actions.upgradingUI.value).toBe(true)
    expect(updateWorker).not.toHaveBeenCalled()
    expect(post).toHaveBeenCalledWith('upgrade/ui', { timeout: false })

    finishDownload()
    await vi.waitFor(() => expect(updateWorker).toHaveBeenCalledOnce())
    expect(actions.upgradingUI.value).toBe(true)
    finishCacheUpdate()
    await expect(upgrade).resolves.toBe(true)
    expect(actions.upgradingUI.value).toBe(false)
  })

  it('leaves the current cache alone if the backend upgrade fails', async () => {
    post.mockRejectedValue(new Error('Download failed'))
    const actions = useConfigActions()
    await expect(actions.upgradeUIAPI()).resolves.toBe(false)
    expect(updateWorker).not.toHaveBeenCalled()
    expect(actions.upgradingUI.value).toBe(false)
  })

  it('does not request a reload if the new cache fails to install', async () => {
    updateWorker.mockRejectedValue(new Error('Cache installation failed'))
    const actions = useConfigActions()
    await expect(actions.upgradeUIAPI()).resolves.toBe(false)
    expect(actions.upgradingUI.value).toBe(false)
  })
})
