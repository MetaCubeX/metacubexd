import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const agent = {
  supervisor: {
    start: vi.fn(async () => ({
      status: 'errored',
      lastError: 'ready timeout',
    })),
    getState: () => ({ status: 'errored', lastError: 'ready timeout' }),
    dispose: vi.fn(async () => {}),
  },
  scheduler: { start: vi.fn(), stop: vi.fn() },
}
vi.mock('nitropack/runtime', () => ({
  defineNitroPlugin: (plugin: unknown) => plugin,
}))
vi.mock('../../lib/supervisor', () => ({ getAgent: () => agent }))

describe('apps/server plugins/boot-kernel', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.spyOn(console, 'log').mockImplementation(() => {})
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('retries a ready timeout until the server closes (#2314)', async () => {
    const { default: plugin } = await import('../boot-kernel')
    const hook = vi.fn()
    plugin({ hooks: { hook } } as never)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(agent.supervisor.start).toHaveBeenCalledTimes(2)

    const close = hook.mock.calls.find(([name]) => name === 'close')![1]
    await close()
    await vi.advanceTimersByTimeAsync(600_000)
    expect(agent.supervisor.start).toHaveBeenCalledTimes(2)
    expect(agent.supervisor.dispose).toHaveBeenCalledOnce()
  })
})
