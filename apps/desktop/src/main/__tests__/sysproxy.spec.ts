import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createSystemProxyController } from '../sysproxy'

interface ExecResult {
  stdout: string
  stderr: string
}

interface ExecFileCall {
  file: string
  args: string[]
}

function makeExecFile(responses: string[] = []) {
  const calls: ExecFileCall[] = []
  const queue = [...responses]
  const execFile = vi.fn(
    async (file: string, args: string[]): Promise<ExecResult> => {
      calls.push({ file, args })
      return { stdout: queue.shift() ?? '', stderr: '' }
    },
  )
  return { execFile, calls }
}

const DARWIN_SERVICES = [
  'An asterisk (*) denotes that a network service is disabled.',
  'Wi-Fi',
  '*Bluetooth PAN',
  'Thunderbolt Bridge',
].join('\n')

describe('createSystemProxyController', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
  })

  describe('macOS (darwin)', () => {
    it('enable() sets web/secureweb/socks proxy + state on every enabled service', async () => {
      const { execFile, calls } = makeExecFile([DARWIN_SERVICES])
      const ctrl = createSystemProxyController({
        host: '127.0.0.1',
        port: 7890,
        platform: 'darwin',
        execFile,
      })

      await ctrl.enable()

      expect(calls[0]).toEqual({
        file: 'networksetup',
        args: ['-listallnetworkservices'],
      })
      for (const svc of ['Wi-Fi', 'Thunderbolt Bridge']) {
        expect(calls).toContainEqual({
          file: 'networksetup',
          args: ['-setwebproxy', svc, '127.0.0.1', '7890'],
        })
        expect(calls).toContainEqual({
          file: 'networksetup',
          args: ['-setsecurewebproxy', svc, '127.0.0.1', '7890'],
        })
        expect(calls).toContainEqual({
          file: 'networksetup',
          args: ['-setsocksfirewallproxy', svc, '127.0.0.1', '7890'],
        })
        expect(calls).toContainEqual({
          file: 'networksetup',
          args: ['-setwebproxystate', svc, 'on'],
        })
        expect(calls).toContainEqual({
          file: 'networksetup',
          args: ['-setsecurewebproxystate', svc, 'on'],
        })
        expect(calls).toContainEqual({
          file: 'networksetup',
          args: ['-setsocksfirewallproxystate', svc, 'on'],
        })
      }
      expect(calls.some((c) => c.args.includes('Bluetooth PAN'))).toBe(false)
    })

    it('enable(bypass) sets the proxy bypass domains per service', async () => {
      const { execFile, calls } = makeExecFile([DARWIN_SERVICES])
      const ctrl = createSystemProxyController({
        host: '127.0.0.1',
        port: 7890,
        platform: 'darwin',
        execFile,
      })

      await ctrl.enable(['localhost', '127.0.0.1', '*.local'])

      expect(calls).toContainEqual({
        file: 'networksetup',
        args: [
          '-setproxybypassdomains',
          'Wi-Fi',
          'localhost',
          '127.0.0.1',
          '*.local',
        ],
      })
      expect(calls).toContainEqual({
        file: 'networksetup',
        args: [
          '-setproxybypassdomains',
          'Thunderbolt Bridge',
          'localhost',
          '127.0.0.1',
          '*.local',
        ],
      })
    })

    it('disable() turns the three proxy states off for every enabled service', async () => {
      const { execFile, calls } = makeExecFile([DARWIN_SERVICES])
      const ctrl = createSystemProxyController({
        host: '127.0.0.1',
        port: 7890,
        platform: 'darwin',
        execFile,
      })

      await ctrl.disable()

      for (const svc of ['Wi-Fi', 'Thunderbolt Bridge']) {
        expect(calls).toContainEqual({
          file: 'networksetup',
          args: ['-setwebproxystate', svc, 'off'],
        })
        expect(calls).toContainEqual({
          file: 'networksetup',
          args: ['-setsecurewebproxystate', svc, 'off'],
        })
        expect(calls).toContainEqual({
          file: 'networksetup',
          args: ['-setsocksfirewallproxystate', svc, 'off'],
        })
      }
    })

    it('isEnabled() parses the first service web proxy state', async () => {
      const { execFile, calls } = makeExecFile([
        DARWIN_SERVICES,
        'Enabled: Yes\nServer: 127.0.0.1\nPort: 7890\nAuthenticated Proxy Enabled: 0',
      ])
      const ctrl = createSystemProxyController({
        host: '127.0.0.1',
        port: 7890,
        platform: 'darwin',
        execFile,
      })

      await expect(ctrl.isEnabled()).resolves.toBe(true)
      expect(calls).toContainEqual({
        file: 'networksetup',
        args: ['-getwebproxy', 'Wi-Fi'],
      })
    })

    it('isEnabled() returns false when the first service web proxy is off', async () => {
      const { execFile } = makeExecFile([
        DARWIN_SERVICES,
        'Enabled: No\nServer: \nPort: 0',
      ])
      const ctrl = createSystemProxyController({
        host: '127.0.0.1',
        port: 7890,
        platform: 'darwin',
        execFile,
      })

      await expect(ctrl.isEnabled()).resolves.toBe(false)
    })
  })

  describe('windows (win32)', () => {
    const KEY =
      'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'

    it('enable() writes ProxyServer + ProxyEnable=1 via execFile without a shell', async () => {
      const { execFile, calls } = makeExecFile()
      const ctrl = createSystemProxyController({
        host: '127.0.0.1',
        port: 7890,
        platform: 'win32',
        execFile,
      })

      await ctrl.enable()

      expect(calls).toContainEqual({
        file: 'reg',
        args: [
          'add',
          KEY,
          '/v',
          'ProxyServer',
          '/t',
          'REG_SZ',
          '/d',
          '127.0.0.1:7890',
          '/f',
        ],
      })
      expect(calls).toContainEqual({
        file: 'reg',
        args: [
          'add',
          KEY,
          '/v',
          'ProxyEnable',
          '/t',
          'REG_DWORD',
          '/d',
          '1',
          '/f',
        ],
      })
    })

    it('enable(bypass) passes raw ProxyOverride argument safely via execFile (#2116)', async () => {
      const { execFile, calls } = makeExecFile()
      const ctrl = createSystemProxyController({
        host: '127.0.0.1',
        port: 7890,
        platform: 'win32',
        execFile,
      })

      await ctrl.enable(['localhost', '10.0.0.0/8', '%TEMP%&calc'])

      expect(calls).toContainEqual({
        file: 'reg',
        args: [
          'add',
          KEY,
          '/v',
          'ProxyOverride',
          '/t',
          'REG_SZ',
          '/d',
          'localhost;10.0.0.0/8;%TEMP%&calc;<local>',
          '/f',
        ],
      })
    })

    it('disable() writes ProxyEnable=0 and deletes AutoConfigURL when present', async () => {
      const { execFile, calls } = makeExecFile()
      const ctrl = createSystemProxyController({
        host: '127.0.0.1',
        port: 7890,
        platform: 'win32',
        execFile,
      })

      await ctrl.disable()

      expect(calls).toContainEqual({
        file: 'reg',
        args: [
          'add',
          KEY,
          '/v',
          'ProxyEnable',
          '/t',
          'REG_DWORD',
          '/d',
          '0',
          '/f',
        ],
      })
      expect(calls).toContainEqual({
        file: 'reg',
        args: ['query', KEY, '/v', 'AutoConfigURL'],
      })
      expect(calls).toContainEqual({
        file: 'reg',
        args: ['delete', KEY, '/v', 'AutoConfigURL', '/f'],
      })
    })

    it('isEnabled() queries ProxyEnable and parses 0x1', async () => {
      const { execFile, calls } = makeExecFile([
        '\r\nHKEY_CURRENT_USER\\...\\Internet Settings\r\n    ProxyEnable    REG_DWORD    0x1\r\n',
      ])
      const ctrl = createSystemProxyController({
        host: '127.0.0.1',
        port: 7890,
        platform: 'win32',
        execFile,
      })

      await expect(ctrl.isEnabled()).resolves.toBe(true)
      expect(calls).toContainEqual({
        file: 'reg',
        args: ['query', KEY, '/v', 'ProxyEnable'],
      })
    })

    it('isEnabled() returns false for 0x0', async () => {
      const { execFile } = makeExecFile([
        '\r\n    ProxyEnable    REG_DWORD    0x0\r\n',
      ])
      const ctrl = createSystemProxyController({
        host: '127.0.0.1',
        port: 7890,
        platform: 'win32',
        execFile,
      })

      await expect(ctrl.isEnabled()).resolves.toBe(false)
    })
  })

  describe('linux (GNOME/gsettings)', () => {
    it('enable() sets manual mode + http/https/socks host+port via execFile', async () => {
      const { execFile, calls } = makeExecFile()
      const ctrl = createSystemProxyController({
        host: '127.0.0.1',
        port: 7890,
        platform: 'linux',
        execFile,
      })

      await ctrl.enable()

      expect(calls).toContainEqual({
        file: 'gsettings',
        args: ['set', 'org.gnome.system.proxy', 'mode', 'manual'],
      })
      for (const scheme of ['http', 'https', 'socks']) {
        expect(calls).toContainEqual({
          file: 'gsettings',
          args: [
            'set',
            `org.gnome.system.proxy.${scheme}`,
            'host',
            '127.0.0.1',
          ],
        })
        expect(calls).toContainEqual({
          file: 'gsettings',
          args: ['set', `org.gnome.system.proxy.${scheme}`, 'port', '7890'],
        })
      }
    })

    it('enable(bypass) passes escaped GVariant literal without invoking a shell', async () => {
      const { execFile, calls } = makeExecFile()
      const ctrl = createSystemProxyController({
        host: '127.0.0.1',
        port: 7890,
        platform: 'linux',
        execFile,
      })

      await ctrl.enable(['localhost', '$(id)', "a'b"])

      expect(calls).toContainEqual({
        file: 'gsettings',
        args: [
          'set',
          'org.gnome.system.proxy',
          'ignore-hosts',
          `['localhost', '$(id)', 'a\\'b']`,
        ],
      })
    })

    it('disable() sets mode none', async () => {
      const { execFile, calls } = makeExecFile()
      const ctrl = createSystemProxyController({
        host: '127.0.0.1',
        port: 7890,
        platform: 'linux',
        execFile,
      })

      await ctrl.disable()

      expect(calls).toContainEqual({
        file: 'gsettings',
        args: ['set', 'org.gnome.system.proxy', 'mode', 'none'],
      })
    })

    it('isEnabled() returns true when mode is manual and false for none', async () => {
      const { execFile: execManual, calls } = makeExecFile(["'manual'\n"])
      const ctrlManual = createSystemProxyController({
        host: '127.0.0.1',
        port: 7890,
        platform: 'linux',
        execFile: execManual,
      })
      await expect(ctrlManual.isEnabled()).resolves.toBe(true)
      expect(calls).toContainEqual({
        file: 'gsettings',
        args: ['get', 'org.gnome.system.proxy', 'mode'],
      })

      const { execFile: execNone } = makeExecFile(["'none'\n"])
      const ctrlNone = createSystemProxyController({
        host: '127.0.0.1',
        port: 7890,
        platform: 'linux',
        execFile: execNone,
      })
      await expect(ctrlNone.isEnabled()).resolves.toBe(false)
    })
  })

  describe('pAC / auto-config (setAutoProxy / disableAutoProxy)', () => {
    const PAC_URL = "http://127.0.0.1:7890/proxy.pac?a=1&b='$(id)'"

    describe('macOS (darwin)', () => {
      it('setAutoProxy() points autoproxyurl + turns autoproxystate on per enabled service', async () => {
        const { execFile, calls } = makeExecFile([DARWIN_SERVICES])
        const ctrl = createSystemProxyController({
          host: '127.0.0.1',
          port: 7890,
          platform: 'darwin',
          execFile,
        })

        await ctrl.setAutoProxy(PAC_URL)

        for (const svc of ['Wi-Fi', 'Thunderbolt Bridge']) {
          expect(calls).toContainEqual({
            file: 'networksetup',
            args: ['-setautoproxyurl', svc, PAC_URL],
          })
          expect(calls).toContainEqual({
            file: 'networksetup',
            args: ['-setautoproxystate', svc, 'on'],
          })
        }
      })

      it('disableAutoProxy() and disable() turn autoproxystate off per enabled service', async () => {
        const { execFile, calls } = makeExecFile([
          DARWIN_SERVICES,
          DARWIN_SERVICES,
        ])
        const ctrl = createSystemProxyController({
          host: '127.0.0.1',
          port: 7890,
          platform: 'darwin',
          execFile,
        })

        await ctrl.disableAutoProxy()
        await ctrl.disable()

        for (const svc of ['Wi-Fi', 'Thunderbolt Bridge']) {
          expect(calls).toContainEqual({
            file: 'networksetup',
            args: ['-setautoproxystate', svc, 'off'],
          })
        }
      })
    })

    describe('windows (win32)', () => {
      const KEY =
        'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'

      it('setAutoProxy() writes AutoConfigURL and clears ProxyEnable', async () => {
        const { execFile, calls } = makeExecFile()
        const ctrl = createSystemProxyController({
          host: '127.0.0.1',
          port: 7890,
          platform: 'win32',
          execFile,
        })

        await ctrl.setAutoProxy(PAC_URL)

        expect(calls).toContainEqual({
          file: 'reg',
          args: [
            'add',
            KEY,
            '/v',
            'AutoConfigURL',
            '/t',
            'REG_SZ',
            '/d',
            PAC_URL,
            '/f',
          ],
        })
        expect(calls).toContainEqual({
          file: 'reg',
          args: [
            'add',
            KEY,
            '/v',
            'ProxyEnable',
            '/t',
            'REG_DWORD',
            '/d',
            '0',
            '/f',
          ],
        })
      })

      it('disableAutoProxy() tolerates a missing AutoConfigURL on any Windows locale', async () => {
        // Non-English Windows error message when AutoConfigURL is absent
        const execFile = vi.fn(async (_file: string, args: string[]) => {
          if (args[0] === 'query') {
            throw new Error('错误: 系统找不到指定的注册表项或值。')
          }
          return { stdout: '', stderr: '' }
        })
        const ctrl = createSystemProxyController({
          host: '127.0.0.1',
          port: 7890,
          platform: 'win32',
          execFile,
        })

        await expect(ctrl.disableAutoProxy()).resolves.toBeUndefined()
        expect(execFile).toHaveBeenCalledTimes(1)
        expect(execFile).toHaveBeenCalledWith('reg', [
          'query',
          KEY,
          '/v',
          'AutoConfigURL',
        ])
      })
    })

    describe('linux (GNOME/gsettings)', () => {
      it('setAutoProxy() passes URL directly via execFile without shell quoting issues', async () => {
        const { execFile, calls } = makeExecFile()
        const ctrl = createSystemProxyController({
          host: '127.0.0.1',
          port: 7890,
          platform: 'linux',
          execFile,
        })

        await ctrl.setAutoProxy(PAC_URL)

        expect(calls).toContainEqual({
          file: 'gsettings',
          args: ['set', 'org.gnome.system.proxy', 'mode', 'auto'],
        })
        expect(calls).toContainEqual({
          file: 'gsettings',
          args: ['set', 'org.gnome.system.proxy', 'autoconfig-url', PAC_URL],
        })
      })

      it('disableAutoProxy() and disable() set mode none', async () => {
        const { execFile, calls } = makeExecFile()
        const ctrl = createSystemProxyController({
          host: '127.0.0.1',
          port: 7890,
          platform: 'linux',
          execFile,
        })

        await ctrl.disableAutoProxy()
        await ctrl.disable()

        expect(calls).toContainEqual({
          file: 'gsettings',
          args: ['set', 'org.gnome.system.proxy', 'mode', 'none'],
        })
      })
    })

    describe('unknown platform', () => {
      it('throws on setAutoProxy / disableAutoProxy', async () => {
        const { execFile } = makeExecFile()
        const ctrl = createSystemProxyController({
          host: '127.0.0.1',
          port: 7890,
          platform: 'aix' as NodeJS.Platform,
          execFile,
        })
        await expect(ctrl.setAutoProxy(PAC_URL)).rejects.toThrow(
          'unsupported platform',
        )
        await expect(ctrl.disableAutoProxy()).rejects.toThrow(
          'unsupported platform',
        )
      })
    })
  })

  describe('describe()', () => {
    it('reports the configured port and empty bypass before any enable', () => {
      const { execFile } = makeExecFile()
      const ctrl = createSystemProxyController({
        host: '127.0.0.1',
        port: 7890,
        platform: 'darwin',
        execFile,
      })
      expect(ctrl.describe()).toEqual({ port: 7890, bypass: [] })
    })

    it('reports the last applied bypass after enable(bypass)', async () => {
      const { execFile } = makeExecFile([DARWIN_SERVICES])
      const ctrl = createSystemProxyController({
        host: '127.0.0.1',
        port: 7890,
        platform: 'darwin',
        execFile,
      })
      await ctrl.enable(['localhost', '*.local'])
      expect(ctrl.describe()).toEqual({
        port: 7890,
        bypass: ['localhost', '*.local'],
      })
    })
  })

  describe('unknown platform', () => {
    it('throws a clear error on construction-driven operations', async () => {
      const { execFile } = makeExecFile()
      const ctrl = createSystemProxyController({
        host: '127.0.0.1',
        port: 7890,
        platform: 'aix' as NodeJS.Platform,
        execFile,
      })
      await expect(ctrl.enable()).rejects.toThrow('unsupported platform')
      await expect(ctrl.disable()).rejects.toThrow('unsupported platform')
      await expect(ctrl.isEnabled()).rejects.toThrow('unsupported platform')
    })
  })
})
