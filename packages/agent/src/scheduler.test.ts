import type { ProfileMeta, ProfileStore } from './types'
import { describe, expect, it, vi } from 'vitest'
import { createProfileScheduler, REFRESH_FAILURE_BACKOFF_MS } from './scheduler'

// Minimal fake timer: capture the registered callback so the test can drive
// ticks manually (mirrors supervisor.ts's injectable now()/deps style).
function fakeTimers() {
  let cb: (() => void) | undefined
  let cleared = false
  const setTimer = vi.fn((fn: () => void, _ms: number) => {
    cb = fn
    return 1 as unknown as ReturnType<typeof setTimeout>
  })
  const clearTimer = vi.fn((_handle: ReturnType<typeof setTimeout>) => {
    cleared = true
  })
  return {
    setTimer,
    clearTimer,
    tick: () => cb?.(),
    get cleared() {
      return cleared
    },
  }
}

// In-memory ProfileStore double — only list/refresh matter to the scheduler.
function fakeProfiles(
  list: ProfileMeta[],
  refreshImpl?: (id: string) => Promise<ProfileMeta>,
) {
  const refresh = vi.fn(
    refreshImpl ??
      (async (id: string) => {
        const m = list.find((x) => x.id === id)
        if (!m) throw new Error(`not found: ${id}`)
        return m
      }),
  )
  const store = {
    list: vi.fn(async () => list),
    refresh,
  } as unknown as ProfileStore
  return { store, refresh }
}

function meta(p: Partial<ProfileMeta> & { id: string }): ProfileMeta {
  return {
    name: p.id,
    type: 'remote',
    updatedAt: 0,
    ...p,
  } as ProfileMeta
}

