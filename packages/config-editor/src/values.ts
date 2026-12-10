import type { ConfigObject, ConfigValue } from './types'

export function isObject(value: unknown): value is ConfigObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function ownValue(
  object: ConfigObject,
  key: string,
): ConfigValue | undefined {
  return Object.hasOwn(object, key) ? object[key] : undefined
}

export function setOwn(
  object: ConfigObject,
  key: string,
  value: ConfigValue,
): void {
  Object.defineProperty(object, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  })
}

export function clone<T extends ConfigValue>(value: T): T {
  if (Array.isArray(value)) return value.map((item) => clone(item)) as T
  if (isObject(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, clone(item)]),
    ) as T
  }
  return value
}

export function canonical(value: unknown): string {
  if (value === undefined) return 'undefined'
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  if (isObject(value)) {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`)
      .join(',')}}`
  }
  return JSON.stringify(value)
}

/** Stable, browser-safe FNV-1a hash; used for optimistic concurrency, not crypto. */
export function hashConfigValue(value: unknown): string {
  const input = canonical(value)
  let hash = 2_166_136_261
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

export function valuesEqual(a: unknown, b: unknown): boolean {
  return canonical(a) === canonical(b)
}

export function getAtPath(
  root: ConfigObject,
  path: string[],
): ConfigValue | undefined {
  let current: ConfigValue | undefined = root
  for (const segment of path) {
    if (current === undefined || !isObject(current)) return undefined
    current = ownValue(current, segment)
    if (current === undefined) return undefined
  }
  return current
}

/**
 * Inspect the parent chain of `path` without mutating `root`:
 * - `{ status: 'found', parent }`: all parent segments already exist as objects.
 * - `{ status: 'missing' }`: at least one parent segment is absent (can be created on `set`).
 * - `{ status: 'invalid' }`: a parent segment exists and is not an object.
 */
export function inspectParent(
  root: ConfigObject,
  path: string[],
):
  | { status: 'found'; parent: ConfigObject }
  | { status: 'missing' }
  | { status: 'invalid' } {
  let current: ConfigObject = root
  for (const segment of path.slice(0, -1)) {
    const next = ownValue(current, segment)
    if (next === undefined) return { status: 'missing' }
    if (!isObject(next)) return { status: 'invalid' }
    current = next
  }
  return { status: 'found', parent: current }
}

export function ensureParent(
  root: ConfigObject,
  path: string[],
): ConfigObject | null {
  let current: ConfigObject = root
  for (const segment of path.slice(0, -1)) {
    const next = ownValue(current, segment)
    if (next === undefined) {
      const created: ConfigObject = {}
      setOwn(current, segment, created)
      current = created
    } else if (isObject(next)) {
      current = next
    } else {
      return null
    }
  }
  return current
}

export function sequenceEntries(values: ConfigValue[]) {
  const occurrences = new Map<string, number>()
  return values.map((value) => {
    const hash = hashConfigValue(value)
    const occurrence = occurrences.get(hash) ?? 0
    occurrences.set(hash, occurrence + 1)
    return { id: `${hash}:${occurrence}`, hash, value }
  })
}
