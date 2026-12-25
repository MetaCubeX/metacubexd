import {
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildTunConfig, createProfileStore } from '@metacubexd/agent'
import { afterEach, expect, it, vi } from 'vitest'
import { parse, stringify } from 'yaml'
import { createTunRefresh } from '../tun-refresh'

const dirs: string[] = []
afterEach(async () => {
  vi.unstubAllGlobals()
  for (const dir of dirs.splice(0))
    await rm(dir, { recursive: true, force: true })
})

async function setup(scenario = 'ok') {
  const homeDir = await mkdtemp(join(tmpdir(), 'mcxd-refresh-'))
  dirs.push(homeDir)
  const activeConfigPath = join(homeDir, 'config.yaml')
  const profiles = createProfileStore({
    dir: join(homeDir, 'profiles'),
    activeConfigPath,
  })
  const endpoint = { externalController: '127.0.0.1:9090', secret: 'managed' }
  const tun = buildTunConfig({ stack: 'mixed' })
  const common = {
    ipv6: true,
    'rule-providers': {
      example: {
        type: 'http',
        path: './fixture',
        url: 'https://example.invalid',
      },
    },
    'proxy-groups': [
      { name: 'group', type: 'select', proxies: ['REJECT', 'DIRECT'] },
    ],
    rules: ['MATCH,REJECT'],
  }
  const original = stringify({
    ...common,
    tun,
    secret: endpoint.secret,
    'external-controller': endpoint.externalController,
    'mixed-port': 7890,
  })
  const content = stringify({
    ...common,
    secret: 'ignored',
    'external-controller': '0.0.0.0:9999',
    'mixed-port': 9999,
    tun: { enable: false, 'route-exclude-address': ['192.0.2.0/24'] },
    rules: scenario === 'same' ? common.rules : ['MATCH,group'],
  })
  const { id } = await profiles.create({ name: 'test', content })
  await profiles.setActive(id)
  await writeFile(activeConfigPath, original)
  if (scenario !== 'missing')
    await writeFile(join(homeDir, 'fixture'), 'example.invalid')
  const validate = vi.fn(async (path: string) => {
    if (process.platform !== 'win32')
      expect((await stat(path)).mode & 0o777).toBe(0o600)
    if (scenario === 'edit')
      await profiles.update(id, { content: 'mode: global\n' })
    return { valid: scenario !== 'invalid', message: '' }
  })
  const puts: string[] = []
  const api = vi.fn(async (url: string, init: RequestInit) => {
    expect(init.redirect).toBe('error')
    expect(init.headers).toMatchObject({ Authorization: 'Bearer managed' })
    const parsed = new URL(url)
    expect(parsed.host).toEqual(endpoint.externalController)
    if (init.method === 'PUT') {
      expect(parsed.search).toBe('?force=true')
      expect(await readFile(activeConfigPath, 'utf8')).toEqual(original)
      puts.push(JSON.parse(String(init.body)).path)
      return new Response(null, { status: scenario === 'rejected' ? 400 : 204 })
    }
    switch (parsed.pathname) {
      case '/configs':
        return Response.json({
          tun,
          mode: 'rule',
          ipv6: true,
          'mixed-port': 7890,
        })
      case '/providers/rules':
        return Response.json({
          providers: {
            example: {
              ruleCount: scenario === 'empty' && puts.length === 1 ? 0 : 25,
            },
          },
        })
      case '/proxies':
        return Response.json({
          proxies: {
            group: {
              type: 'Selector',
              now:
                scenario === 'switch' && puts.length === 1
                  ? 'DIRECT'
                  : 'REJECT',
            },
          },
        })
      case '/rules':
        return Response.json({ rules: [{}] })
      default:
        throw new Error('unexpected request')
    }
  })
  vi.stubGlobal('fetch', api)
  const apply = createTunRefresh({
    homeDir,
    activeConfigPath,
    profiles,
    mixedPort: 7890,
    routeExclusions: () => scenario === 'route',
    getHelperState: async (inspect) => ({
      status: 'running',
      startedAt: 10,
      loopbackPorts: inspect
        ? scenario === 'occupied'
          ? [7890]
          : [7890, 9090]
        : undefined,
      pid: scenario === 'legacy' ? undefined : 123,
    }),
    supervisor: {
      validate,
      getState: () => ({ ...endpoint, status: 'stopped' }),
    },
  })
  return {
    apply: () => apply(id, 'mixed'),
    api,
    puts,
    original,
    validate,
    profiles,
    id,
    activeConfigPath,
    homeDir,
  }
}

it('publishes only the verified managed document and preserves the profile', async () => {
  const f = await setup()
  await f.apply()
  expect(f.puts).toHaveLength(1)
  const current = parse(await readFile(f.activeConfigPath, 'utf8'))
  expect(current).toMatchObject({
    ...parse(f.original),
    rules: ['MATCH,group'],
  })
  expect(current.tun['route-exclude-address']).toBeUndefined()
  expect(parse(await f.profiles.read(f.id)).secret).toBe('ignored')
  expect(await readFile(`${f.activeConfigPath}.bak`, 'utf8')).toBe(f.original)
  expect(
    (await readdir(f.homeDir)).some((x) => x.startsWith('.refresh-')),
  ).toBe(false)
})

it.each(['same', 'edit'])(
  'skips unchanged or concurrently edited input (%s)',
  async (scenario) => {
    const f = await setup(scenario)
    await f.apply()
    expect(f.api).not.toHaveBeenCalled()
    if (scenario === 'same') expect(f.validate).not.toHaveBeenCalled()
    expect(await readFile(f.activeConfigPath, 'utf8')).toBe(f.original)
  },
)

it.each([
  'legacy',
  'occupied',
  'missing',
  'invalid',
  'route',
  'rejected',
  'empty',
  'switch',
])('retains last working file on %s', async (scenario) => {
  const f = await setup(scenario)
  await expect(f.apply()).rejects.toThrow()
  if (scenario === 'empty' || scenario === 'switch') {
    expect(f.puts).toHaveLength(2)
    expect(f.puts[1]).toBe(f.activeConfigPath)
  } else if (scenario === 'rejected') expect(f.puts).toHaveLength(1)
  else expect(f.api).not.toHaveBeenCalled()
  expect(await readFile(f.activeConfigPath, 'utf8')).toBe(f.original)
  expect(
    (await readdir(f.homeDir)).some((x) => x.startsWith('.refresh-')),
  ).toBe(false)
})
