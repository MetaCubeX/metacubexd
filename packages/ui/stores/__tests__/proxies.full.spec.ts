import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useProxiesStore } from '../proxies'
import { GROUP_EXPECTED, LEAF_DELAY, mockProxies, TEST_URL } from './fixtures'

const apiMocks = vi.hoisted(() => ({
  fetchProxyProvidersAPI: vi.fn(),
  fetchProxiesAPI: vi.fn(),
  proxyLatencyTestAPI: vi.fn(),
  proxyGroupLatencyTestAPI: vi.fn(),
  unfixProxyInGroupAPI: vi.fn(),
}))

vi.mock('~/composables/useApi', () => ({
  closeAllConnectionsAPI: vi.fn(),
  closeSingleConnectionAPI: vi.fn(),
  fetchProxiesAPI: apiMocks.fetchProxiesAPI,
  fetchProxyProvidersAPI: apiMocks.fetchProxyProvidersAPI,
  proxyGroupLatencyTestAPI: apiMocks.proxyGroupLatencyTestAPI,
  proxyLatencyTestAPI: apiMocks.proxyLatencyTestAPI,
  proxyProviderHealthCheckAPI: vi.fn(),
  selectProxyInGroupAPI: vi.fn(),
  unfixProxyInGroupAPI: apiMocks.unfixProxyInGroupAPI,
  updateProxyProviderAPI: vi.fn(),
}))

const mockConfigStore = {
  autoCloseConns: false,
  latencyQualityMap: { NOT_CONNECTED: 0, MEDIUM: 200, HIGH: 500 },
  latencyTestTimeoutDuration: 5000,
  urlForLatencyTest: TEST_URL,
  resolveLatencyTestUrl: (groupTestUrl?: string | null) =>
    groupTestUrl || mockConfigStore.urlForLatencyTest,
}

vi.stubGlobal('useConfigStore', () => mockConfigStore)
vi.stubGlobal('useConnectionsStore', () => ({
  latestConnectionMsg: null,
  restructRawMsgToConnection: vi.fn(() => []),
}))

const recordTestResultMock = vi.fn()
const recordBatchResultsMock = vi.fn()
vi.stubGlobal('useNodeRecommendationStore', () => ({
  recordTestResult: recordTestResultMock,
  recordBatchResults: recordBatchResultsMock,
}))

const mockProviders = {
  providers: {
    SG: {
      name: 'SG',
      type: 'Selector',
      proxies: [],
      url: TEST_URL,
      interval: 300,
      lazy: false,
      override: {},
      healthCheck: {},
    },
  },
}

async function load() {
  apiMocks.fetchProxiesAPI.mockResolvedValue(mockProxies)
  apiMocks.fetchProxyProvidersAPI.mockResolvedValue(mockProviders)
  const store = useProxiesStore()
  await store.fetchProxies()
  return store
}

beforeEach(() => {
  setActivePinia(createPinia())
  vi.clearAllMocks()
  recordTestResultMock.mockClear()
  recordBatchResultsMock.mockClear()
  apiMocks.proxyLatencyTestAPI.mockReset()
  apiMocks.proxyGroupLatencyTestAPI.mockReset()
})

describe('proxies store — latency on full sanitized fixture', () => {
  it('exposes leaf latencies from the fetched payload', async () => {
    const store = await load()
    for (const [name, delay] of Object.entries(LEAF_DELAY)) {
      expect(store.getLatencyByName(name, TEST_URL)).toBe(delay)
    }
    // Non-proxied / no-reading leaves stay NOT_CONNECTED (0).
    expect(store.getLatencyByName('DIRECT', TEST_URL)).toBe(0)
    expect(store.getLatencyByName('REJECT', TEST_URL)).toBe(0)
  })

  it('shows each group its currently-selected member’s reading (the #2287 fix)', async () => {
    const store = await load()
    for (const [group, delay] of Object.entries(GROUP_EXPECTED)) {
      expect(store.getLatencyByName(group, TEST_URL)).toBe(delay)
    }
  })

  it('falls back to NOT_CONNECTED when a group’s member has no reading', async () => {
    const store = await load()
    // BLOCK -> DIRECT, which has no recorded reading.
    expect(store.getLatencyByName('BLOCK', TEST_URL)).toBe(0)
  })

  it('resolves nested groups down to the leaf’s reading', async () => {
    const store = await load()
    // GLOBAL -> PROXY -> SG -> SG 02 (57)
    expect(store.getLatencyByName('GLOBAL', TEST_URL)).toBe(LEAF_DELAY['SG 02'])
  })

  it('exposes the member’s latency history for a group', async () => {
    const store = await load()
    // SG -> SG 02: its extra history reading = 57
    expect(store.getLatencyHistoryByName('SG', TEST_URL).at(-1)?.delay).toBe(57)
    expect(store.getLatencyHistoryByName('JP', TEST_URL).at(-1)?.delay).toBe(
      128,
    )
  })

  it('averages member latencies for a load-balance group', async () => {
    const store = await load()
    // LB has all=[SG 01(32), SG 02(57)] -> avg(32,57)=45
    expect(store.getLatencyByName('LB', TEST_URL)).toBe(45)
    // History: best member (lowest last delay = SG 01, 32) -> series last = 32
    expect(store.getLatencyHistoryByName('LB', TEST_URL).at(-1)?.delay).toBe(32)
  })

  it('lets a live interactive probe override the group fallback', async () => {
    apiMocks.proxyLatencyTestAPI.mockResolvedValue({ delay: 99 })
    const store = await load()

    await store.proxyLatencyTest('PROXY', '', TEST_URL, 5000)
    // The fresh probe reading replaces the member-derived fallback.
    expect(store.getLatencyByName('PROXY', TEST_URL)).toBe(99)
    expect(store.proxyLatencyTestingMap.PROXY).toBe(false)
  })

  it('records a leaf probe through the normal latency path', async () => {
    apiMocks.proxyLatencyTestAPI.mockResolvedValue({ delay: 21 })
    const store = await load()

    await store.proxyLatencyTest('SG 01', 'provider-a', TEST_URL, 5000)
    expect(store.getLatencyByName('SG 01', TEST_URL)).toBe(21)
    expect(recordTestResultMock).toHaveBeenCalledWith('SG 01', 21, true)
  })
})
