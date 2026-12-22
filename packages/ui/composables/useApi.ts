import type { Options } from 'ky'
import type {
  BackendVersion,
  Config,
  Proxy,
  ProxyProvider,
  Rule,
  RuleProvider,
} from '~/types'
import ky from 'ky'
import { updateDashboardServiceWorker } from '~/utils/dashboardUpdate'
import { useControlApi } from './useControlApi'
import { useControlInfo } from './useControlInfo'
import { useMockData } from './useMockData'

export {
  backendReleaseAPI,
  fetchBackendReleasesAPI,
  fetchFrontendReleasesAPI,
  frontendReleaseAPI,
  useGithubAPI,
} from './api/githubReleases'

// Mock mode support
export function useMockMode() {
  const config = useRuntimeConfig()

  return config.public.mockMode === true
}

interface MockHistory {
  time: string
  delay: number
}
interface MockProxyShape {
  name?: string
  all?: string[]
  history?: MockHistory[]
}
interface MockProviderShape {
  proxies?: MockProxyShape[]
}

const MOCK_HISTORY_CAP = 10

function pickJitteredDelay(previous: number | undefined): number {
  if (!previous || previous <= 0) {
    // No prior datapoint: 90% chance of a "successful" test in the 40-300ms range
    return Math.random() < 0.9 ? Math.round(40 + Math.random() * 260) : 0
  }
  // ±20% jitter around the previous value, never below 1ms
  const variance = previous * 0.2
  return Math.round(
    Math.max(1, previous - variance) + Math.random() * variance * 2,
  )
}

function appendMockHistory(proxy: MockProxyShape, delay: number) {
  const entry: MockHistory = { time: new Date().toISOString(), delay }
  proxy.history = [...(proxy.history ?? []), entry].slice(-MOCK_HISTORY_CAP)
}

function simulateProxyDelay(
  proxies: Record<string, MockProxyShape>,
  proxyName: string,
): { delay: number } {
  const proxy = proxies[proxyName]
  if (!proxy) return { delay: 0 }
  const previous = proxy.history?.at(-1)?.delay
  const delay = pickJitteredDelay(previous)
  appendMockHistory(proxy, delay)
  return { delay }
}

function simulateGroupDelay(
  proxies: Record<string, MockProxyShape>,
  groupName: string,
): Record<string, number> {
  const group = proxies[groupName]
  if (!group?.all) return {}
  const results: Record<string, number> = {}
  for (const child of group.all) {
    results[child] = simulateProxyDelay(proxies, child).delay
  }
  return results
}

function simulateProviderHealthCheck(
  providers: Record<string, MockProviderShape>,
  proxies: Record<string, MockProxyShape>,
  providerName: string,
): Record<string, number> {
  const provider = providers[providerName]
  if (!provider?.proxies) return {}
  const results: Record<string, number> = {}
  for (const node of provider.proxies) {
    if (!node.name) continue
    const previous =
      proxies[node.name]?.history?.at(-1)?.delay ?? node.history?.at(-1)?.delay
    const delay = pickJitteredDelay(previous)
    results[node.name] = delay
    // Keep both the provider's copy and the top-level proxy in sync so a
    // subsequent fetchProxies reflects the new history.
    appendMockHistory(node, delay)
    if (proxies[node.name]) appendMockHistory(proxies[node.name]!, delay)
  }
  return results
}

