import type { AddressInfo } from 'node:net'
import { EventEmitter } from 'node:events'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { toNodeListener } from 'h3'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { createControlRouter } from './http'
import { createProfileStore } from './profiles'
import { applyActiveRefresh } from './refresh-apply'
import { createSupervisor } from './supervisor'

async function fixture() {
  const homeDir = mkdtempSync(join(tmpdir(), 'mcxd-reload-'))
  onTestFinished(() => rmSync(homeDir, { recursive: true, force: true }))
  const activeConfigPath = join(homeDir, 'active.yaml')
  const active = () => readFileSync(activeConfigPath, 'utf8')
  const backup = `${activeConfigPath}.bak`
  const subscription = vi.fn(async () => new Response('mode: rule\n'))
  const profiles = createProfileStore({
    dir: join(homeDir, 'profiles'),
    activeConfigPath,
    fetch: subscription as typeof fetch,
  })
  const { id } = await profiles.importFromUrl('https://subscription.invalid')
  await profiles.setActive(id)
  const proc = Object.assign(new EventEmitter(), { pid: 42 })
  const request = vi.fn(
    async (_url: string, _init?: RequestInit) =>
      new Response(null, { status: 204 }),
  )
  request.mockResolvedValueOnce(Response.json({ version: '1' }))
  const supervisor = createSupervisor(
    {
      homeDir,
      activeConfigPath,
      binaryPath: '/fake/mihomo',
      externalController: '0.0.0.0:9090',
      mixedPort: 7890,
      secret: 'managed',
      autoRestart: false,
    },
    { spawn: (() => proc) as never, fetch: request as unknown as typeof fetch },
  )
  await supervisor.start()
  request.mockClear()
  onTestFinished(() => {
    proc.emit('exit', 0)
  })
  const validate = vi.spyOn(supervisor, 'validate').mockResolvedValue({
    valid: true,
    message: '',
  })
  const restart = vi
    .spyOn(supervisor, 'restart')
    .mockImplementation(async () => supervisor.getState())
  const original = active()
  async function scheduled() {
    await profiles.refresh(id)
    await applyActiveRefresh(profiles, supervisor, id, { homeDir })
  }
  async function manual(target = id) {
    const app = createControlRouter({
      profiles,
      supervisor,
      homeDir,
      activeConfigPath,
      info: () => ({}),
    })
    const server = createServer(toNodeListener(app))
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    onTestFinished(
      () => new Promise<void>((resolve) => server.close(() => resolve())),
    )
    const { port } = server.address() as AddressInfo
    return fetch(
      `http://127.0.0.1:${port}/api/control/profiles/${target}/refresh-and-activate`,
      { method: 'POST' },
    )
  }
  return {
    active,
    backup,
    original,
    id,
    profiles,
    subscription,
    request,
    validate,
    restart,
    scheduled,
    manual,
  }
}

