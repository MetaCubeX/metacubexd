import type { Buffer } from 'node:buffer'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, win32 } from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

export interface UnzipEntryDeps {
  platform?: NodeJS.Platform
  env?: NodeJS.ProcessEnv
  execFile?: (cmd: string, args: string[]) => Promise<unknown>
}

/**
 * Resolve Windows's built-in bsdtar (`%SystemRoot%\System32\tar.exe`).
 *
 * Calling bare `tar` on Windows breaks whenever Git Bash / MSYS2 / Cygwin sits
 * ahead of System32 in PATH (e.g. `shell: bash` steps on GitHub Actions):
 * GNU tar cannot extract `.zip` archives and misinterprets `C:\...` drive
 * letters as remote hosts (`tar: Cannot connect to C: resolve failed`).
 */
export function resolveWindowsTar(
  env: NodeJS.ProcessEnv = process.env,
): string {
  const systemRoot =
    env.SystemRoot ||
    env.SYSTEMROOT ||
    env.WINDIR ||
    env.windir ||
    'C:\\Windows'
  return win32.join(systemRoot, 'System32', 'tar.exe')
}

/**
 * Extract a single entry from a `.zip` buffer using the platform's built-in
 * extractor: Windows ships `bsdtar` (`%SystemRoot%\System32\tar.exe -xf`),
 * while macOS/Linux ship `unzip`.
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
      await runExecFile(resolveWindowsTar(deps.env), [
        '-xf',
        zipPath,
        '-C',
        dir,
        entry,
      ])
    } else {
      await runExecFile('unzip', ['-o', zipPath, entry, '-d', dir])
    }
    return await readFile(join(dir, entry))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}
