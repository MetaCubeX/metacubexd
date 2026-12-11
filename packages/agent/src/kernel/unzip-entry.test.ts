import { Buffer } from 'node:buffer'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { crc32 } from 'node:zlib'
import { describe, expect, it, vi } from 'vitest'
import { resolveWindowsTar, unzipEntry } from './unzip-entry'

/** Build a minimal stored (method 0) ZIP archive containing a single entry. */
function makeSingleEntryZip(entryName: string, content: Buffer): Buffer {
  const nameBuf = Buffer.from(entryName, 'utf8')
  const crc = crc32(content) >>> 0

  const localHeader = Buffer.alloc(30)
  localHeader.writeUInt32LE(0x04034b50, 0) // local file header signature
  localHeader.writeUInt16LE(20, 4) // version needed to extract
  localHeader.writeUInt16LE(0, 6) // flags
  localHeader.writeUInt16LE(0, 8) // compression: store
  localHeader.writeUInt32LE(crc, 14)
  localHeader.writeUInt32LE(content.length, 18)
  localHeader.writeUInt32LE(content.length, 22)
  localHeader.writeUInt16LE(nameBuf.length, 26)
  localHeader.writeUInt16LE(0, 28)

  const cdOffset = localHeader.length + nameBuf.length + content.length

  const cdHeader = Buffer.alloc(46)
  cdHeader.writeUInt32LE(0x02014b50, 0) // central directory header signature
  cdHeader.writeUInt16LE(20, 4) // version made by
  cdHeader.writeUInt16LE(20, 6) // version needed
  cdHeader.writeUInt16LE(0, 8) // flags
  cdHeader.writeUInt16LE(0, 10) // compression: store
  cdHeader.writeUInt32LE(crc, 16)
  cdHeader.writeUInt32LE(content.length, 20)
  cdHeader.writeUInt32LE(content.length, 24)
  cdHeader.writeUInt16LE(nameBuf.length, 28)
  cdHeader.writeUInt32LE(0, 42) // local header offset

  const cdSize = cdHeader.length + nameBuf.length

  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0) // end of central directory signature
  eocd.writeUInt16LE(1, 8) // entries on this disk
  eocd.writeUInt16LE(1, 10) // total entries
  eocd.writeUInt32LE(cdSize, 12)
  eocd.writeUInt32LE(cdOffset, 16)

  return Buffer.concat([localHeader, nameBuf, content, cdHeader, nameBuf, eocd])
}

describe('resolveWindowsTar', () => {
  it('uses SystemRoot, SYSTEMROOT, or WINDIR and falls back to C:\\Windows', () => {
    expect(resolveWindowsTar({ SystemRoot: 'D:\\Windows' })).toBe(
      'D:\\Windows\\System32\\tar.exe',
    )
    expect(resolveWindowsTar({ SYSTEMROOT: 'C:\\WINNT' })).toBe(
      'C:\\WINNT\\System32\\tar.exe',
    )
    expect(resolveWindowsTar({ WINDIR: 'E:\\Windows' })).toBe(
      'E:\\Windows\\System32\\tar.exe',
    )
    expect(resolveWindowsTar({})).toBe('C:\\Windows\\System32\\tar.exe')
  })
})

describe('unzipEntry', () => {
  it('uses Windows System32 bsdtar (`%SystemRoot%\\System32\\tar.exe -xf`) on Windows', async () => {
    const execFile = vi.fn(async (cmd: string, args: string[]) => {
      expect(cmd).toBe('D:\\Windows\\System32\\tar.exe')
      expect(args[0]).toBe('-xf')
      expect(args[2]).toBe('-C')
      const dir = args[3]!
      const entry = args[4]!
      await mkdir(dirname(join(dir, entry)), { recursive: true })
      await writeFile(join(dir, entry), Buffer.from('win-binary'))
    })

    const out = await unzipEntry(Buffer.from('fake-zip'), 'mihomo.exe', {
      platform: 'win32',
      env: { SystemRoot: 'D:\\Windows' },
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

  it('extracts both flat and nested entries from a real zip archive on the host OS', async () => {
    const flatPayload = Buffer.from('mihomo-arm64-binary')
    const flatZip = makeSingleEntryZip('mihomo-windows-arm64.exe', flatPayload)
    expect(await unzipEntry(flatZip, 'mihomo-windows-arm64.exe')).toEqual(
      flatPayload,
    )

    const nestedPayload = Buffer.from('wintun-arm64-dll')
    const nestedZip = makeSingleEntryZip(
      'wintun/bin/arm64/wintun.dll',
      nestedPayload,
    )
    expect(await unzipEntry(nestedZip, 'wintun/bin/arm64/wintun.dll')).toEqual(
      nestedPayload,
    )
  })
})
