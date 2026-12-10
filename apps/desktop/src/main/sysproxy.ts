import type { SystemProxyController } from '@metacubexd/agent/types'
import type { ExecFileFn } from './helper/shell'
import { execFile as nodeExecFile } from 'node:child_process'
import { promisify } from 'node:util'

export type { ExecFileFn } from './helper/shell'

const defaultExecFile: ExecFileFn = promisify(nodeExecFile)

function splitWhitespace(value: string): string[] {
  const fields: string[] = []
  let start = -1
  for (let i = 0; i <= value.length; i++) {
    const whitespace = i === value.length || value[i]!.trim() === ''
    if (!whitespace && start === -1) start = i
    if (whitespace && start !== -1) {
      fields.push(value.slice(start, i))
      start = -1
    }
  }
  return fields
}

/** Escape a string for a GVariant single-quoted element inside `gsettings` `as` arrays. */
function gvariantString(value: string): string {
  return `'${value.replaceAll('\\', '\\\\').replaceAll("'", "\\'")}'`
}

export interface SystemProxyControllerOptions {
  host: string
  port: number
  /** Defaults to process.platform. */
  platform?: NodeJS.Platform
  /** Argument-array runner: OS proxy values never pass through a shell. */
  execFile?: ExecFileFn
}

/**
 * Build a per-OS SystemProxyController that points the system proxy at
 * `host:port`. OS specifics (networksetup / reg / gsettings) live here and
 * execute via `execFile` argument arrays so user-editable bypass/PAC inputs
 * never pass through a shell.
 *
 * NOTE: a system proxy left pointing at a stopped loopback port kills internet
 * for the whole machine — callers MUST disable() on quit.
 */
