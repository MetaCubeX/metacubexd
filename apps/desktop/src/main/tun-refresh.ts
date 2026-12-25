import type { MihomoSupervisor, ProfileStore } from '@metacubexd/agent/types'
import type { TunRuntime } from './tun-runtime'
import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { readFile, rm, stat, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { isDeepStrictEqual, promisify } from 'node:util'
import { buildTunConfig } from '@metacubexd/agent'
import { isMap, parse, parseDocument } from 'yaml'

interface Options {
  profiles: ProfileStore
  supervisor: Pick<MihomoSupervisor, 'getState' | 'validate'>
  getHelperState: TunRuntime['getHelperState']
  homeDir: string
  activeConfigPath: string
  routeExclusions: (id: string) => boolean | undefined
  mixedPort: number
  ownsPorts?: typeof ownsPorts
}

async function ownsPorts(pid: number, ports: number[]) {
  // On Darwin netstat reports the owning PID even for the helper's root child.
  const { stdout } = await promisify(execFile)(
    '/usr/sbin/netstat',
    ['-anv', '-p', 'tcp'],
    { timeout: 3000, maxBuffer: 32 << 20 },
  )
  const seen = new Set<number>()
  for (const line of stdout.split('\n')) {
    const fields = line.trim().split(/\s+/)
    if (fields[5] !== 'LISTEN') continue
    const port = Number(fields[3]?.split('.').pop())
    if (!ports.includes(port)) continue
    if (Number(fields[10]?.split(':').pop()) !== pid) return false
    seen.add(port)
  }
  return seen.size === ports.length
}

type Config = Record<string, unknown>
function fixed(config: Config) {
  const {
    proxies: _nodes,
    'proxy-groups': _groups,
    rules: _rules,
    'sub-rules': _subs,
    ...rest
  } = config
  // Profiles often keep reusable YAML anchors alongside their rules. Their
  // resolved values are still compared wherever a fixed setting uses them.
  return Object.fromEntries(
    Object.entries(rest).filter(
      ([k]) => !k.endsWith('-anchor') && !k.startsWith('x-'),
    ),
  )
}

interface Provider {
  type: string
  url?: string
  path?: string
}
async function requireCaches(home: string, config: Config) {
  const providers = (config['rule-providers'] ?? {}) as Record<string, Provider>
  for (const item of Object.values(providers)) {
    if (item.type === 'inline') continue
    // Match mihomo's default rule cache filename. A successful PUT alone
    // doesn't imply that HTTP providers have finished their initial fetch.
    const path =
      item.path ??
      (item.url &&
        join('rules', createHash('md5').update(item.url).digest('hex')))
    const info = path && (await stat(resolve(home, path)).catch(() => null))
    if (!info || !info.isFile() || !info.size)
      throw new Error('TUN refresh requires cached rule providers')
  }
  return Object.keys(providers)
}

export function createTunRefresh(opts: Options) {
  const { profiles, supervisor, homeDir, activeConfigPath, mixedPort } = opts
  return async (id: string, stack: string) => {
    if ((await profiles.getActiveId()) !== id) return
    const { content } = await profiles.compose(id)
    const original = await readFile(activeConfigPath, 'utf8')
    const current: Config = parse(original, { merge: true })
    const doc = parseDocument(content)
    if (doc.errors.length || !isMap(doc.contents))
      throw new Error('Invalid subscription YAML')
    const { externalController, secret } = supervisor.getState()
    const port = Number(/^127\.0\.0\.1:(\d+)$/.exec(externalController)?.[1])
    if (!port || !secret)
      throw new Error('TUN refresh requires a managed local controller')
    doc.set('external-controller', externalController)
    doc.set('secret', secret)
    doc.set('mixed-port', mixedPort)
    for (const key of ['port', 'socks-port', 'redir-port', 'tproxy-port']) {
      if (doc.get(key) === mixedPort) doc.delete(key)
    }
    const choice = opts.routeExclusions(id)
    const excludes = choice
      ? doc.toJS()?.tun?.['route-exclude-address']
      : undefined
    const tun = buildTunConfig({ stack })
    doc.set(
      'tun',
      excludes == null ? tun : { ...tun, 'route-exclude-address': excludes },
    )
    const body = doc.toString()
    const next: Config = parse(body, { merge: true })
    if (isDeepStrictEqual(current, next)) return
    if (
      !isDeepStrictEqual(fixed(current), fixed(next)) ||
      Object.keys(next['proxy-providers'] ?? {}).length
    )
      throw new Error(
        'TUN refresh deferred. Review changes and apply the profile manually.',
      )
    const providers = await requireCaches(homeDir, next)
    const groups = (next['proxy-groups'] ?? []) as {
      name: string
      type: string
      proxies?: string[]
    }[]
    const selected = new Map<string, string>()
    const candidate = join(homeDir, `.refresh-${randomUUID()}.yaml`)
    try {
      await writeFile(candidate, body, { mode: 0o600, flag: 'wx' })
      if (!(await supervisor.validate(candidate)).valid)
        throw new Error('TUN refresh validation failed')
      await profiles.setActiveIfCurrent(id, content, async (publish) => {
        const owner = await opts.getHelperState()
        if (owner?.status !== 'running' || !owner.pid)
          throw new Error('TUN refresh needs a running, up-to-date helper')
        const verify = async () => {
          const state = await opts.getHelperState()
          if (
            state?.status !== 'running' ||
            !state.pid ||
            state.pid !== owner.pid ||
            !(await (opts.ownsPorts ?? ownsPorts)(state.pid, [port, mixedPort]))
          )
            throw new Error('TUN controller owner changed')
        }
        const request = async (path: string, file?: string) => {
          return fetch(`http://${externalController}${path}`, {
            method: file ? 'PUT' : 'GET',
            redirect: 'error',
            signal: AbortSignal.timeout(15000),
            headers: {
              Authorization: `Bearer ${secret}`,
              'Content-Type': 'application/json',
              Connection: 'close',
            },
            body: file ? JSON.stringify({ path: file }) : undefined,
          })
        }
        async function get<T>(path: string): Promise<T> {
          const res = await request(path)
          if (!res.ok) throw new Error('TUN controller read failed')
          return (await res.json()) as T
        }
        async function check(config: Config) {
          await verify()
          const live = await get<{
            tun?: { enable: boolean }
            'mixed-port': number
            mode: string
            ipv6: boolean
          }>('/configs')
          if (
            !live.tun?.enable ||
            live['mixed-port'] !== mixedPort ||
            live.mode?.toLowerCase() !==
              String(config.mode ?? 'rule').toLowerCase() ||
            ('ipv6' in config && live.ipv6 !== config.ipv6)
          )
            throw new Error('TUN runtime changed')
          if (providers.length) {
            const loaded = await get<{
              providers: Record<string, { ruleCount: number }>
            }>('/providers/rules')
            if (
              providers.some(
                (name) => !(Number(loaded.providers?.[name]?.ruleCount) > 0),
              )
            )
              throw new Error('TUN rule providers are not ready')
          }
          if (groups.length) {
            const { proxies } = await get<{
              proxies: Record<string, { type: string; now?: string }>
            }>('/proxies')
            for (const group of groups) {
              const active = proxies[group.name]
              if (group.type !== 'select') continue
              if (config === next && active?.type !== 'Selector')
                throw new Error('TUN selector missing after reload')
              const choice = selected.get(group.name)
              if (choice && choice !== active?.now)
                throw new Error('TUN selector changed during reload')
              if (
                config === current &&
                active?.type === 'Selector' &&
                active.now
              ) {
                if (group.proxies && !group.proxies.includes(active.now))
                  throw new Error('TUN refresh would remove a selected proxy')
                selected.set(group.name, active.now)
              }
            }
          }
          if (Array.isArray(config.rules)) {
            const result = await get<{ rules?: unknown[] }>('/rules')
            if (result.rules?.length !== config.rules.length)
              throw new Error('TUN rules are not ready')
          }
        }
        await check(current)
        if (
          choice !== opts.routeExclusions(id) ||
          (await readFile(activeConfigPath, 'utf8')) !== original ||
          (await readFile(candidate, 'utf8')) !== body
        )
          throw new Error('TUN configuration changed during validation')
        const reload = (path: string) => request('/configs?force=true', path)
        const response = await reload(candidate)
        if (response.status !== 204) throw new Error('TUN reload rejected')
        try {
          await check(next)
          if ((await readFile(activeConfigPath, 'utf8')) !== original)
            throw new Error('TUN runtime file changed')
          await publish(body)
        } catch (error) {
          // Never restart on failure. The known good file remains in place
          // until both the reload and the read-back have succeeded.
          await verify()
          if (
            (await readFile(activeConfigPath, 'utf8')) !== original ||
            (await reload(activeConfigPath)).status !== 204
          )
            throw new Error(
              'Cannot confirm TUN rollback. Check the running profile.',
            )
          await check(current)
          throw error
        }
      })
    } finally {
      await rm(candidate, { force: true })
    }
  }
}
