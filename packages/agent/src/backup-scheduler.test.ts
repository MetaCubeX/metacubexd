import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { createBackupScheduler, validBackupPlan } from './backup-scheduler'

describe('scheduled WebDAV backup', () => {
  it('persists a plan, waits until due, rotates its own snapshots and never returns credentials', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'backup-test-'))
    let time = Date.UTC(2026, 0, 1)
    const put = vi.fn(async (_path: string, _body: string) => {})
    const remove = vi.fn(async (_path: string) => {})
    const client = () => ({
      put,
      remove,
      get: async () => '',
      mkcol: async () => {},
    })
    const deps = {
      homeDir,
      now: () => time,
      client,
      profiles: { list: async () => [], read: async () => '' },
    }
    try {
      let job = createBackupScheduler(deps)
      await job.configure({
        enabled: true,
        intervalHours: 1,
        retention: 1,
        webdav: {
          url: 'https://example.test',
          username: 'user',
          password: 'secret',
          dir: 'backups',
        },
      })
      expect(JSON.stringify(await job.status())).not.toContain('secret')
      if (process.platform !== 'win32') {
        expect(
          (await stat(join(homeDir, 'webdav-backup-schedule.json'))).mode &
            0o777,
        ).toBe(0o600)
      }
      await job.tick()
      expect(put).not.toHaveBeenCalled()
      time += 3_600_000
      job = createBackupScheduler(deps)
      await job.tick()
      expect(put).toHaveBeenCalledTimes(2)
      expect(put.mock.calls[1]![0]).toBe('backups/metacubexd-backup.json')
      time += 3_600_000
      await job.tick()
      expect(remove).toHaveBeenCalledWith(put.mock.calls[0]![0])
      expect((await job.status()).history).toHaveLength(1)
      await job.configure(null)
      expect((await job.status()).enabled).toBe(false)
      await expect(
        readFile(join(homeDir, 'webdav-backup-schedule.json')),
      ).rejects.toThrow()
    } finally {
      await rm(homeDir, { recursive: true, force: true })
    }
  })

  it('backs off after upload failure without overlapping active work', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'backup-retry-'))
    let time = 0
    const put = vi.fn(async () => {
      throw new Error('offline')
    })
    const job = createBackupScheduler({
      homeDir,
      now: () => time,
      profiles: { list: async () => [], read: async () => '' },
      client: () => ({
        put,
        remove: async () => {},
        get: async () => '',
        mkcol: async () => {},
      }),
    })
    try {
      await job.configure({
        enabled: true,
        intervalHours: 1,
        retention: 30,
        webdav: { url: 'https://example.test', username: 'u', password: 'p' },
      })
      time = 3_600_000
      await Promise.all([job.tick(), job.tick()])
      expect(put).toHaveBeenCalledTimes(1)
      expect((await job.status()).nextAt).toBe(time + 300_000)
      await job.tick()
      expect(put).toHaveBeenCalledTimes(1)
      time += 300_000
      await job.tick()
      expect(put).toHaveBeenCalledTimes(2)
      expect((await job.status()).nextAt).toBe(time + 900_000)
    } finally {
      await rm(homeDir, { recursive: true, force: true })
    }
  })

  it('rejects invalid intervals and protocols', () => {
    expect(
      validBackupPlan({ enabled: true, intervalHours: 0, retention: 1 }),
    ).toBe(false)
    expect(
      validBackupPlan({
        enabled: true,
        intervalHours: 1,
        retention: 1,
        webdav: { url: 'file:///etc/passwd', username: '', password: '' },
      }),
    ).toBe(false)
  })
})
