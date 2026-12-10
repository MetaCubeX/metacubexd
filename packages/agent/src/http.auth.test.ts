import type { AddressInfo } from 'node:net'
import { createServer } from 'node:http'
import { toNodeListener } from 'h3'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createControlRouter } from './http'

const timingSafeEqualSpy = vi.hoisted(() => vi.fn())

vi.mock('node:crypto', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:crypto')>()
  timingSafeEqualSpy.mockImplementation(actual.timingSafeEqual)
  return { ...actual, timingSafeEqual: timingSafeEqualSpy }
})

async function mount(token: string) {
  const deps = {
    token,
    supervisor: {
      getState: () => ({ status: 'stopped' }),
      on: vi.fn(),
      off: vi.fn(),
    },
  }
  const server = createServer(
    toNodeListener(createControlRouter(deps as never)),
  )
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const { port } = server.address() as AddressInfo
  return {
    base: `http://127.0.0.1:${port}/api/control/kernel/status`,
    close: () => new Promise<void>((r) => server.close(() => r())),
  }
}

describe('control API token comparison', () => {
  let srv: Awaited<ReturnType<typeof mount>>
  afterEach(async () => {
    await srv?.close()
    timingSafeEqualSpy.mockClear()
  })

  it('compares the Bearer token case-insensitively in constant time', async () => {
    srv = await mount('tok')
    const bad = await fetch(srv.base, {
      headers: { Authorization: 'Bearer nope' },
    })
    expect(bad.status).toBe(401)
    expect(timingSafeEqualSpy).toHaveBeenCalled()

    const good = await fetch(srv.base, {
      headers: { Authorization: 'Bearer tok' },
    })
    expect(good.status).toBe(200)

    const lower = await fetch(srv.base, {
      headers: { Authorization: 'bearer   tok' },
    })
    expect(lower.status).toBe(200)
  })

  it('compares the ?token= query value in constant time', async () => {
    srv = await mount('tok')
    expect((await fetch(`${srv.base}?token=nope`)).status).toBe(401)
    expect(timingSafeEqualSpy).toHaveBeenCalled()
    expect((await fetch(`${srv.base}?token=tok`)).status).toBe(200)
  })
})
