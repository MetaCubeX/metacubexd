import type { KernelManager, MihomoSupervisor } from '@metacubexd/agent/types'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  fetchKernel as defaultFetchKernel,
  isVersionTag,
  listMihomoVersions,
  MIHOMO_VERSION,
} from '@metacubexd/agent'

/** Download a mihomo release tag into destDir; returns the extracted binary path. */
export type FetchKernelFn = (
  os: string,
  arch: string,
  destDir: string,
  deps: { version: string },
) => Promise<{ binPath: string }>

/** List installable mihomo kernel tags, newest first. */
export type ListVersionsFn = () => Promise<string[]>

/** Persist the resolved binary path so a cold start picks the same kernel. */
export type WriteOverrideFn = (path: string, binPath: string) => Promise<void>

export interface KernelManagerOptions {
  /** The live kernel supervisor — switched via setBinaryPath + restart. */
  supervisor: MihomoSupervisor
  /** process.platform (linux/darwin/win32). */
  os: string
  /** process.arch (x64/arm64). */
  arch: string
  /** Root dir for downloaded kernels; each version lands in <kernelsDir>/<version>. */
  kernelsDir: string
  /** Settings file read at boot as the binary override (cold-start persistence). */
  overridePath: string
  /** Injected downloader; defaults to the agent's fetchKernel. */
  fetchKernel?: FetchKernelFn
  /** Injected version lister; defaults to the agent's listMihomoVersions. */
  listVersions?: ListVersionsFn
  /** Optional token for authenticated GitHub Releases metadata requests. */
  githubToken?: string
  /** Injected override writer; defaults to fs.writeFile (utf8). */
  writeOverride?: WriteOverrideFn
  /** Optional callback invoked when a new binary path is active (updates TUN runtime). */
  onBinarySwitched?: (binPath: string) => void
  /** Optional owner-aware restart hook (preserves TUN mode when active). */
  restartKernel?: () => Promise<void>
}

const defaultWriteOverride: WriteOverrideFn = (path, binPath) =>
  writeFile(path, binPath, 'utf8')

/**
 * Build the desktop KernelManager: enumerate installable mihomo versions and
 * switch the active kernel binary.
 */
export function createKernelManager(opts: KernelManagerOptions): KernelManager {
  const fetchKernel = opts.fetchKernel ?? defaultFetchKernel
  const listVersions =
    opts.listVersions ??
    (() => listMihomoVersions({ githubToken: opts.githubToken }))
  const writeOverride = opts.writeOverride ?? defaultWriteOverride

  return {
    async listVersions() {
      const versions = await listVersions()
      return {
        versions,
        current: opts.supervisor.getState().version,
        bundled: MIHOMO_VERSION,
      }
    },
    async switch(version) {
      if (!isVersionTag(version)) {
        throw new Error(`kernel-manager: invalid version tag: ${version}`)
      }
      const destDir = join(opts.kernelsDir, version)
      const { binPath } = await fetchKernel(opts.os, opts.arch, destDir, {
        version,
      })
      // Persist for cold start BEFORE the live swap so a crash mid-restart still
      // boots the newly downloaded kernel next time.
      await writeOverride(opts.overridePath, binPath)
      opts.supervisor.setBinaryPath(binPath)
      opts.onBinarySwitched?.(binPath)
      if (opts.restartKernel) {
        await opts.restartKernel()
      } else {
        await opts.supervisor.restart()
      }
    },
  }
}
