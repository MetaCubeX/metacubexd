import type { CurrentIPProvider } from '~/composables/useIPInfo'
import type {
  InternetDataResponse,
  IPAPIResponse,
  IPInfo,
  IPSBResponse,
  IPWhoIsResponse,
  VPNDetectionResponse,
} from '~/types/network'

export function isDecimalOctet(part: string): boolean {
  if (part.length < 1 || part.length > 3) return false
  for (const char of part) {
    if (char < '0' || char > '9') return false
  }
  return Number(part) <= 255
}

export function isHexGroup(group: string): boolean {
  if (group.length < 1 || group.length > 4) return false
  for (const char of group.toLowerCase()) {
    const isDigit = char >= '0' && char <= '9'
    const isHexLetter = char >= 'a' && char <= 'f'
    if (!isDigit && !isHexLetter) return false
  }
  return true
}

/** Expand an IPv6 address (with optional `%zone`) into its 8 raw hex groups, or `null` if invalid. */
export function expandIPv6Groups(ip: string): string[] | null {
  const noZone = ip.split('%')[0]!
  const halves = noZone.split('::')
  if (halves.length > 2) return null

  const head = halves[0] ? halves[0].split(':') : []
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : []

  let groups: string[]
  if (halves.length === 2) {
    const missing = 8 - head.length - tail.length
    if (missing <= 0) return null
    groups = [
      ...head,
      ...Array.from<string>({ length: missing }).fill('0'),
      ...tail,
    ]
  } else {
    groups = head
  }
  if (groups.length !== 8 || !groups.every(isHexGroup)) return null
  return groups
}

/** Canonical parser mapping any supported IP intelligence provider's JSON payload to `IPInfo`. */
export function parseProviderIPInfo(
  provider: CurrentIPProvider,
  response: unknown,
): IPInfo {
  switch (provider) {
    case 'ip.sb': {
      const data = response as IPSBResponse
      return {
        ip: data.ip,
        country: data.country,
        countryCode: data.country_code,
        city: data.city,
        asn: data.asn,
        org: data.asn_organization,
      }
    }
    case 'ipwho.is': {
      const data = response as IPWhoIsResponse
      return {
        ip: data.ip,
        country: data.country,
        countryCode: data.country_code,
        city: data.city,
        region: data.region,
        asn: data.connection?.asn,
        org: data.connection?.org,
        isp: data.connection?.isp,
        latitude: data.latitude,
        longitude: data.longitude,
        timezone: data.timezone?.id,
      }
    }
    case 'ipapi.is': {
      const data = response as IPAPIResponse
      return {
        ip: data.ip,
        country: data.location?.country,
        countryCode: data.location?.country_code,
        city: data.location?.city,
        region: data.location?.state,
        asn: data.asn?.asn,
        org: data.asn?.org,
        isProxy: data.is_proxy,
        isVPN: data.is_vpn,
        latitude: data.location?.latitude,
        longitude: data.location?.longitude,
        timezone: data.location?.timezone,
      }
    }
    case 'ipinfo.io': {
      const data = response as {
        ip: string
        country?: string
        city?: string
        region?: string
        org?: string
      }
      return {
        ip: data.ip,
        country: data.country,
        countryCode: data.country,
        city: data.city,
        region: data.region,
        org: data.org,
      }
    }
    case 'vpndetection.io': {
      const data = response as VPNDetectionResponse
      return {
        ip: data.ip,
        country: data.location?.country_name,
        countryCode: data.location?.country,
        asn: data.asn?.asn,
        org: data.asn?.name,
        isProxy: data.is_tor || data.is_relay,
        isVPN: data.is_vpn,
        timezone: data.location?.timezone,
      }
    }
    case 'internetdata.io': {
      const data = response as InternetDataResponse
      return {
        ip: data.ip,
        country: data.location?.country_name,
        countryCode: data.location?.country,
        city: data.location?.city,
        region: data.location?.region,
        asn: data.asn?.asn,
        org: data.company?.name ?? data.asn?.name,
        latitude: data.location?.latitude,
        longitude: data.location?.longitude,
        timezone: data.location?.timezone,
      }
    }
    default:
      throw new Error(`Unknown IP provider: ${provider}`)
  }
}

/**
 * Persisted LRU cache backed by `localStorage` with debounced writes so bursts
 * of concurrent IP/DNS resolutions do not serialize hundreds of entries on
 * every single callback.
 */
export function createDebouncedLruStorage<T>(
  storageKey: string,
  cap: number,
  delayMs = 500,
) {
  let cache: Record<string, T> | null = null
  let flushTimer: ReturnType<typeof setTimeout> | null = null

  function readAll(): Record<string, T> {
    if (cache) return cache
    try {
      const raw =
        typeof localStorage !== 'undefined'
          ? localStorage.getItem(storageKey)
          : null
      if (!raw) {
        cache = {}
        return cache
      }
      const parsed = JSON.parse(raw)
      cache =
        parsed && typeof parsed === 'object' && !Array.isArray(parsed)
          ? (parsed as Record<string, T>)
          : {}
      return cache
    } catch {
      cache = {}
      return cache
    }
  }

  function flush(): void {
    flushTimer = null
    if (!cache || typeof localStorage === 'undefined') return
    try {
      const keys = Object.keys(cache)
      if (keys.length > cap) {
        const trimmed: Record<string, T> = {}
        for (const key of keys.slice(keys.length - cap)) {
          const value = cache[key]
          if (value !== undefined) trimmed[key] = value
        }
        cache = trimmed
      }
      localStorage.setItem(storageKey, JSON.stringify(cache))
    } catch {
      // Quota / serialization failures are non-fatal.
    }
  }

  function set(key: string, value: T): void {
    const store = readAll()
    // Re-insert at the end to mark as most-recently-used.
    delete store[key]
    store[key] = value
    if (flushTimer !== null) clearTimeout(flushTimer)
    flushTimer = setTimeout(flush, delayMs)
  }

  return { readAll, set, flush }
}