// Mock data resolver
function getMockData(url: string): unknown {
  // Lazy import to avoid bundling mock data in production
  const config = useRuntimeConfig()
  const mockData = config.public.mockMode === true ? useMockData() : null

  if (!mockData) return {}

  // Remove leading slash if present
  const path = url.startsWith('/') ? url.slice(1) : url

  // Map API endpoints to mock data
  if (path === 'version') return mockData.mockVersion
  if (path === 'configs') return mockData.mockConfig
  if (path === 'proxies') return { proxies: mockData.mockProxies }
  if (path === 'providers/proxies')
    return { providers: mockData.mockProxyProviders }
  // Convert rules array to object for API compatibility
  if (path === 'rules') {
    const rulesObj: Record<string, (typeof mockData.mockRules)[0]> = {}
    mockData.mockRules.forEach((rule, idx) => {
      rulesObj[String(idx)] = rule
    })

    return { rules: rulesObj }
  }
  if (path === 'providers/rules')
    return { providers: mockData.mockRuleProviders }
  if (path === 'rules/disable') return {}
  if (path === 'connections')
    return {
      connections: mockData.mockConnections,
      downloadTotal: 850000000,
      uploadTotal: 125000000,
    }
  if (path === 'group') return { groups: {} }

  // Latency-test endpoints — must be matched before the generic `proxies/` catch-all
  if (path.startsWith('proxies/') && path.endsWith('/delay')) {
    const proxyName = decodeURIComponent(
      path.slice('proxies/'.length, -'/delay'.length),
    )
    return simulateProxyDelay(
      mockData.mockProxies as Record<string, MockProxyShape>,
      proxyName,
    )
  }
  if (path.startsWith('group/') && path.endsWith('/delay')) {
    const groupName = decodeURIComponent(
      path.slice('group/'.length, -'/delay'.length),
    )
    return simulateGroupDelay(
      mockData.mockProxies as Record<string, MockProxyShape>,
      groupName,
    )
  }
  if (path.startsWith('providers/proxies/') && path.endsWith('/healthcheck')) {
    const middle = path.slice(
      'providers/proxies/'.length,
      -'/healthcheck'.length,
    )
    // Two shapes share this prefix: `{provider}/healthcheck` triggers the whole
    // provider (returns a name->delay map), while `{provider}/{node}/healthcheck`
    // tests a single node (returns { delay }, like the per-node delay endpoint).
    const segments = middle.split('/')
    if (segments.length === 2) {
      return simulateProxyDelay(
        mockData.mockProxies as Record<string, MockProxyShape>,
        decodeURIComponent(segments[1]!),
      )
    }
    return simulateProviderHealthCheck(
      mockData.mockProxyProviders as Record<string, MockProviderShape>,
      mockData.mockProxies as Record<string, MockProxyShape>,
      decodeURIComponent(middle),
    )
  }

  // Handle dynamic proxy endpoints
  if (path.startsWith('proxies/')) {
    const proxyName = decodeURIComponent(path.replace('proxies/', ''))

    return (mockData.mockProxies as Record<string, unknown>)[proxyName] || {}
  }

  if (path.startsWith('providers/proxies/')) {
    const providerName = decodeURIComponent(
      path.replace('providers/proxies/', ''),
    )

    return (
      (mockData.mockProxyProviders as Record<string, unknown>)[providerName] ||
      {}
    )
  }

  return {}
}

// Expose the JSON contract shared by mock responses and Ky's response promises.
interface RequestResponse {
  json: <T = unknown>() => Promise<T>
}

type RequestClient = Record<
  'get' | 'post' | 'put' | 'patch' | 'delete',
  (url: string, options?: Options) => RequestResponse
>

export function useRequest(): RequestClient {
  const endpointStore = useEndpointStore()
  const endpoint = endpointStore.currentEndpoint

  if (useMockMode()) {
    // In mock mode, return a mock handler
    const mockHandler = async <T>(url: string): Promise<T> => {
      return getMockData(url) as T
    }

    return {
      get: (url: string) => ({ json: <T>() => mockHandler<T>(url) }),
      post: (url: string) => ({ json: <T>() => mockHandler<T>(url) }),
      put: (url: string) => ({ json: <T>() => mockHandler<T>(url) }),
      patch: (url: string) => ({ json: <T>() => mockHandler<T>(url) }),
      delete: (url: string) => ({ json: <T>() => mockHandler<T>(url) }),
    }
  }

  if (!endpoint) {
    return ky.create({})
  }

  const headers = new Headers()

  if (endpoint.secret) {
    headers.set('Authorization', `Bearer ${endpoint.secret}`)
  }

  return ky.create({
    prefix: endpoint.url,
    headers,
    timeout: 5000,
    ...(endpoint.includeCredentials ? { credentials: 'include' } : {}),
  })
}

