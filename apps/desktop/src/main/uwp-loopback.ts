import type { ExecFileFn } from './helper/shell'
import { execFile as nodeExecFile } from 'node:child_process'
import { promisify } from 'node:util'

export type { ExecFileFn } from './helper/shell'

const defaultExecFile: ExecFileFn = promisify(nodeExecFile)

export interface UwpLoopbackOptions {
  /** Defaults to process.platform. */
  platform?: NodeJS.Platform
  /** Argument-array runner: package names never pass through a shell. */
  execFile?: ExecFileFn
}

export interface UwpLoopback {
  /** Raw `CheckNetIsolation LoopbackExempt -s` stdout (currently exempted apps). */
  list: () => Promise<string>
  /** Add a loopback exemption for the given package family name. */
  exempt: (packageFamilyName: string) => Promise<void>
  /** Remove the loopback exemption for the given package family name. */
  remove: (packageFamilyName: string) => Promise<void>
}

export function createUwpLoopback(opts: UwpLoopbackOptions = {}): UwpLoopback {
  const platform = opts.platform ?? process.platform
  const execFile = opts.execFile ?? defaultExecFile

  function ensureWindows(): void {
    if (platform !== 'win32') {
      throw new Error(
        `UWP loopback exemption is Windows-only (CheckNetIsolation); ` +
          `unsupported platform: ${platform}`,
      )
    }
  }

  function ensurePackage(packageFamilyName: string): string {
    const pkg = packageFamilyName.trim()
    if (pkg.length === 0 || /\s/.test(pkg)) {
      throw new Error('a non-empty package name is required')
    }
    return pkg
  }

  return {
    async list() {
      ensureWindows()
      const { stdout } = await execFile('CheckNetIsolation', [
        'LoopbackExempt',
        '-s',
      ])
      return stdout
    },
    async exempt(packageFamilyName) {
      ensureWindows()
      const pkg = ensurePackage(packageFamilyName)
      await execFile('CheckNetIsolation', ['LoopbackExempt', '-a', `-n=${pkg}`])
    },
    async remove(packageFamilyName) {
      ensureWindows()
      const pkg = ensurePackage(packageFamilyName)
      await execFile('CheckNetIsolation', ['LoopbackExempt', '-d', `-n=${pkg}`])
    },
  }
}