describe('running server subscription refresh', () => {
  it('skips validation, publication and reload for managed-only changes', async () => {
    const f = await fixture()
    f.subscription.mockResolvedValueOnce(
      new Response('secret: ignored\nport: 7890\nmode: rule\n'),
    )
    await f.scheduled()
    expect(f.validate).not.toHaveBeenCalled()
    expect(f.request).not.toHaveBeenCalled()
    expect(f.restart).not.toHaveBeenCalled()
    expect(f.active()).toBe(f.original)
    expect(existsSync(f.backup)).toBe(false)
  })

  it('validates and sends the same managed overlay output before publishing it', async () => {
    const f = await fixture()
    await f.profiles.create({
      name: 'override',
      type: 'merge',
      content: 'mode: global\n',
    })
    const payload =
      'external-controller: 0.0.0.0:9090\nsecret: managed\nmixed-port: 7890\nmode: global\n'
    f.validate.mockImplementationOnce(async (path) => {
      expect(readFileSync(path, 'utf8')).toBe(payload)
      expect(f.active()).toBe(f.original)
      return { valid: true, message: '' }
    })
    f.request.mockImplementationOnce(async () => {
      expect(f.active()).toBe(f.original)
      return new Response(null, { status: 204 })
    })
    await f.scheduled()
    expect(f.validate).toHaveBeenCalledOnce()
    expect(existsSync(f.validate.mock.calls[0]![0])).toBe(false)
    expect(f.request).toHaveBeenCalledExactlyOnceWith(
      'http://127.0.0.1:9090/configs?force=true',
      {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer managed',
        },
        body: JSON.stringify({ payload }),
        signal: expect.any(AbortSignal),
      },
    )
    expect(f.restart).not.toHaveBeenCalled()
    expect(f.active()).toBe(payload)
    expect(readFileSync(f.backup, 'utf8')).toBe(f.original)
  })

  it('selects another profile with identical runtime YAML without a reload', async () => {
    const f = await fixture()
    const other = await f.profiles.importFromUrl('https://other.invalid')
    const response = await f.manual(other.id)
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      meta: { id: other.id },
      kernel: { status: 'running', pid: 42 },
    })
    expect(await f.profiles.getActiveId()).toBe(other.id)
    expect(f.request).not.toHaveBeenCalled()
    expect(existsSync(f.backup)).toBe(false)
  })

  it('retains the last working config on rejection and retries the same download', async () => {
    const f = await fixture()
    const other = await f.profiles.importFromUrl('https://other.invalid')
    f.subscription.mockImplementation(
      async () => new Response('mode: global\n'),
    )
    f.request.mockResolvedValueOnce(new Response(null, { status: 400 }))
    expect((await f.manual(other.id)).status).toBe(400)
    expect(await f.profiles.getActiveId()).toBe(f.id)
    expect(f.active()).toBe(f.original)
    expect(existsSync(f.backup)).toBe(false)
    expect((await f.manual(other.id)).status).toBe(200)
    expect(await f.profiles.getActiveId()).toBe(other.id)
    expect(f.request).toHaveBeenCalledTimes(2)
    expect(f.restart).not.toHaveBeenCalled()
    expect(f.active()).toBe(f.original.replace('rule', 'global'))
  })

  it.each([200, 503, 'offline'])(
    'does not publish or restart after a failed PUT (%s)',
    async (failure) => {
      const f = await fixture()
      f.subscription.mockResolvedValueOnce(new Response('mode: global\n'))
      if (typeof failure === 'number')
        f.request.mockResolvedValueOnce(new Response(null, { status: failure }))
      else f.request.mockRejectedValueOnce(new Error(failure))
      await expect(f.scheduled()).rejects.toThrow()
      expect(f.active()).toBe(f.original)
      expect(f.request).toHaveBeenCalledOnce()
      expect(f.restart).not.toHaveBeenCalled()
    },
  )

  it('restores the previous runtime if publishing the accepted payload fails', async () => {
    const f = await fixture()
    mkdirSync(f.backup)
    f.subscription.mockResolvedValueOnce(new Response('mode: global\n'))
    await expect(f.scheduled()).rejects.toThrow()
    expect(f.request).toHaveBeenCalledTimes(2)
    expect(f.request.mock.calls[1]![1]?.body).toBe(
      JSON.stringify({ payload: f.original }),
    )
    expect(f.active()).toBe(f.original)
    expect(f.restart).not.toHaveBeenCalled()
  })

  it('keeps a profile selected while the explicit refresh is downloading', async () => {
    const f = await fixture()
    const other = await f.profiles.create({
      name: 'other',
      content: 'mode: direct\n',
    })
    f.subscription.mockImplementationOnce(async () => {
      await f.profiles.setActive(other.id)
      return new Response('mode: global\n')
    })
    expect((await f.manual()).status).toBe(409)
    expect(await f.profiles.getActiveId()).toBe(other.id)
    expect(f.request).not.toHaveBeenCalled()
  })

  it('serializes profile switches with a reload already in flight', async () => {
    const f = await fixture()
    const other = await f.profiles.create({
      name: 'other',
      content: 'mode: direct\n',
    })
    f.subscription.mockResolvedValueOnce(new Response('mode: global\n'))
    let switching: Promise<void> | undefined
    f.request.mockImplementationOnce(async () => {
      switching = f.profiles.setActive(other.id)
      return new Response(null, { status: 204 })
    })
    await f.scheduled()
    await switching
    expect(await f.profiles.getActiveId()).toBe(other.id)
    expect(f.active()).toBe('mode: direct\n')
    expect(readFileSync(f.backup, 'utf8')).toBe(
      f.original.replace('rule', 'global'),
    )
  })

  it('returns the validation failure before sending a rejected candidate', async () => {
    const f = await fixture()
    f.subscription.mockResolvedValueOnce(new Response('mode: [\n'))
    f.validate.mockResolvedValueOnce({ valid: false, message: 'invalid YAML' })
    const response = await f.manual()
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({
      data: { error: 'invalid YAML' },
    })
    expect(f.active()).toBe(f.original)
    expect(f.request).not.toHaveBeenCalled()
    expect(f.restart).not.toHaveBeenCalled()
  })

  it('reports a conflict if the overlay changes during manual validation', async () => {
    const f = await fixture()
    f.subscription.mockResolvedValueOnce(new Response('mode: global\n'))
    f.validate.mockImplementationOnce(async () => {
      await f.profiles.create({
        name: 'override',
        type: 'merge',
        content: 'mode: direct\n',
      })
      return { valid: true, message: '' }
    })
    expect((await f.manual()).status).toBe(409)
    expect(f.active()).toBe(f.original)
    expect(f.request).not.toHaveBeenCalled()
  })
})