describe('createProfileScheduler', () => {
  it('waits for refreshed config application before reporting success', async () => {
    const { store } = fakeProfiles([meta({ id: 'a', updateInterval: 1 })])
    const timers = fakeTimers()
    let release!: () => void
    const pending = new Promise<void>((resolve) => {
      release = resolve
    })
    const apply = vi.fn(() => pending)
    const onResult = vi.fn()
    const scheduler = createProfileScheduler({
      profiles: store,
      now: () => 100_000,
      setTimer: timers.setTimer,
      clearTimer: timers.clearTimer,
      apply,
      onResult,
    })
    scheduler.start()
    timers.tick()
    await new Promise((resolve) => setImmediate(resolve))
    expect(apply).toHaveBeenCalledWith('a')
    expect(onResult).not.toHaveBeenCalled()
    expect(timers.setTimer).toHaveBeenCalledTimes(1)
    release()
    await new Promise((resolve) => setImmediate(resolve))
    expect(onResult).toHaveBeenCalledWith({ id: 'a', ok: true })
    scheduler.stop()
  })

  it('reports application failure once and continues refreshing other profiles', async () => {
    const { store } = fakeProfiles([
      meta({ id: 'bad', updateInterval: 1 }),
      meta({ id: 'good', updateInterval: 1 }),
    ])
    const timers = fakeTimers()
    const onResult = vi.fn()
    const scheduler = createProfileScheduler({
      profiles: store,
      now: () => 100_000,
      setTimer: timers.setTimer,
      clearTimer: timers.clearTimer,
      apply: async (id) => {
        if (id === 'bad') throw new Error('invalid candidate')
      },
      onResult,
    })
    scheduler.start()
    timers.tick()
    await new Promise((resolve) => setImmediate(resolve))
    expect(onResult.mock.calls).toEqual([
      [{ id: 'bad', ok: false, error: 'invalid candidate' }],
      [{ id: 'good', ok: true }],
    ])
    scheduler.stop()
  })

  it('refreshes a due remote profile on tick', async () => {
    const { store, refresh } = fakeProfiles([
      meta({ id: 'a', type: 'remote', updateInterval: 60, updatedAt: 0 }),
    ])
    const timers = fakeTimers()
    const sched = createProfileScheduler({
      profiles: store,
      tickMs: 1000,
      // 60min interval => 3_600_000ms; now far past that
      now: () => 10_000_000,
      setTimer: timers.setTimer,
      clearTimer: timers.clearTimer,
    })
    sched.start()
    await timers.tick()
    await Promise.resolve()
    expect(refresh).toHaveBeenCalledWith('a')
    sched.stop()
  })

  it('skips local profiles, zero/absent interval, and not-yet-due', async () => {
    const { store, refresh } = fakeProfiles([
      meta({ id: 'local', type: 'local', updateInterval: 60, updatedAt: 0 }),
      meta({ id: 'no-interval', type: 'remote', updatedAt: 0 }),
      meta({ id: 'zero', type: 'remote', updateInterval: 0, updatedAt: 0 }),
      // due at 60min = 3_600_000; updatedAt close to now => not yet due
      meta({
        id: 'fresh',
        type: 'remote',
        updateInterval: 60,
        updatedAt: 9_999_999,
      }),
    ])
    const timers = fakeTimers()
    const sched = createProfileScheduler({
      profiles: store,
      now: () => 10_000_000,
      setTimer: timers.setTimer,
      clearTimer: timers.clearTimer,
    })
    sched.start()
    await timers.tick()
    await Promise.resolve()
    expect(refresh).not.toHaveBeenCalled()
    sched.stop()
  })

  it('keeps refreshing the rest when one refresh throws (best-effort)', async () => {
    const list = [
      meta({ id: 'bad', type: 'remote', updateInterval: 60, updatedAt: 0 }),
      meta({ id: 'good', type: 'remote', updateInterval: 60, updatedAt: 0 }),
    ]
    const { store, refresh } = fakeProfiles(list, async (id: string) => {
      if (id === 'bad') throw new Error('boom')
      return list.find((x) => x.id === id)!
    })
    const timers = fakeTimers()
    const sched = createProfileScheduler({
      profiles: store,
      now: () => 10_000_000,
      setTimer: timers.setTimer,
      clearTimer: timers.clearTimer,
    })
    sched.start()
    await timers.tick()
    // allow the per-item async refreshes to settle
    await new Promise((r) => setImmediate(r))
    expect(refresh).toHaveBeenCalledWith('bad')
    expect(refresh).toHaveBeenCalledWith('good')
    sched.stop()
  })

  // #2278: a refresh that keeps failing must not hit the subscription server
  // on every 60s tick.
  describe('failed refresh backoff', () => {
    async function settle() {
      await new Promise((r) => setImmediate(r))
    }

    function failingScheduler(updateInterval: number) {
      // Far past updatedAt 0, so the profile is due even with a 24h interval.
      let clock = 1_000_000_000
      let fail = true
      const list = [meta({ id: 'sub', updateInterval, updatedAt: 0 })]
      const { store, refresh } = fakeProfiles(list, async () => {
        if (fail) throw new Error('HTTP 503')
        return list[0]!
      })
      const timers = fakeTimers()
      const sched = createProfileScheduler({
        profiles: store,
        now: () => clock,
        setTimer: timers.setTimer,
        clearTimer: timers.clearTimer,
      })
      sched.start()
      return {
        refresh,
        sched,
        async tickAt(at: number) {
          clock = at
          timers.tick()
          await settle()
        },
        start: clock,
        succeed() {
          fail = false
        },
      }
    }

    it('does not retry a failed refresh before its backoff has passed', async () => {
      const s = failingScheduler(24 * 60)
      await s.tickAt(s.start)
      expect(s.refresh).toHaveBeenCalledTimes(1)
      // Every 60s tick inside the first backoff window is skipped.
      for (let minute = 1; minute < 5; minute++) {
        await s.tickAt(s.start + minute * 60_000)
      }
      expect(s.refresh).toHaveBeenCalledTimes(1)
      await s.tickAt(s.start + REFRESH_FAILURE_BACKOFF_MS[0])
      expect(s.refresh).toHaveBeenCalledTimes(2)
      s.sched.stop()
    })

    it('lengthens the wait after each consecutive failure', async () => {
      const s = failingScheduler(24 * 60)
      let at = s.start
      await s.tickAt(at)
      for (const wait of [
        REFRESH_FAILURE_BACKOFF_MS[0],
        REFRESH_FAILURE_BACKOFF_MS[1],
        REFRESH_FAILURE_BACKOFF_MS[2],
        REFRESH_FAILURE_BACKOFF_MS[2],
      ]) {
        const calls = s.refresh.mock.calls.length
        await s.tickAt(at + wait - 60_000)
        expect(s.refresh).toHaveBeenCalledTimes(calls)
        at += wait
        await s.tickAt(at)
        expect(s.refresh).toHaveBeenCalledTimes(calls + 1)
      }
      s.sched.stop()
    })

    it('never waits longer than the profile update interval', async () => {
      const s = failingScheduler(2) // 2 minutes, shorter than the first backoff
      await s.tickAt(s.start)
      await s.tickAt(s.start + 60_000)
      expect(s.refresh).toHaveBeenCalledTimes(1)
      await s.tickAt(s.start + 2 * 60_000)
      expect(s.refresh).toHaveBeenCalledTimes(2)
      s.sched.stop()
    })

    it('forgets the failures after a successful refresh', async () => {
      const s = failingScheduler(24 * 60)
      await s.tickAt(s.start)
      await s.tickAt(s.start + REFRESH_FAILURE_BACKOFF_MS[0])
      expect(s.refresh).toHaveBeenCalledTimes(2)
      s.succeed()
      const ok =
        s.start + REFRESH_FAILURE_BACKOFF_MS[0] + REFRESH_FAILURE_BACKOFF_MS[1]
      await s.tickAt(ok)
      expect(s.refresh).toHaveBeenCalledTimes(3)
      // updatedAt stays 0 in this double, so the profile is due again: with
      // the failures forgotten it is refreshed on the very next tick.
      await s.tickAt(ok + 60_000)
      expect(s.refresh).toHaveBeenCalledTimes(4)
      s.sched.stop()
    })
  })

  it('start() schedules a timer and stop() clears it / halts ticking', async () => {
    const { store, refresh } = fakeProfiles([
      meta({ id: 'a', type: 'remote', updateInterval: 60, updatedAt: 0 }),
    ])
    const timers = fakeTimers()
    const sched = createProfileScheduler({
      profiles: store,
      now: () => 10_000_000,
      setTimer: timers.setTimer,
      clearTimer: timers.clearTimer,
    })
    sched.start()
    expect(timers.setTimer).toHaveBeenCalledTimes(1)
    sched.stop()
    expect(timers.clearTimer).toHaveBeenCalledTimes(1)
    expect(timers.cleared).toBe(true)
    // ticking after stop must not refresh
    refresh.mockClear()
    await timers.tick()
    await Promise.resolve()
    expect(refresh).not.toHaveBeenCalled()
  })

  it('uses default tickMs of 60_000 when not provided', () => {
    const { store } = fakeProfiles([])
    const timers = fakeTimers()
    const sched = createProfileScheduler({
      profiles: store,
      setTimer: timers.setTimer,
      clearTimer: timers.clearTimer,
    })
    sched.start()
    expect(timers.setTimer).toHaveBeenCalledWith(expect.any(Function), 60_000)
    sched.stop()
  })

  it('invokes onResult with ok:true after a successful refresh', async () => {
    const { store } = fakeProfiles([
      meta({ id: 'a', type: 'remote', updateInterval: 60, updatedAt: 0 }),
    ])
    const onResult = vi.fn()
    const timers = fakeTimers()
    const sched = createProfileScheduler({
      profiles: store,
      now: () => 10_000_000,
      setTimer: timers.setTimer,
      clearTimer: timers.clearTimer,
      onResult,
    })
    sched.start()
    await timers.tick()
    await new Promise((r) => setImmediate(r))
    expect(onResult).toHaveBeenCalledWith({ id: 'a', ok: true })
    sched.stop()
  })

  it('invokes onResult with ok:false and the error message when a refresh throws', async () => {
    const list = [
      meta({ id: 'bad', type: 'remote', updateInterval: 60, updatedAt: 0 }),
      meta({ id: 'good', type: 'remote', updateInterval: 60, updatedAt: 0 }),
    ]
    const { store } = fakeProfiles(list, async (id: string) => {
      if (id === 'bad') throw new Error('boom')
      return list.find((x) => x.id === id)!
    })
    const onResult = vi.fn()
    const timers = fakeTimers()
    const sched = createProfileScheduler({
      profiles: store,
      now: () => 10_000_000,
      setTimer: timers.setTimer,
      clearTimer: timers.clearTimer,
      onResult,
    })
    sched.start()
    await timers.tick()
    await new Promise((r) => setImmediate(r))
    expect(onResult).toHaveBeenCalledWith({
      id: 'bad',
      ok: false,
      error: 'boom',
    })
    expect(onResult).toHaveBeenCalledWith({ id: 'good', ok: true })
    sched.stop()
  })

  it('works without an onResult callback (optional, no crash)', async () => {
    const { store, refresh } = fakeProfiles([
      meta({ id: 'a', type: 'remote', updateInterval: 60, updatedAt: 0 }),
    ])
    const timers = fakeTimers()
    const sched = createProfileScheduler({
      profiles: store,
      now: () => 10_000_000,
      setTimer: timers.setTimer,
      clearTimer: timers.clearTimer,
    })
    sched.start()
    await timers.tick()
    await new Promise((r) => setImmediate(r))
    expect(refresh).toHaveBeenCalledWith('a')
    sched.stop()
  })

  it('swallows profiles.list errors without unhandled rejection and keeps ticking', async () => {
    let attempts = 0
    const refresh = vi.fn(async () => meta({ id: 'a' }))
    const store = {
      list: vi.fn(async () => {
        attempts++
        if (attempts === 1) throw new Error('disk busy')
        return [
          meta({ id: 'a', type: 'remote', updateInterval: 60, updatedAt: 0 }),
        ]
      }),
      refresh,
    } as unknown as ProfileStore
    const timers = fakeTimers()
    const sched = createProfileScheduler({
      profiles: store,
      now: () => 10_000_000,
      setTimer: timers.setTimer,
      clearTimer: timers.clearTimer,
    })
    sched.start()
    await timers.tick()
    await new Promise((r) => setImmediate(r))
    expect(refresh).not.toHaveBeenCalled()
    await timers.tick()
    await new Promise((r) => setImmediate(r))
    expect(refresh).toHaveBeenCalledWith('a')
    sched.stop()
  })

  it('does not arm a duplicate timer when stop()->start() races an in-flight tick', async () => {
    let resolveRefresh!: () => void
    const list = [
      meta({ id: 'a', type: 'remote', updateInterval: 60, updatedAt: 0 }),
      meta({ id: 'b', type: 'remote', updateInterval: 60, updatedAt: 0 }),
    ]
    const { store, refresh } = fakeProfiles(list, async (id) => {
      if (id === 'a') {
        await new Promise<void>((r) => {
          resolveRefresh = r
        })
      }
      return list.find((m) => m.id === id)!
    })
    const timers = fakeTimers()
    const sched = createProfileScheduler({
      profiles: store,
      now: () => 10_000_000,
      setTimer: timers.setTimer,
      clearTimer: timers.clearTimer,
    })
    sched.start()
    expect(timers.setTimer).toHaveBeenCalledTimes(1)
    // Trigger tick #1; pauses inside refresh('a')
    void timers.tick()
    await new Promise((r) => setImmediate(r))
    expect(refresh).toHaveBeenCalledWith('a')

    // Stop and restart while tick #1 is still in flight
    sched.stop()
    sched.start()
    expect(timers.setTimer).toHaveBeenCalledTimes(2)

    // Finish tick #1: it must NOT refresh 'b' and must NOT re-arm a duplicate timer
    resolveRefresh()
    await new Promise((r) => setImmediate(r))
    expect(refresh).not.toHaveBeenCalledWith('b')
    expect(timers.setTimer).toHaveBeenCalledTimes(2)
    sched.stop()
  })
})