// API Functions
export type EndpointCheckError =
  'mixed_content' | 'auth_error' | 'network_error' | null

export interface EndpointCheckOptions {
  includeCredentials?: boolean
}

export interface EndpointCheckResult {
  error: EndpointCheckError
  includeCredentials: boolean
}

function isCrossOriginURL(url: string): boolean {
  if (typeof window === 'undefined' || !window.location?.origin) return false
  try {
    return (
      new URL(url, window.location.origin).origin !== window.location.origin
    )
  } catch {
    return false
  }
}

function classifyEndpointError(url: string, err: unknown): EndpointCheckError {
  // A rejected secret (Mihomo answers /version with 401) is an auth
  // problem, not a reachability one — surface it distinctly so the fix
  // is "check the secret", not "check the URL / is the kernel running".
  const status = (err as { response?: { status?: number } })?.response?.status
  if (status === 401 || status === 403) {
    return 'auth_error'
  }

  if (
    typeof window !== 'undefined' &&
    window.location.protocol === 'https:' &&
    url.startsWith('http://')
  ) {
    return 'mixed_content'
  }

  return 'network_error'
}

function isTimeoutError(err: unknown): boolean {
  return (err as { name?: string })?.name === 'TimeoutError'
}

export async function checkEndpointAPI(
  url: string,
  secret: string,
  options: EndpointCheckOptions = {},
): Promise<EndpointCheckResult> {
  const versionUrl = url.endsWith('/') ? `${url}version` : `${url}/version`
  const headers = secret ? { Authorization: `Bearer ${secret}` } : {}
  const probe = (includeCredentials: boolean, disableRetry = false) =>
    ky.get(versionUrl, {
      headers,
      timeout: 5000,
      ...(includeCredentials ? { credentials: 'include' } : {}),
      ...(disableRetry ? { retry: 0 } : {}),
    })

  if (options.includeCredentials) {
    try {
      await probe(true)
      return { error: null, includeCredentials: true }
    } catch (err) {
      console.error(err)
      return {
        error: classifyEndpointError(url, err),
        includeCredentials: true,
      }
    }
  }

  try {
    await probe(false)
    return { error: null, includeCredentials: false }
  } catch (err) {
    const error = classifyEndpointError(url, err)
    // Cross-origin backends protected by cookie-based reverse-proxy auth (e.g.
    // Authelia) reject requests sent without cookies (401/403 or a 302 redirect
    // blocked by CORS). Retry once with `credentials: 'include'` so session
    // cookies attach automatically when the proxy allows credentialed CORS,
    // without breaking standard Mihomo backends whose default CORS response
    // omits `Access-Control-Allow-Credentials` (#2302).
    if (
      error !== 'mixed_content' &&
      !isTimeoutError(err) &&
      isCrossOriginURL(url)
    ) {
      try {
        await probe(true, true)
        return { error: null, includeCredentials: true }
      } catch {
        // Keep the original non-credentialed error so standard Mihomo backends
        // still surface accurate auth_error / network_error diagnostics.
      }
    }

    console.error(err)
    return { error, includeCredentials: false }
  }
}

export function closeAllConnectionsAPI() {
  const request = useRequest()

  return request.delete('connections')
}

export function closeSingleConnectionAPI(id: string) {
  const request = useRequest()

  return request.delete(`connections/${id}`)
}

export function fetchBackendConfigAPI() {
  const request = useRequest()

  return request.get('configs').json<Config>()
}

export async function updateBackendConfigAPI(
  key: keyof Config,
  value: Partial<Config[keyof Config]>,
) {
  const request = useRequest()
  await request.patch('configs', { json: { [key]: value } }).json<Config>()
}

