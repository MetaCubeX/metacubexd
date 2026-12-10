/**
 * Per-OS elevation runner used by the privileged-helper installer.
 *
 * The installer generates a platform-specific install/uninstall *script* and
 * hands it here for ONE elevation prompt. macOS uses osascript, Linux uses
 * pkexec, Windows uses UAC via PowerShell `Start-Process -Verb RunAs`.
 */

import type { ExecFn } from './shell'
import { Buffer } from 'node:buffer'
import { randomUUID } from 'node:crypto'
import {
  unlinkSync as nodeUnlinkSync,
  writeFileSync as nodeWriteFileSync,
} from 'node:fs'
import { tmpdir as nodeTmpdir } from 'node:os'
import { join as nodeJoin } from 'node:path'
import { psQuote, shQuote, windowsSystemRoot } from './shell'

export type { ExecFn } from './shell'

/** Minimal fs surface the Windows temp-script path needs. */
export interface ElevateFs {
  writeFileSync: (path: string, data: string) => void
  unlinkSync: (path: string) => void
  tmpdir: () => string
  join: (...parts: string[]) => string
}

export interface CreateHelperElevateOptions {
  platform: NodeJS.Platform
  exec: ExecFn
  /** Injected fs; defaults to node:fs + os.tmpdir + path.join. */
  fs?: ElevateFs
  /** Override the temp .ps1 basename (tests); defaults to a random UUID name. */
  tempName?: () => string
}

const defaultFs: ElevateFs = {
  writeFileSync: nodeWriteFileSync,
  unlinkSync: nodeUnlinkSync,
  tmpdir: nodeTmpdir,
  join: nodeJoin,
}

export function createHelperElevate(
  opts: CreateHelperElevateOptions,
): (script: string) => Promise<{ stdout: string; stderr: string }> {
  const { platform, exec } = opts
  const fs = opts.fs ?? defaultFs
  const tempName = opts.tempName ?? (() => `mcxd-elevate-${randomUUID()}.ps1`)

  return async (script: string) => {
    switch (platform) {
      case 'darwin': {
        const escaped = script.replaceAll('\\', '\\\\').replaceAll('"', '\\"')
        return exec(
          `osascript -e ${shQuote(
            `do shell script "${escaped}" with administrator privileges`,
          )}`,
        )
      }
      case 'linux': {
        return exec(`pkexec /bin/bash -c ${shQuote(script)}`)
      }
      case 'win32': {
        const tmpPath = fs.join(fs.tmpdir(), tempName())
        fs.writeFileSync(tmpPath, `\uFEFF${script}`)
        const root = windowsSystemRoot()
        const powershell = `${root}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`
        const args = `-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "${tmpPath}"`
        const command = [
          "$ErrorActionPreference = 'Stop'",
          `$process = Start-Process -FilePath ${psQuote(powershell)} -ArgumentList ${psQuote(args)} -Verb RunAs -Wait -PassThru -WindowStyle Hidden`,
          'exit $process.ExitCode',
        ].join('\n')
        try {
          return await exec(
            `"${powershell}" -NoProfile -NonInteractive -EncodedCommand ${Buffer.from(command, 'utf16le').toString('base64')}`,
          )
        } finally {
          try {
            fs.unlinkSync(tmpPath)
          } catch {
            /* best-effort cleanup */
          }
        }
      }
      default:
        throw new Error(`unsupported platform for helper elevate: ${platform}`)
    }
  }
}
