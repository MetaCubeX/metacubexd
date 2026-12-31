import type { DNSQuery } from '~/types'
import {
  createDebouncedLruStorage,
  expandIPv6Groups,
  isDecimalOctet,
} from '~/utils/ipProviders'

interface HostnameEntry {
  // null = resolved to "no hostname" (negative result).
  name: string | null
  ts: number
}

const POSITIVE_TTL = 45 * 60 * 1000
const NEGATIVE_TTL = 10 * 60 * 1000
const DNS_TYPE_PTR = 12

const memoryCache = new Map<string, HostnameEntry>()
const inflight = new Map<string, Promise<string | null>>()
const persistedStorage = createDebouncedLruStorage<HostnameEntry>(
  'reverseDnsCache',
  200,
)
const hostnameState = reactive<Record<string, string>>({})

// Writes into hostnameState are deferred to a microtask (deduped per IP) so they
// never run synchronously during a render/computed.
const pendingPromotions = new Set<string>()
function promote(ip: string, name: string): void {
  if (hostnameState[ip] === name || pendingPromotions.has(ip)) return
  pendingPromotions.add(ip)
  queueMicrotask(() => {
    pendingPromotions.delete(ip)
    if (hostnameState[ip] !== name) hostnameState[ip] = name
  })
}

export function isResolvableIP(ip: string | undefined): boolean {
  if (!ip) return false

  if (ip.includes(':')) {
    const lower = ip.split('%')[0]!.toLowerCase()
    const groups = expandIPv6Groups(lower)
    if (!groups) return false
    if (lower === '::' || lower === '::1') return false
    const firstGroup = Number.parseInt(groups[0]!, 16)
    if ((firstGroup & 0xFFC0) === 0xFE80) return false // fe80::/10 link-local
    return true
  }

  const parts = ip.split('.')
  if (parts.length !== 4) return false
  for (const part of parts) {
    if (!isDecimalOctet(part)) return false
  }
  const a = Number(parts[0])
  const b = Number(parts[1])
  if (a === 127 || a === 0) return false
  if (a === 169 && b === 254) return false
  return true
}

function reverseNameV4(ip: string): string | null {
  const parts = ip.split('.')
  if (parts.length !== 4) return null
  for (const part of parts) {
    if (!isDecimalOctet(part)) return null
  }
  return `${parts[3]}.${parts[2]}.${parts[1]}.${parts[0]}.in-addr.arpa`
}

function reverseNameV6(ip: string): string | null {
  const groups = expandIPv6Groups(ip)
  if (!groups) return null
  const nibbles = groups
    .map((group) => group.padStart(4, '0').toLowerCase())
    .join('')
  return `${nibbles.split('').reverse().join('.')}.ip6.arpa`
}

export function reverseName(ip: string): string | null {
  return ip.includes(':') ? reverseNameV6(ip) : reverseNameV4(ip)
}

function isExpired(entry: HostnameEntry, now: number): boolean {
  const ttl = entry.name === null ? NEGATIVE_TTL : POSITIVE_TTL
  return now - entry.ts > ttl
}

let hydrated = false

function hydrateMemoryFromPersisted(): void {
  if (hydrated) return
  hydrated = true
  const now = Date.now()
  for (const [ip, entry] of Object.entries(persistedStorage.readAll())) {
    if (
      entry &&
      typeof entry.name === 'string' &&
      typeof entry.ts === 'number' &&
      !isExpired(entry, now) &&
      !memoryCache.has(ip)
    ) {
      memoryCache.set(ip, entry)
    }
  }
}

hydrateMemoryFromPersisted()

export function useReverseDns() {
  const configStore = useConfigStore()

  async function fetchHostname(ip: string): Promise<string | null> {
    const name = reverseName(ip)
    if (!name) return null
    try {
      const request = useRequest()
      const result = await request
        .get('dns/query', { searchParams: { name, type: 'PTR' } })
        .json<DNSQuery>()
      // A CNAME can precede the PTR record (RFC 2317 classless delegation).
      const data = result.Answer?.find(
        ({ type }) => type === DNS_TYPE_PTR,
      )?.data
      return data ? (data.endsWith('.') ? data.slice(0, -1) : data) : null
    } catch {
      return null
    }
  }

  function lookup(ip: string | undefined): void {
    if (!configStore.resolveClientHostname) return
    if (!ip || !isResolvableIP(ip)) return

    const now = Date.now()
    const cached = memoryCache.get(ip)
    if (cached) {
      if (!isExpired(cached, now)) {
        if (cached.name) promote(ip, cached.name)
        return
      }
      memoryCache.delete(ip)
      if (hostnameState[ip]) delete hostnameState[ip]
    }

    if (inflight.has(ip)) return

    const promise = fetchHostname(ip)
    inflight.set(ip, promise)
    promise
      .then((name) => {
        const entry: HostnameEntry = { name, ts: Date.now() }
        memoryCache.set(ip, entry)
        if (name) {
          hostnameState[ip] = name
          persistedStorage.set(ip, entry)
        }
      })
      .finally(() => inflight.delete(ip))
  }

  function get(ip: string | undefined): string | undefined {
    if (!ip) return undefined
    lookup(ip)
    return hostnameState[ip]
  }

  function label(ip: string | undefined): string {
    if (!ip) return ''
    if (!configStore.resolveClientHostname) return ip
    return get(ip) || ip
  }

  return { lookup, get, label }
}