export async function fetchBackendVersionAPI() {
  const request = useRequest()
  const { version } = await request.get('version').json<BackendVersion>()

  return version
}

export function fetchProxyProvidersAPI() {
  const request = useRequest()

  return request
    .get('providers/proxies')
    .json<{ providers: Record<string, ProxyProvider> }>()
}

export function fetchProxiesAPI() {
  const request = useRequest()

  return request.get('proxies').json<{ proxies: Record<string, Proxy> }>()
}

export function updateProxyProviderAPI(providerName: string) {
  const request = useRequest()

  return request.put(`providers/proxies/${encodeURIComponent(providerName)}`)
}

export function proxyProviderHealthCheckAPI(providerName: string) {
  const request = useRequest()

  // Mihomo returns 204 No Content — this only triggers an async health check.
  return request.get(
    `providers/proxies/${encodeURIComponent(providerName)}/healthcheck`,
    {
      timeout: 20 * 1000,
    },
  )
}

export function selectProxyInGroupAPI(groupName: string, proxyName: string) {
  const request = useRequest()

  return request.put(`proxies/${encodeURIComponent(groupName)}`, {
    body: JSON.stringify({ name: proxyName }),
  })
}

export function unfixProxyInGroupAPI(groupName: string) {
  const request = useRequest()

  // Clears a manual pin on an automatic group (url-test/fallback/load-balance),
  // restoring automatic selection. Mihomo returns 400 for Selector groups,
  // which have no "fixed" concept — callers should only offer this on groups
  // that report a non-empty `fixed`.
  return request.delete(`proxies/${encodeURIComponent(groupName)}`)
}

export function proxyLatencyTestAPI(
  proxyName: string,
  provider: string,
  url: string,
  timeout: number,
) {
  const request = useRequest()

  // A provider node may not be present in the global /proxies map (or its name
  // may collide with another provider's node), so when the provider is known we
  // hit the provider-scoped health-check endpoint to test that exact node.
  // Both endpoints share mihomo's getProxyDelay handler and return { delay }.
  const path = provider
    ? `providers/proxies/${encodeURIComponent(provider)}/${encodeURIComponent(proxyName)}/healthcheck`
    : `proxies/${encodeURIComponent(proxyName)}/delay`

  return request
    .get(path, {
      searchParams: { url, timeout },
      // `timeout` is the backend's per-node budget; the client round trip adds
      // network overhead on top. ky's default 5s timeout equals the default
      // backend timeout, so a slow-but-valid node was aborted client-side
      // before the kernel answered and always showed as failed (#2041). Give
      // the client comfortable headroom over the backend budget.
      timeout: Math.max(20_000, timeout + 10_000),
    })
    .json<{ delay: number }>()
}

export function proxyGroupLatencyTestAPI(
  groupName: string,
  url: string,
  timeout: number,
) {
  const request = useRequest()

  // The backend's `timeout` is per-node; the group test fans out to every
  // member, so the overall round trip easily exceeds ky's 5s default. Scale
  // the client timeout generously, floored at 30s, plus 10s of headroom.
  return request
    .get(`group/${encodeURIComponent(groupName)}/delay`, {
      searchParams: { url, timeout },
      timeout: Math.max(30_000, timeout * 2 + 10_000),
    })
    .json<Record<string, number>>()
}

export function fetchRulesAPI() {
  const request = useRequest()

  return request.get('rules').json<{ rules: Record<string, Rule> }>()
}

export function fetchRuleProvidersAPI() {
  const request = useRequest()

  return request
    .get('providers/rules')
    .json<{ providers: Record<string, RuleProvider> }>()
}

export function updateRuleProviderAPI(providerName: string) {
  const request = useRequest()

  return request.put(`providers/rules/${encodeURIComponent(providerName)}`)
}

export function toggleRuleDisabledAPI(index: number, disabled: boolean) {
  const request = useRequest()

  return request.patch('rules/disable', {
    json: { [index]: disabled },
  })
}

