import type { IPInfo } from '~/types/network'
import ky from 'ky'
import { parseProviderIPInfo } from '~/utils/ipProviders'

export type CurrentIPProvider =
  | 'ip.sb'
  | 'ipwho.is'
  | 'ipapi.is'
  | 'ipinfo.io'
  | 'vpndetection.io'
  | 'internetdata.io'

// IP query endpoints
const IP_ENDPOINTS: Record<CurrentIPProvider, string> = {
  'ip.sb': 'https://api.ip.sb/geoip',
  'ipwho.is': 'https://ipwho.is/',
  'ipapi.is': 'https://api.ipapi.is/',
  'ipinfo.io': 'https://ipinfo.io/json',
  'vpndetection.io': 'https://api.vpndetection.io/myip',
  'internetdata.io': 'https://api.internetdata.io/myip',
}

const IP_PROVIDER_ORDER: CurrentIPProvider[] = [
  'ip.sb',
  'ipinfo.io',
  'ipwho.is',
  'ipapi.is',
  'vpndetection.io',
  'internetdata.io',
]

// Clean only when the provider answered the VPN flag and nothing is flagged:
// VPNDetection's VPN flag comes with a free key, so an answer may leave it out
export function isCleanIP(info: IPInfo): boolean {
  return info.isVPN === false && !info.isProxy
}

// Fetch IP information from a specific provider
export async function fetchIPInfo(
  provider: CurrentIPProvider,
): Promise<IPInfo> {
  const url = IP_ENDPOINTS[provider]
  const response = await ky
    .get(url, { timeout: 5000, cache: 'no-store' })
    .json()

  const info = parseProviderIPInfo(provider, response)
  if (typeof info.ip !== 'string' || !info.ip) {
    throw new Error(`Invalid IP response from ${provider}`)
  }
  return info
}

// Composable for IP information
export function useIPInfo() {
  const currentProvider = ref<CurrentIPProvider>('ip.sb')
  const ipInfo = ref<IPInfo | null>(null)
  const isLoading = ref(false)
  const error = ref<string | null>(null)
  let requestId = 0

  async function fetchIP(provider?: CurrentIPProvider) {
    const targetProvider = provider ?? currentProvider.value
    const currentRequest = ++requestId
    isLoading.value = true
    error.value = null

    try {
      for (const candidate of [
        targetProvider,
        ...IP_PROVIDER_ORDER.filter((item) => item !== targetProvider),
      ]) {
        if (currentRequest !== requestId) return
        try {
          const result = await fetchIPInfo(candidate)
          if (currentRequest !== requestId) return
          ipInfo.value = result
          currentProvider.value = candidate
          return
        } catch {
          // Try the next provider when the current one fails or returns an invalid payload
        }
      }

      if (currentRequest === requestId) {
        error.value = 'Failed to fetch IP information from all providers'
      }
    } finally {
      if (currentRequest === requestId) {
        isLoading.value = false
      }
    }
  }

  return {
    currentProvider,
    ipInfo,
    isLoading,
    error,
    fetchIP,
  }
}
