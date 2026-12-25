import type { KernelState } from '@metacubexd/agent'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { startKernelOnBoot } from '../boot-start'

const TIMED_OUT = { status: 'errored', lastError: 'ready timeout' } as const
const EXITED = { status: 'errored', lastExitCode: 1 } as const

// Every start ends in the next scripted result; the last one repeats.
function fakeSupervisor(...results: Partial<KernelState>[]) {
  let state = { status: 'stopped' } as KernelState
  const limits: (number | undefined)[] = []
  return {
    limits,
    setState(next: Partial<KernelState>) {
      state = next as KernelState
    },
    getState: () => state,
    start: vi.fn(async (options?: { readyTimeoutMs?: number }) => {
      limits.push(options?.readyTimeoutMs)
      state = (results.length > 1 ? results.shift() : results[0]) as KernelState
      return state
    }),
  }
}

describe('apps/server lib/boot-start (#2314)', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  const minutes = (n: number) => vi.advanceTimersByTimeAsync(n * 60_000)

  it('starts once when the kernel comes up', async () => {
    const sup = fakeSupervisor({ status: 'running' })
    startKernelOnBoot(sup)
    await minutes(10)
    expect(sup.start).toHaveBeenCalledTimes(1)
  })

  it('recovers on a later try and then stops trying', async () => {
    const sup = fakeSupervisor(TIMED_OUT, TIMED_OUT, { status: 'running' })
    startKernelOnBoot(sup)
    await vi.advanceTimersByTimeAsync(4_999)
    expect(sup.start).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(sup.start).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(sup.start).toHaveBeenCalledTimes(3)
    expect(sup.getState().status).toBe('running')
    await minutes(10)
    expect(sup.start).toHaveBeenCalledTimes(3)
  })

  it('never gives up, with growing but capped limits and delays', async () => {
    const sup = fakeSupervisor(TIMED_OUT)
    const cancel = startKernelOnBoot(sup)
    // Delays: 5 + 10 + 20 + 40 + 60 + 60 seconds.
    await vi.advanceTimersByTimeAsync(195_000)
    expect(sup.limits).toEqual([
      10_000, 20_000, 40_000, 60_000, 60_000, 60_000, 60_000,
    ])
    await minutes(60)
    expect(sup.start).toHaveBeenCalledTimes(67)
    cancel()
  })

  it.each([
    // stop() keeps the old lastError, so only the status tells them apart.
    ['the user stops the kernel', { ...TIMED_OUT, status: 'stopped' }],
    ['the kernel runs through another path', { status: 'running' }],
    ['it fails for another reason', EXITED],
  ] as const)('does not try again when %s', async (_name, state) => {
    const sup = fakeSupervisor(TIMED_OUT)
    startKernelOnBoot(sup)
    await vi.advanceTimersByTimeAsync(1_000)
    sup.setState(state)
    await minutes(10)
    expect(sup.start).toHaveBeenCalledTimes(1)
  })

  it('tries again when the restart after an early exit times out', async () => {
    const sup = fakeSupervisor(EXITED, { status: 'running' })
    startKernelOnBoot(sup)
    await vi.advanceTimersByTimeAsync(1_000)
    sup.setState({ status: 'starting' })
    await vi.advanceTimersByTimeAsync(8_000)
    sup.setState(TIMED_OUT)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(sup.start).toHaveBeenCalledTimes(2)
    expect(sup.getState().status).toBe('running')
  })

  it('looks once more when it sees an exit the supervisor may still restart', async () => {
    const sup = fakeSupervisor(EXITED, { status: 'running' })
    startKernelOnBoot(sup)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(sup.start).toHaveBeenCalledTimes(1)
    sup.setState(TIMED_OUT)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(sup.start).toHaveBeenCalledTimes(2)
  })

  it('ends without another start when an early exit is final', async () => {
    const sup = fakeSupervisor(EXITED)
    startKernelOnBoot(sup)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(sup.start).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('waits for a restart in progress and carries on if that times out too', async () => {
    const sup = fakeSupervisor(TIMED_OUT, { status: 'running' })
    startKernelOnBoot(sup)
    await vi.advanceTimersByTimeAsync(1_000)
    sup.setState({ status: 'starting' })
    await vi.advanceTimersByTimeAsync(9_000)
    expect(sup.start).toHaveBeenCalledTimes(1)
    sup.setState(TIMED_OUT)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(sup.start).toHaveBeenCalledTimes(2)
  })

  it('does not try again after a cancel, between tries or during one', async () => {
    const between = fakeSupervisor(TIMED_OUT)
    const cancelBetween = startKernelOnBoot(between)
    await vi.advanceTimersByTimeAsync(1_000)
    cancelBetween()

    const during = fakeSupervisor(TIMED_OUT)
    startKernelOnBoot(during)()

    await minutes(10)
    expect(between.start).toHaveBeenCalledTimes(1)
    expect(during.start).toHaveBeenCalledTimes(1)
  })
})