// Config Actions with loading states
export function useConfigActions() {
  const reloadingConfigFile = ref(false)
  const updatingGEODatabases = ref(false)
  const flushingFakeIPData = ref(false)
  const flushingDNSCache = ref(false)
  const upgradingBackend = ref(false)
  const upgradingUI = ref(false)
  const restartingBackend = ref(false)

  const reloadConfigFileAPI = async () => {
    const request = useRequest()
    reloadingConfigFile.value = true
    try {
      await request.put('configs', {
        searchParams: { force: true },
        json: { path: '', payload: '' },
      })
      return true
    } catch {
      return false
    } finally {
      reloadingConfigFile.value = false
    }
  }

  const fetchingRemoteConfig = ref(false)
  const fetchRemoteConfigAPI = async (url: string) => {
    fetchingRemoteConfig.value = true
    try {
      if (useControlInfo().hasFeature('profiles')) {
        // Server/desktop: import the URL as a persisted remote profile and
        // activate it. The agent fetches it (correct UA + subscription-userinfo),
        // writes the active config, and restarts the kernel — so the fetched
        // config survives a restart, unlike PUT /configs which only loads it into
        // the running kernel and is lost on the next restart (#2070). This also
        // works on a fresh server with no profile yet, and surfaces the import in
        // the Profiles page for later refresh/management.
        const api = useControlApi()
        const meta = await api.importProfile(url)
        await api.activateProfile(meta.id)
        return
      }
      // Plain remote mihomo backend (no agent): hot-load into the running kernel.
      const response = await ky.get(url)
      const payload = await response.text()
      await useRequest().put('configs', {
        searchParams: { force: true },
        json: { path: '', payload },
      })
    } catch (error) {
      console.error('Failed to fetch remote config:', error)
      throw error
    } finally {
      fetchingRemoteConfig.value = false
    }
  }

  const flushFakeIPDataAPI = async () => {
    const request = useRequest()
    flushingFakeIPData.value = true
    try {
      await request.post('cache/fakeip/flush')
    } catch {
      /* empty */
    } finally {
      flushingFakeIPData.value = false
    }
  }

  const flushDNSCacheAPI = async () => {
    const request = useRequest()
    flushingDNSCache.value = true
    try {
      await request.post('cache/dns/flush')
    } catch {
      /* empty */
    } finally {
      flushingDNSCache.value = false
    }
  }

  const updateGEODatabasesAPI = async () => {
    const request = useRequest()
    updatingGEODatabases.value = true
    try {
      await request.post('configs/geo')
    } catch {
      /* empty */
    } finally {
      updatingGEODatabases.value = false
    }
  }

  const upgradeBackendAPI = async (): Promise<boolean> => {
    const request = useRequest()
    upgradingBackend.value = true
    try {
      await request.post('upgrade')
      return true
    } catch {
      return false
    } finally {
      upgradingBackend.value = false
    }
  }

  const upgradeUIAPI = async (): Promise<boolean> => {
    const request = useRequest()
    upgradingUI.value = true
    try {
      // Downloading the dashboard can take longer than the default API timeout.
      await request.post('upgrade/ui', { timeout: false })
      await updateDashboardServiceWorker()
      return true
    } catch {
      return false
    } finally {
      upgradingUI.value = false
    }
  }

  const restartBackendAPI = async () => {
    const request = useRequest()
    restartingBackend.value = true
    try {
      await request.post('restart')
      return true
    } catch {
      return false
    } finally {
      restartingBackend.value = false
    }
  }

  return {
    reloadingConfigFile,
    updatingGEODatabases,
    flushingFakeIPData,
    flushingDNSCache,
    upgradingBackend,
    upgradingUI,
    restartingBackend,
    fetchingRemoteConfig,
    reloadConfigFileAPI,
    flushFakeIPDataAPI,
    flushDNSCacheAPI,
    updateGEODatabasesAPI,
    upgradeBackendAPI,
    upgradeUIAPI,
    restartBackendAPI,
    fetchRemoteConfigAPI,
  }
}
