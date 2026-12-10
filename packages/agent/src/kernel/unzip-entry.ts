import type { Buffer } from 'node:buffer'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

export interface UnzipEntryDeps {
  platform?: NodeJS.Platform
  execFile?: (cmd: string, args: string[]) => Promise<unknown>
}

/**
 * Extract a single entry from a `.zip` buffer using the platform's built-in
 * extractor: Windows ships `bsdtar` (`tar -xf`), while macOS/Linux ship `unzip`.
 */
export async function unzipEntry(
  buf: Buffer,
  entry: string,
  deps: UnzipEntryDeps = {},
): Promise<Buffer> {
  const platform = deps.platform ?? process.platform
  const runExecFile =
    deps.execFile ?? ((cmd: string, args: string[]) => execFileAsync(cmd, args))
  const dir = await mkdtemp(join(tmpdir(), 'mcxd-unzip-'))
  const zipPath = join(dir, 'archive.zip')
  try {
    await writeFile(zipPath, buf)
    if (platform === 'win32') {
      await runExecFile('tar', ['-xf', zipPath, '-C', dir, entry])
    } else {
      await runExecFile('unzip', ['-o', zipPath, entry, '-d', dir])
    }
    return await readFile(join(dir, entry))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}
