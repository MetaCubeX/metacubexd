import type { ProfileStore } from './types'
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createWebdavClient } from './webdav'

export class BackupBusyError extends Error {
  constructor() {
    super('Backup is busy')
    this.name = 'BackupBusyError'
  }
}

export interface BackupPlan {
  enabled: true
  intervalHours: number
  retention: number
  webdav: { url: string; username: string; password: string; dir?: string }
  uiSettings?: unknown
}

interface State {
  plan: BackupPlan
  nextAt: number
  lastSuccess?: number
  lastError?: string
  history: string[]
}

const HISTORY_NAME =
  /^metacubexd-backup-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z-[a-f0-9-]{36}\.json$/
export const isHistoryName = (name: string) => HISTORY_NAME.test(name)

export function backupPath(
  dir?: string,
  filename = 'metacubexd-backup.json',
): string {
  const prefix = dir?.replace(/\/+$/, '') ?? ''
  return prefix ? `${prefix}/${filename}` : filename
}

export async function buildBackup(
  profiles: Pick<ProfileStore, 'list' | 'read'>,
  uiSettings?: unknown,
) {
  const metas = await profiles.list()
  return JSON.stringify({
    version: 1,
    profiles: await Promise.all(
      metas.map(async (meta) => ({
        meta,
        content: await profiles.read(meta.id),
      })),
    ),
    ...(uiSettings !== undefined ? { uiSettings } : {}),
  })
}

export function validBackupPlan(input: unknown): input is BackupPlan {
  if (!input || typeof input !== 'object') return false
  const p = input as Partial<BackupPlan>
  if (
    p.enabled !== true ||
    typeof p.intervalHours !== 'number' ||
    !Number.isInteger(p.intervalHours) ||
    p.intervalHours < 1 ||
    p.intervalHours > 720 ||
    typeof p.retention !== 'number' ||
    !Number.isInteger(p.retention) ||
    p.retention < 0 ||
    p.retention > 365
  )
    return false
  const w = p.webdav
  if (
    !w ||
    typeof w.url !== 'string' ||
    typeof w.username !== 'string' ||
    typeof w.password !== 'string' ||
    (w.dir !== undefined && typeof w.dir !== 'string')
  )
    return false
  try {
    const url = new URL(w.url)
    return (
      ['https:', 'http:'].includes(url.protocol) &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash
    )
  } catch {
    return false
  }
}

export function createBackupScheduler(deps: {
  homeDir: string
  profiles: Pick<ProfileStore, 'list' | 'read'>
  now?: () => number
  client?: typeof createWebdavClient
}) {
  const now = deps.now ?? Date.now
  const makeClient = deps.client ?? createWebdavClient
  const path = join(deps.homeDir, 'webdav-backup-schedule.json')
  let timer: ReturnType<typeof setInterval> | undefined
  let busy = false
  let failures = 0

  async function load(): Promise<State | undefined> {
    try {
      return JSON.parse(await readFile(path, 'utf8')) as State
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return
      throw err
    }
  }

  async function save(state: State) {
    await mkdir(deps.homeDir, { recursive: true })
    const temp = `${path}.${randomUUID()}`
    try {
      await writeFile(temp, JSON.stringify(state), { mode: 0o600, flag: 'wx' })
      await rename(temp, path)
    } finally {
      await rm(temp, { force: true })
    }
  }

  async function status() {
    const s = await load()
    return {
      enabled: !!s,
      busy,
      intervalHours: s?.plan.intervalHours ?? 24,
      retention: s?.plan.retention ?? 30,
      nextAt: s?.nextAt ?? null,
      lastSuccess: s?.lastSuccess ?? null,
      lastError: s?.lastError ?? null,
      history: s?.history ?? [],
    }
  }

  async function configure(plan: BackupPlan | null) {
    if (busy) throw new BackupBusyError()
    busy = true
    try {
      if (!plan) {
        await rm(path, { force: true })
        failures = 0
        return
      }
      if (!validBackupPlan(plan)) throw new Error('Invalid backup plan')
      const previous = await load()
      const same =
        previous &&
        previous.plan.webdav.url === plan.webdav.url &&
        previous.plan.webdav.username === plan.webdav.username &&
        (previous.plan.webdav.dir ?? '') === (plan.webdav.dir ?? '')
      await save({
        plan,
        nextAt: now() + plan.intervalHours * 3_600_000,
        history: same ? previous.history : [],
        ...(same && previous.lastSuccess !== undefined
          ? { lastSuccess: previous.lastSuccess }
          : {}),
      })
      failures = 0
    } finally {
      busy = false
    }
  }

  async function tick() {
    if (busy) return
    busy = true
    try {
      const s = await load()
      if (!s || !validBackupPlan(s.plan) || now() < s.nextAt) return
      const { webdav, uiSettings, intervalHours, retention } = s.plan
      const client = makeClient(webdav)
      try {
        const body = await buildBackup(deps.profiles, uiSettings)
        if (webdav.dir) await client.mkcol(webdav.dir).catch(() => {})
        const name = `metacubexd-backup-${new Date(now()).toISOString().replace(/[:.]/g, '-')}-${randomUUID()}.json`
        await client.put(backupPath(webdav.dir, name), body)
        s.history = [...s.history, name]
        await save(s)
        await client.put(backupPath(webdav.dir), body)
        s.lastSuccess = now()
        s.nextAt = now() + intervalHours * 3_600_000
        delete s.lastError
        failures = 0
      } catch {
        failures++
        s.lastError = 'Scheduled WebDAV backup failed'
        s.nextAt =
          now() +
          Math.min(
            intervalHours * 60,
            [5, 15, 60][Math.min(failures - 1, 2)]!,
          ) *
            60_000
        await save(s)
        return
      }
      await save(s)
      // Cleanup failures must not trigger extra uploads or mark a successful
      // snapshot as failed. Retry pruning on the next normal backup.
      try {
        if (retention > 0) {
          while (s.history.length > retention) {
            const old = s.history[0]!
            if (!isHistoryName(old)) throw new Error('Invalid history entry')
            await client.remove(backupPath(webdav.dir, old))
            s.history.shift()
            await save(s)
          }
        }
      } catch {
        s.lastError = 'Backup succeeded; history cleanup failed'
        await save(s)
      }
    } finally {
      busy = false
    }
  }

  return {
    status,
    configure,
    tick,
    start() {
      if (timer !== undefined) return
      const run = () => {
        void tick().catch(() =>
          console.error('[backup] scheduled backup state error'),
        )
      }
      timer = setInterval(run, 60_000)
      run()
    },
    stop() {
      if (timer !== undefined) clearInterval(timer)
      timer = undefined
    },
  }
}

export type BackupScheduler = ReturnType<typeof createBackupScheduler>