export function createSystemProxyController(
  opts: SystemProxyControllerOptions,
): SystemProxyController {
  const { host, port } = opts
  const platform = opts.platform ?? process.platform
  const execFile = opts.execFile ?? defaultExecFile
  const networksetup = (...args: string[]) => execFile('networksetup', args)
  const reg = (...args: string[]) => execFile('reg', args)
  const gsettings = (...args: string[]) => execFile('gsettings', args)

  // Last applied bypass list, surfaced via describe().
  let lastBypass: string[] = []

  const describe = () => ({ port, bypass: lastBypass })

  // ---- macOS (networksetup) ----

  // List enabled network services, skipping the informational header line and
  // any '*'-prefixed (disabled) service.
  async function darwinEnabledServices(): Promise<string[]> {
    const { stdout } = await networksetup('-listallnetworkservices')
    return stdout
      .split('\n')
      .slice(1) // drop the "An asterisk (*) denotes..." header
      .map((l) => l.trim())
      .filter((l) => l.length > 0 && !l.startsWith('*'))
  }

  async function darwinEnable(bypass: string[]): Promise<void> {
    const services = await darwinEnabledServices()
    const touched: string[] = []
    try {
      for (const svc of services) {
        touched.push(svc)
        await networksetup('-setwebproxy', svc, host, String(port))
        await networksetup('-setsecurewebproxy', svc, host, String(port))
        await networksetup('-setsocksfirewallproxy', svc, host, String(port))
        if (bypass.length > 0) {
          await networksetup('-setproxybypassdomains', svc, ...bypass)
        }
        await networksetup('-setwebproxystate', svc, 'on')
        await networksetup('-setsecurewebproxystate', svc, 'on')
        await networksetup('-setsocksfirewallproxystate', svc, 'on')
      }
    } catch (error) {
      // A later service/command can fail after earlier ones enabled the proxy.
      // Release every touched listener so a rejected enable is not half applied.
      for (const svc of touched) {
        for (const kind of ['web', 'secureweb', 'socksfirewall']) {
          await networksetup(`-set${kind}proxystate`, svc, 'off').catch(
            () => {},
          )
        }
      }
      throw error
    }
  }

  async function darwinDisable(): Promise<void> {
    const services = await darwinEnabledServices()
    for (const svc of services) {
      await networksetup('-setwebproxystate', svc, 'off')
      await networksetup('-setsecurewebproxystate', svc, 'off')
      await networksetup('-setsocksfirewallproxystate', svc, 'off')
      // Anti-lockout: also clear any PAC/auto-config so quit/disable can never
      // leave the machine pointing at a dead loopback PAC URL.
      await networksetup('-setautoproxystate', svc, 'off')
    }
  }

  async function darwinSetAutoProxy(url: string): Promise<void> {
    const services = await darwinEnabledServices()
    for (const svc of services) {
      await networksetup('-setautoproxyurl', svc, url)
      await networksetup('-setautoproxystate', svc, 'on')
    }
  }

  async function darwinDisableAutoProxy(): Promise<void> {
    const services = await darwinEnabledServices()
    for (const svc of services) {
      await networksetup('-setautoproxystate', svc, 'off')
    }
  }

  async function darwinIsEnabled(): Promise<boolean> {
    const services = await darwinEnabledServices()
    const first = services[0]
    if (!first) return false
    const { stdout } = await networksetup('-getwebproxy', first)
    return stdout.split('\n').some((line) => {
      const separator = line.indexOf(':')
      if (separator === -1) return false
      return (
        line.slice(0, separator).trim().toLowerCase() === 'enabled' &&
        line
          .slice(separator + 1)
          .trim()
          .toLowerCase() === 'yes'
      )
    })
  }

  // ---- Windows (reg via execFile — no cmd.exe shell) ----

  const WIN_KEY =
    'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'

  async function winEnable(bypass: string[]): Promise<void> {
    await reg(
      'add',
      WIN_KEY,
      '/v',
      'ProxyServer',
      '/t',
      'REG_SZ',
      '/d',
      `${host}:${port}`,
      '/f',
    )
    await reg(
      'add',
      WIN_KEY,
      '/v',
      'ProxyEnable',
      '/t',
      'REG_DWORD',
      '/d',
      '1',
      '/f',
    )
    if (bypass.length > 0) {
      const override = [...bypass, '<local>'].join(';')
      await reg(
        'add',
        WIN_KEY,
        '/v',
        'ProxyOverride',
        '/t',
        'REG_SZ',
        '/d',
        override,
        '/f',
      )
    }
  }

  async function winDisable(): Promise<void> {
    await reg(
      'add',
      WIN_KEY,
      '/v',
      'ProxyEnable',
      '/t',
      'REG_DWORD',
      '/d',
      '0',
      '/f',
    )
    // Anti-lockout: also clear any PAC/auto-config URL.
    await winDisableAutoProxy()
  }

  async function winSetAutoProxy(url: string): Promise<void> {
    // PAC and the fixed proxy are mutually exclusive in intent — point
    // AutoConfigURL at the PAC file and turn the manual proxy off.
    await reg(
      'add',
      WIN_KEY,
      '/v',
      'AutoConfigURL',
      '/t',
      'REG_SZ',
      '/d',
      url,
      '/f',
    )
    await reg(
      'add',
      WIN_KEY,
      '/v',
      'ProxyEnable',
      '/t',
      'REG_DWORD',
      '/d',
      '0',
      '/f',
    )
  }

  async function winDisableAutoProxy(): Promise<void> {
    // Check existence before deleting: `reg delete` exits 1 with a locale-specific
    // error message when AutoConfigURL is absent, so matching English stderr text
    // breaks on non-English Windows installs.
    try {
      await reg('query', WIN_KEY, '/v', 'AutoConfigURL')
    } catch {
      return
    }
    await reg('delete', WIN_KEY, '/v', 'AutoConfigURL', '/f')
  }

  async function winIsEnabled(): Promise<boolean> {
    try {
      const { stdout } = await reg('query', WIN_KEY, '/v', 'ProxyEnable')
      return stdout.split('\n').some((line) => {
        const [name, type, value] = splitWhitespace(line)
        return (
          name?.toLowerCase() === 'proxyenable' &&
          type?.toLowerCase() === 'reg_dword' &&
          Number.parseInt(value ?? '', 16) === 1
        )
      })
    } catch {
      return false
    }
  }

  // ---- Linux (GNOME / gsettings via execFile — no shell) ----

  async function linuxEnable(bypass: string[]): Promise<void> {
    await gsettings('set', 'org.gnome.system.proxy', 'mode', 'manual')
    for (const scheme of ['http', 'https', 'socks'] as const) {
      await gsettings('set', `org.gnome.system.proxy.${scheme}`, 'host', host)
      await gsettings(
        'set',
        `org.gnome.system.proxy.${scheme}`,
        'port',
        String(port),
      )
    }
    if (bypass.length > 0) {
      const literal = `[${bypass.map(gvariantString).join(', ')}]`
      await gsettings('set', 'org.gnome.system.proxy', 'ignore-hosts', literal)
    }
  }

  async function linuxDisable(): Promise<void> {
    // mode 'none' clears both manual and auto (PAC) proxy — anti-lockout safe.
    await gsettings('set', 'org.gnome.system.proxy', 'mode', 'none')
  }

  async function linuxSetAutoProxy(url: string): Promise<void> {
    await gsettings('set', 'org.gnome.system.proxy', 'mode', 'auto')
    await gsettings('set', 'org.gnome.system.proxy', 'autoconfig-url', url)
  }

  async function linuxDisableAutoProxy(): Promise<void> {
    await gsettings('set', 'org.gnome.system.proxy', 'mode', 'none')
  }

  async function linuxIsEnabled(): Promise<boolean> {
    const { stdout } = await gsettings('get', 'org.gnome.system.proxy', 'mode')
    return stdout.trim() === "'manual'"
  }

  function unsupported(): never {
    throw new Error(`unsupported platform for system proxy: ${platform}`)
  }

  return {
    describe,
    async enable(bypass = []) {
      switch (platform) {
        case 'darwin':
          await darwinEnable(bypass)
          break
        case 'win32':
          await winEnable(bypass)
          break
        case 'linux':
          await linuxEnable(bypass)
          break
        default:
          return unsupported()
      }
      lastBypass = [...bypass]
    },
    async disable() {
      switch (platform) {
        case 'darwin':
          return darwinDisable()
        case 'win32':
          return winDisable()
        case 'linux':
          return linuxDisable()
        default:
          return unsupported()
      }
    },
    async setAutoProxy(url) {
      switch (platform) {
        case 'darwin':
          return darwinSetAutoProxy(url)
        case 'win32':
          return winSetAutoProxy(url)
        case 'linux':
          return linuxSetAutoProxy(url)
        default:
          return unsupported()
      }
    },
    async disableAutoProxy() {
      switch (platform) {
        case 'darwin':
          return darwinDisableAutoProxy()
        case 'win32':
          return winDisableAutoProxy()
        case 'linux':
          return linuxDisableAutoProxy()
        default:
          return unsupported()
      }
    },
    async isEnabled() {
      switch (platform) {
        case 'darwin':
          return darwinIsEnabled()
        case 'win32':
          return winIsEnabled()
        case 'linux':
          return linuxIsEnabled()
        default:
          return unsupported()
      }
    },
  }
}
