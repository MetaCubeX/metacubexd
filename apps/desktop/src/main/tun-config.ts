import type { MihomoSupervisor, ProfileStore } from '@metacubexd/agent/types'
import { randomUUID } from 'node:crypto'
import { readFile, rename, rm, writeFile } from 'node:fs/promises'
import { TunPreconditionError } from '@metacubexd/agent'
import { isMap, parse, parseDocument } from 'yaml'

/**
 * A user toggle edits the profile. A kernel restart only needs to switch the
 * runtime file between the sidecar and the helper.
 * Re-activating the profile here would discard the supervisor's managed API
 * address, secret and ports. Edit the already-composed runtime document so
 * those values, along with merge/script results, survive the handoff.
 */
export function createTunConfigWriter(opts: {
  withManagedConfig?: (source: string) => string
  routeExclusions?: (id: string) => boolean | undefined
  validate?: MihomoSupervisor['validate']
  profiles: Pick<ProfileStore, 'getActiveId' | 'setSection' | 'compose'>
  activeConfigPath: string
}) {
  return async (
    key: string,
    value: unknown,
    target: 'profile' | 'runtime' = 'profile',
  ): Promise<void> => {
    const activeId = await opts.profiles.getActiveId()
    if (!activeId)
      throw new TunPreconditionError('tun: no active profile to edit')

    // A profile activation replaces the runtime file with subscription values.
    // Restore managed listeners and credentials without spawning a sidecar.
    const restart = target === 'runtime' && value != null
    const source = await readFile(opts.activeConfigPath, 'utf8')
    const choice = key === 'tun' ? opts.routeExclusions?.(activeId) : undefined
    // Even after opting out, keep the original list available for later.
    if (choice !== undefined) target = 'runtime'
    if (choice && value != null) {
      const { content } = await opts.profiles.compose(activeId)
      const addresses: unknown = parse(content)?.tun?.['route-exclude-address']
      if (addresses != null) {
        if (
          !Array.isArray(addresses) ||
          !addresses.every((item) => typeof item === 'string')
        )
          throw new TunPreconditionError(
            'tun: expected a list of route exclusions',
          )
        value = { ...value, 'route-exclude-address': addresses }
      }
    }

    const doc = parseDocument(source)
    if (doc.errors.length) throw doc.errors[0]
    if (!isMap(doc.contents))
      throw new Error('tun: active config must be a YAML mapping')
    if (value == null) doc.delete(key)
    else doc.set(key, value)

    if (target === 'profile')
      await opts.profiles.setSection(activeId, key, value)
    const temporary = `${opts.activeConfigPath}.${randomUUID()}.tmp`
    try {
      const yaml = doc.toString()
      const prepared =
        restart && opts.withManagedConfig ? opts.withManagedConfig(yaml) : yaml
      await writeFile(temporary, prepared, { mode: 0o600 })
      if ((choice || restart) && value != null) {
        // Check the exact file the helper would use, including IPv4/IPv6
        // prefixes, against the installed kernel before publishing it.
        const result = await opts.validate?.(temporary)
        if (!result?.valid)
          throw new TunPreconditionError(
            choice
              ? 'tun: failed to validate profile route exclusions'
              : 'tun: failed to validate runtime config',
          )
        if (
          (await opts.profiles.getActiveId()) !== activeId ||
          opts.routeExclusions?.(activeId) !== choice ||
          (await readFile(opts.activeConfigPath, 'utf8')) !== source
        )
          throw new TunPreconditionError(
            'tun: profile changed during validation',
          )
      }
      await rename(temporary, opts.activeConfigPath)
    } finally {
      await rm(temporary, { force: true })
    }
  }
}
