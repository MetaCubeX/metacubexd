import type { IPProvider } from '~/types/network'
import ky from 'ky'
import { codeToFlag } from '~/utils'
import {
  createDebouncedLruStorage,
  expandIPv6Groups,
  isDecimalOctet,
  parseProviderIPInfo,
} from '~/utils/ipProviders'

// Subset of IPInfo surfaced per-connection in the table / details modal.
export interface GeoInfo {
  countryCode?: string
  country?: string
  city?: string
  asn?: number
  org?: string
}

// Per-IP query endpoints. These differ from useIPInfo's "my own IP" endpoints
// in that they take a target IP as a path/query parameter.
const GEO_ENDPOINTS: Record<IPProvider, (ip: string) => string> = {
  'ip.sb': (ip) => `https://api.ip.sb/geoip/${ip}`,
  'ipwho.is': (ip) => `https://ipwho.is/${ip}`,
  'ipapi.is': (ip) => `https://api.ipapi.is/?q=${ip}`,
  'vpndetection.io': (ip) => `https://api.vpndetection.io/${ip}`,
  'internetdata.io': (ip) => `https://api.internetdata.io/${ip}`,
}

export function countryCodeToFlagEmoji(code: string | undefined): string {
  return code ? codeToFlag(code) : ''
}

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split('.')
  if (parts.length !== 4) return null
  let value = 0
  for (const part of parts) {
    if (!isDecimalOctet(part)) return null
    value = value * 256 + Number(part)
  }
  return value >>> 0
}

function inRange(value: number, cidrBase: string, prefix: number): boolean {
  const base = ipv4ToInt(cidrBase)
  if (base === null) return false
  const mask = prefix === 0 ? 0 : (0xFFFFFFFF << (32 - prefix)) >>> 0
  return (value & mask) === (base & mask)
}

// True for empty / private / reserved / non-globally-routable addresses, which
// we skip entirely (no cache entry, no network call).
export function isPrivateOrReservedIP(ip: string | undefined): boolean {
  if (!ip) return true

  const v4 = ipv4ToInt(ip)
  if (v4 !== null) {
    return (
      inRange(v4, '10.0.0.0', 8) ||
      inRange(v4, '172.16.0.0', 12) ||
      inRange(v4, '192.168.0.0', 16) ||
      inRange(v4, '127.0.0.0', 8) ||
      inRange(v4, '169.254.0.0', 16) ||
      inRange(v4, '100.64.0.0', 10) ||
      inRange(v4, '0.0.0.0', 8)
    )
  }

  const lower = ip.toLowerCase()
  if (lower === '::1' || lower === '::') return true
  const groups = expandIPv6Groups(lower)
  if (!groups) return true
  const firstGroup = Number.parseInt(groups[0]!, 16)
  // fc00::/7 (unique local) -> first hextet fc.. or fd..
  if ((firstGroup & 0xFE00) === 0xFC00) return true
  // fe80::/10 (link local)
  if ((firstGroup & 0xFFC0) === 0xFE80) return true

  return false
}

// Module-level caches shared across all callers (singleton). The non-reactive
// Map is the hot lookup gate so `watchEffect` callers do not subscribe to every
// resolved IP key (`O(N²)` re-scan).
const memoryCache = new Map<string, GeoInfo>()
const inflight = new Map<string, Promise<GeoInfo | null>>()
const persistedStorage = createDebouncedLruStorage<GeoInfo>('geoIPCache', 500)

let hydrated = false

function hydrateMemoryFromPersisted(): void {
  if (hydrated) return
  hydrated = true
  for (const [ip, info] of Object.entries(persistedStorage.readAll())) {
    if (!memoryCache.has(ip)) memoryCache.set(ip, info)
  }
}

async function fetchGeo(
  provider: IPProvider,
  ip: string,
): Promise<GeoInfo | null> {
  try {
    const url = GEO_ENDPOINTS[provider](ip)
    const data = await ky
      .get(url, { timeout: 10000 })
      .json<Record<string, unknown>>()
    const parsed = parseProviderIPInfo(provider, data)
    return {
      countryCode: parsed.countryCode,
      country: parsed.country,
      city: parsed.city,
      asn: parsed.asn,
      org: parsed.org,
    }
  } catch {
    return null
  }
}

// Reactive registry of resolved geo info, keyed by IP.
const geoState = reactive<Record<string, GeoInfo>>({})
const promotedKeys = new Set<string>()

function promoteGeo(key: string, info: GeoInfo): void {
  if (promotedKeys.has(key)) return
  promotedKeys.add(key)
  queueMicrotask(() => {
    geoState[key] = info
  })
}

export function useGeoLookup() {
  const configStore = useConfigStore()

  // Idempotent: kicks off (or reuses) a lookup for an IP without tracking
  // reactive reads on `geoState`.
  function lookup(ip: string | undefined): void {
    if (!configStore.showConnectionGeoIP) return
    if (isPrivateOrReservedIP(ip)) return
    const key = ip as string

    const cached = memoryCache.get(key)
    if (cached) {
      promoteGeo(key, cached)
      return
    }

    hydrateMemoryFromPersisted()
    const hydratedValue = memoryCache.get(key)
    if (hydratedValue) {
      promoteGeo(key, hydratedValue)
      return
    }

    if (inflight.has(key)) return

    const provider = configStore.connectionGeoIPProvider
    const promise = fetchGeo(provider, key).finally(() => {
      inflight.delete(key)
    })
    inflight.set(key, promise)

    promise.then((info) => {
      if (!info) return
      memoryCache.set(key, info)
      promotedKeys.add(key)
      geoState[key] = info
      persistedStorage.set(key, info)
    })
  }

  function get(ip: string | undefined): GeoInfo | undefined {
    if (!ip) return undefined
    return geoState[ip]
  }

  function flagEmoji(ip: string | undefined): string {
    return countryCodeToFlagEmoji(get(ip)?.countryCode)
  }

  function tooltip(ip: string | undefined): string {
    const info = get(ip)
    if (!info) return ''
    const parts: string[] = []
    if (info.country) parts.push(info.country)
    if (info.city) parts.push(info.city)
    if (info.asn) parts.push(`AS${info.asn}${info.org ? ` ${info.org}` : ''}`)
    return parts.join(' · ')
  }

  return { lookup, get, flagEmoji, tooltip }
}
