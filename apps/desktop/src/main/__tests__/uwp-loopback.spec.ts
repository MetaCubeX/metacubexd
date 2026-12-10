import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createUwpLoopback } from '../uwp-loopback'

interface ExecResult {
  stdout: string
  stderr: string
}

function makeExecFile(responses: string[] = []) {
  const calls: Array<{ file: string; args: string[] }> = []
  const queue = [...responses]
  const execFile = vi.fn(
    async (file: string, args: string[]): Promise<ExecResult> => {
      calls.push({ file, args })
      return { stdout: queue.shift() ?? '', stderr: '' }
    },
  )
  return { execFile, calls }
}

const LIST_OUTPUT = [
  'List Loopback Exempted AppContainers',
  '',
  '[1] -----------------------------------------------------------------',
  '    Name: microsoft.windowscommunicationsapps_8wekyb3d8bbwe',
  '    AppContainer Name: microsoft.windowscommunicationsapps_8wekyb3d8bbwe',
  '    SID: S-1-15-2-...',
  '',
].join('\r\n')

describe('createUwpLoopback', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
  })

  describe('windows (win32)', () => {
    it('list() runs CheckNetIsolation LoopbackExempt -s via execFile', async () => {
      const { execFile, calls } = makeExecFile([LIST_OUTPUT])
      const uwp = createUwpLoopback({ platform: 'win32', execFile })

      const out = await uwp.list()

      expect(calls).toEqual([
        { file: 'CheckNetIsolation', args: ['LoopbackExempt', '-s'] },
      ])
      expect(out).toBe(LIST_OUTPUT)
    })

    it('exempt(pkg) runs CheckNetIsolation LoopbackExempt -a -n=<pkg>', async () => {
      const { execFile, calls } = makeExecFile()
      const uwp = createUwpLoopback({ platform: 'win32', execFile })

      await uwp.exempt('microsoft.windowscommunicationsapps_8wekyb3d8bbwe')

      expect(calls).toEqual([
        {
          file: 'CheckNetIsolation',
          args: [
            'LoopbackExempt',
            '-a',
            '-n=microsoft.windowscommunicationsapps_8wekyb3d8bbwe',
          ],
        },
      ])
    })

    it('remove(pkg) runs CheckNetIsolation LoopbackExempt -d -n=<pkg>', async () => {
      const { execFile, calls } = makeExecFile()
      const uwp = createUwpLoopback({ platform: 'win32', execFile })

      await uwp.remove('microsoft.windowscommunicationsapps_8wekyb3d8bbwe')

      expect(calls).toEqual([
        {
          file: 'CheckNetIsolation',
          args: [
            'LoopbackExempt',
            '-d',
            '-n=microsoft.windowscommunicationsapps_8wekyb3d8bbwe',
          ],
        },
      ])
    })

    it('rejects empty or whitespace-bearing package names without calling execFile', async () => {
      const { execFile, calls } = makeExecFile()
      const uwp = createUwpLoopback({ platform: 'win32', execFile })

      await expect(uwp.exempt('')).rejects.toThrow('package name')
      await expect(uwp.exempt('   ')).rejects.toThrow('package name')
      await expect(uwp.exempt('pkg & calc')).rejects.toThrow('package name')
      await expect(uwp.remove('')).rejects.toThrow('package name')
      expect(calls).toEqual([])
    })
  })

  describe('non-win32 platforms', () => {
    it('list/exempt/remove throw a clear Windows-only error and never call execFile', async () => {
      for (const platform of ['darwin', 'linux'] as const) {
        const { execFile, calls } = makeExecFile()
        const uwp = createUwpLoopback({ platform, execFile })

        await expect(uwp.list()).rejects.toThrow('Windows-only')
        await expect(uwp.exempt('SomePackage_abc')).rejects.toThrow(
          'Windows-only',
        )
        await expect(uwp.remove('SomePackage_abc')).rejects.toThrow(
          'Windows-only',
        )
        expect(calls).toEqual([])
      }
    })
  })

  it('defaults platform to process.platform when omitted', async () => {
    const { execFile } = makeExecFile()
    const uwp = createUwpLoopback({ execFile })
    if (process.platform === 'win32') {
      await expect(uwp.list()).resolves.toBeDefined()
    } else {
      await expect(uwp.list()).rejects.toThrow('Windows-only')
    }
  })
})
