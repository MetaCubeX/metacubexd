import { Buffer } from 'node:buffer'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { unzipEntry } from './unzip-entry'

describe('unzipEntry', () => {
  it('uses bsdtar (`tar -xf`) on Windows', async () => {
    const execFile = vi.fn(async (cmd: string, args: string[]) => {
      expect(cmd).toBe('tar')
      expect(args[0]).toBe('-xf')
      expect(args[2]).toBe('-C')
      const dir = args[3]!
      const entry = args[4]!
      await mkdir(dirname(join(dir, entry)), { recursive: true })
      await writeFile(join(dir, entry), Buffer.from('win-binary'))
    })

    const out = await unzipEntry(Buffer.from('fake-zip'), 'mihomo.exe', {
      platform: 'win32',
      execFile,
    })
    expect(out.toString('utf8')).toBe('win-binary')
    expect(execFile).toHaveBeenCalledOnce()
  })

  it('uses `unzip -o` on POSIX platforms', async () => {
    const execFile = vi.fn(async (cmd: string, args: string[]) => {
      expect(cmd).toBe('unzip')
      expect(args[0]).toBe('-o')
      const entry = args[2]!
      expect(args[3]).toBe('-d')
      const dir = args[4]!
      await writeFile(join(dir, entry), Buffer.from('posix-binary'))
    })

    const out = await unzipEntry(Buffer.from('fake-zip'), 'mihomo', {
      platform: 'linux',
      execFile,
    })
    expect(out.toString('utf8')).toBe('posix-binary')
    expect(execFile).toHaveBeenCalledOnce()
  })
})
