import type {
  Proxy,
  ProxyNodeWithProvider,
  ProxyProvider,
  ProxyWithProvider,
} from '~/types'
import { defineStore } from 'pinia'
import { shallowReactive } from 'vue'
import {
  closeAllConnectionsAPI,
  closeSingleConnectionAPI,
  fetchProxiesAPI,
  fetchProxyProvidersAPI,
  proxyGroupLatencyTestAPI,
  proxyLatencyTestAPI,
  selectProxyInGroupAPI,
  unfixProxyInGroupAPI,
  updateProxyProviderAPI,
} from '~/composables/useApi'

export interface ProxyNodeView {
  name: string
  type: string
  udp: boolean
  xudp: boolean
  tfo: boolean
  alive?: boolean
  provider: string
  // The member this group directly selects (the kernel's `now`) — ONE hop, not
  // recursively resolved to the leaf (use getNowProxyNodeName for the leaf).
  // undefined for a leaf node. Internalizes the `latency`-as-now alias so the
  // trap field never surfaces on the view.
  selectedNodeName?: string
}

interface ProxyInfo {
  name: string
  alive?: boolean
  udp: boolean
  tfo: boolean
  latencyTestHistory: Record<string, Proxy['history'] | undefined>
  latency: string
  xudp: boolean
  type: string
  provider: string
  /** Member names for groups (Selector/URLTest/LoadBalance/Fallback/Relay). */
  all?: string[]
}

export const useProxiesStore = defineStore('proxies', () => {
  const configStore = useConfigStore()
  const connectionsStore = useConnectionsStore()

  // State
  const proxies = ref<ProxyWithProvider[]>([])
  const proxyProviders = ref<
    (ProxyProvider & { proxies: ProxyNodeWithProvider[] })[]
  >([])
  const latencyMap = ref<Record<string, Record<string, number> | undefined>>({})
  const proxyNodeMap = ref<Record<string, ProxyInfo>>({})

  // Mihomo's group history does not identify which selection produced it.
  // Keep interactive group probes separate from member readings and scoped
  // to the selection chain that the dashboard observed when probing.
  const groupProbes = shallowReactive<
    Record<
      string,
      {
        selection: string
        history: Record<string, Proxy['history']>
      }
    >
  >({})

  // Loading states
  const proxyLatencyTestingMap = ref<Record<string, boolean>>({})
  const proxyGroupLatencyTestingMap = ref<Record<string, boolean>>({})
  const proxyProviderLatencyTestingMap = ref<Record<string, boolean>>({})
  const updatingMap = ref<Record<string, boolean>>({})
  const isAllProviderUpdating = ref(false)
  // True once the first fetchProxies has settled (success or failure) — gates
  // the proxies page's skeleton / empty state so the toolbar no longer floats
  // over a blank void before the first load resolves.
  const proxiesLoaded = ref(false)

  // Collapsed map for UI state
  const collapsedMap = useLocalStorage<Record<string, boolean>>(
    'collapsedMap',
    {},
  )

  // Helper: Get latency from proxy
  const getLatencyFromProxy = (
    proxy: Pick<Proxy, 'extra' | 'history' | 'testUrl'>,
    fallbackDefault = true,
  ) => {
    const extra = (proxy.extra || {}) as Record<
      string,
      { history?: Proxy['history'] }
    >

    const result = Object.keys(extra).reduce(
      (acc, testUrl) => {
        const data = extra[testUrl]
        const delay =
          data?.history?.at(-1)?.delay ??
          configStore.latencyQualityMap.NOT_CONNECTED

        acc.allTestUrlLatency[testUrl] = delay
        acc.allTestUrlLatencyHistory[testUrl] = data?.history

        return acc
      },
      {
        allTestUrlLatency: {} as Record<string, number>,
        allTestUrlLatencyHistory: {} as Record<
          string,
          Proxy['history'] | undefined
        >,
      },
    )

    if (fallbackDefault) {
      const defaultTestUrl = configStore.resolveLatencyTestUrl(proxy.testUrl)
      const isDefaultTestUrlLatencyExists =
        defaultTestUrl in result.allTestUrlLatency

      if (!isDefaultTestUrlLatencyExists) {
        const delay =
          proxy.history?.at(-1)?.delay ??
          configStore.latencyQualityMap.NOT_CONNECTED
        result.allTestUrlLatency[defaultTestUrl] = delay
        result.allTestUrlLatencyHistory[defaultTestUrl] = proxy.history
      }
    }

    return result
  }

  const normalizeLatencyTestUrl = (testUrl: string | null) =>
    configStore.resolveLatencyTestUrl(testUrl)

  // First positive (successful) latency among a node's per-test-url readings.
  // NOT_CONNECTED (0) reads are treated as "no data" and skipped, so a node
  // that only succeeded under a different test url (e.g. its provider's own
  // health-check url) still surfaces a value instead of "---".
  const findPositiveLatency = (
    latencies: Record<string, number> | undefined,
  ) => {
    if (!latencies) return undefined
    for (const value of Object.values(latencies)) {
      if (value > 0) return value
    }
    return undefined
  }

  // Average of the successful (delay > 0) readings a load-balance group spreads
  // across its members, rounded to a whole ms. A load-balance group has no
  // single selected member (its `now` is empty), so the selected-member
  // fallback that works for the other group types resolves to the group
  // itself — which has no reading of its own. Averaging the members is the
  // honest single number for "where my traffic actually goes". Members without
  // a reading are skipped rather than counted as 0, so one dead member doesn't
  // drag the average toward NOT_CONNECTED.
  const averageLoadBalanceLatency = (
    name: string,
    finalTestUrl: string,
  ): number | undefined => {
    const members = proxyNodeMap.value[name]?.all
    if (!members?.length) return undefined
    const readings: number[] = []
    for (const member of members) {
      const latencies = latencyMap.value[member]
      const reading = latencies?.[finalTestUrl]
      if (reading && reading > 0) readings.push(reading)
      else {
        const reused = findPositiveLatency(latencies)
        if (reused) readings.push(reused)
      }
    }
    if (!readings.length) return undefined
    return Math.round(readings.reduce((sum, v) => sum + v, 0) / readings.length)
  }

  // The best member's recorded series, used for the stability bar. A load-
  // balance group has no series of its own, so surface the member with the
  // lowest successful reading under the requested url (falling back to any
  // successful series, mirroring pickLatencyHistory).
  const loadBalanceHistory = (
    name: string,
    finalTestUrl: string,
  ): Proxy['history'] | undefined => {
    const members = proxyNodeMap.value[name]?.all
    if (!members?.length) return undefined
    let best: { series: Proxy['history']; delay: number } | undefined
    for (const member of members) {
      const series = pickLatencyHistory(
        proxyNodeMap.value[member]?.latencyTestHistory ?? {},
        finalTestUrl,
      )
      const lastDelay = series?.at(-1)?.delay ?? 0
      if (lastDelay <= 0) continue
      if (!best || lastDelay < best.delay)
        best = { series: series as Proxy['history'], delay: lastDelay }
    }
    return best?.series
  }

  const hasSuccessfulLatency = (history: Proxy['history'] | undefined) =>
    history?.some(({ delay }) => delay > 0) ?? false

  // Successful latency series for the requested url, else any successful
  // series the node recorded under another url. A non-empty series can still
  // contain only failed probes (delay 0); treating that as usable makes the
  // stability bar stay gray while the pill falls back to a provider reading.
  // If nothing succeeded anywhere, keep the requested failure history so the
  // UI can still show those attempts.
  const pickLatencyHistory = (
    histories: Record<string, Proxy['history'] | undefined>,
    finalTestUrl: string,
  ) => {
    const exact = histories[finalTestUrl]
    if (hasSuccessfulLatency(exact)) return exact
    for (const series of Object.values(histories)) {
      if (hasSuccessfulLatency(series)) return series
    }
    return exact?.length ? exact : undefined
  }

  const replaceNodeLatency = (
    nodeName: string,
    finalTestUrl: string,
    delay: number,
  ) => {
    latencyMap.value = {
      ...latencyMap.value,
      [nodeName]: {
        ...(latencyMap.value[nodeName] || {}),
        [finalTestUrl]: delay,
      },
    }
  }

  // Cap matches the clash core's per-test-url history bound so the UI bar
  // stays bounded between server fetches.
  const LATENCY_HISTORY_MAX = 10

  const appendLatencyHistoryEntry = (
    nodeName: string,
    finalTestUrl: string,
    delay: number,
  ) => {
    const existingNode = proxyNodeMap.value[nodeName]
    const previousHistories = existingNode?.latencyTestHistory ?? {}
    const previousEntries = previousHistories[finalTestUrl] ?? []
    const entry = { time: new Date().toISOString(), delay }
    const nextEntries = [...previousEntries, entry].slice(-LATENCY_HISTORY_MAX)

    const nextNode: ProxyInfo = existingNode
      ? {
          ...existingNode,
          latencyTestHistory: {
            ...previousHistories,
            [finalTestUrl]: nextEntries,
          },
        }
      : {
          name: nodeName,
          alive: undefined,
          udp: false,
          tfo: false,
          xudp: false,
          type: '',
          latency: '',
          provider: '',
          latencyTestHistory: { [finalTestUrl]: nextEntries },
        }

    proxyNodeMap.value = { ...proxyNodeMap.value, [nodeName]: nextNode }
  }

  const clearLatencyTestStateForNodes = (
    nodeNames: string[],
    testUrl: string | null,
  ) => {
    const finalTestUrl = normalizeLatencyTestUrl(testUrl)
    const nodeSet = new Set(
      nodeNames
        .map((name) => getNowProxyNodeName(name))
        .filter((name): name is string => !!name),
    )
    if (nodeSet.size === 0) return

    const nextLatencyMap = { ...latencyMap.value }
    nodeSet.forEach((nodeName) => {
      nextLatencyMap[nodeName] = {
        ...(nextLatencyMap[nodeName] || {}),
        [finalTestUrl]: configStore.latencyQualityMap.NOT_CONNECTED,
      }
    })
    latencyMap.value = nextLatencyMap
  }

  const clearLatencyTestStateForGroup = (
    groupName: string,
    testUrl: string | null = null,
  ) => {
    const currentProxyGroup = proxies.value.find(
      (item) => item.name === groupName,
    )
    clearLatencyTestStateForNodes(
      currentProxyGroup?.all ?? [groupName],
      testUrl || currentProxyGroup?.testUrl || null,
    )
  }

  const recordLatencyTestResult = (
    nodeName: string,
    testUrl: string | null,
    delay: number,
  ) => {
    const resolvedNodeName = getNowProxyNodeName(nodeName)
    const finalTestUrl = normalizeLatencyTestUrl(testUrl)
    const resultDelay = Number.isFinite(delay)
      ? delay
      : configStore.latencyQualityMap.NOT_CONNECTED

    replaceNodeLatency(resolvedNodeName, finalTestUrl, resultDelay)
  }

  const recordLatencyTestResults = (
    results: Record<string, number>,
    testUrl: string | null,
  ) => {
    const entries = Object.entries(results)
    if (entries.length === 0) return
    const finalTestUrl = normalizeLatencyTestUrl(testUrl)
    const nextLatencyMap = { ...latencyMap.value }
    entries.forEach(([nodeName, delay]) => {
      const resolvedNodeName = getNowProxyNodeName(nodeName)
      const resultDelay = Number.isFinite(delay)
        ? delay
        : configStore.latencyQualityMap.NOT_CONNECTED
      nextLatencyMap[resolvedNodeName] = {
        ...(nextLatencyMap[resolvedNodeName] || {}),
        [finalTestUrl]: resultDelay,
      }
    })
    latencyMap.value = nextLatencyMap
  }

  // Set proxies info
  const setProxiesInfo = (
    proxyList: (ProxyWithProvider | ProxyNodeWithProvider)[],
  ) => {
    const newProxyNodeMap: Record<string, ProxyInfo> = {}
    const newLatencyMap: Record<string, Record<string, number>> = {}

    proxyList.forEach((proxy) => {
      const { allTestUrlLatency, allTestUrlLatencyHistory } =
        getLatencyFromProxy(proxy)

      const { udp, xudp, type, now, name, tfo, provider = '' } = proxy
      const alive = 'alive' in proxy ? proxy.alive : undefined
      const all = 'all' in proxy ? proxy.all : undefined

      newProxyNodeMap[proxy.name] = {
        alive,
        udp,
        xudp,
        type,
        latency: now,
        latencyTestHistory: allTestUrlLatencyHistory,
        name,
        tfo,
        provider,
        all,
      }

      newLatencyMap[proxy.name] = allTestUrlLatency
    })

    proxyNodeMap.value = newProxyNodeMap
    latencyMap.value = newLatencyMap
    for (const [name, probe] of Object.entries(groupProbes)) {
      if (
        !isGroupProbeTarget(name) ||
        probe.selection !== groupSelection(name)
      ) {
        delete groupProbes[name]
      }
    }
  }

  // Fetch proxies
  const fetchProxiesImpl = async () => {
    const [{ providers }, { proxies: proxiesData }] = await Promise.all([
      fetchProxyProvidersAPI(),
      fetchProxiesAPI(),
    ])

    const proxiesWithTestUrl = Object.values(proxiesData).map((proxy) => {
      if (!proxy.all?.length) return proxy
      // Two proxy-providers can each contribute a member of the same name, so
      // mihomo lists it twice in `all`. Every API (select / latency / `now`) is
      // name-keyed, so the duplicate is indistinguishable — keeping it lights up
      // two rows for one selection. Collapse to the first occurrence.
      const all = [...new Set(proxy.all)]
      if (!proxy.testUrl) {
        const { testUrl, timeout } = providers?.[proxy.name] || {}
        return { ...proxy, all, testUrl, timeout }
      }
      return { ...proxy, all }
    })

    const sortIndex = [...(proxiesData.GLOBAL?.all ?? []), 'GLOBAL']
    const sortedProxies = Object.values(proxiesWithTestUrl)
      .filter((proxy) => proxy.all?.length)
      .sort(
        (prev, next) =>
          sortIndex.indexOf(prev.name) - sortIndex.indexOf(next.name),
      )

    const sortedProviders = Object.values(providers).filter(
      (provider) =>
        provider.name !== 'default' && provider.vehicleType !== 'Compatible',
    )

    const allProxies = [
      ...proxiesWithTestUrl,
      ...sortedProviders.flatMap((provider) =>
        provider.proxies
          .filter((proxy) => !(proxy.name in proxiesData))
          .map((proxy) => ({ ...proxy, provider: provider.name })),
      ),
    ]

    proxies.value = sortedProxies
    proxyProviders.value = sortedProviders as typeof proxyProviders.value
    setProxiesInfo(allProxies)
  }

  // Flip the loaded flag once the first attempt settles (success OR failure) so
  // the page can show a skeleton / empty state instead of a blank void. The
  // rejection still propagates to callers exactly as before.
  const fetchProxies = async () => {
    try {
      await fetchProxiesImpl()
    } finally {
      proxiesLoaded.value = true
    }
  }

  // Close active connections currently routed through a group so a selection
  // change (manual pick or unpin) takes effect immediately instead of waiting
  // for the existing connections to die naturally. No-op unless the user opted
  // into autoCloseConns.
  const closeConnectionsThroughGroup = async (groupName: string) => {
    if (!configStore.autoCloseConns) return

    const activeConns = connectionsStore.restructRawMsgToConnection(
      connectionsStore.latestConnectionMsg?.connections ?? [],
      [],
    )
    if (activeConns.length === 0) return

    const closePromises = activeConns
      .filter(({ chains }) => chains.includes(groupName))
      .map(({ id }) => closeSingleConnectionAPI(id))
    await Promise.allSettled(closePromises)
  }

  // Close every active connection so a routing change that affects the whole
  // session — switching running mode (rule/global/direct) or activating a
  // different profile — takes effect immediately instead of waiting for the
  // existing connections to die naturally. Unlike closeConnectionsThroughGroup,
  // a mode/profile switch can re-route any connection regardless of which group
  // it currently flows through, so we close all of them. No-op unless the user
  // opted into autoCloseConns.
  const closeAllConnections = async () => {
    if (!configStore.autoCloseConns) return

    await closeAllConnectionsAPI()
  }

  // Select proxy in group
  const selectProxyInGroup = async (proxy: Proxy, proxyName: string) => {
    await selectProxyInGroupAPI(proxy.name, proxyName)
    await fetchProxies()
    await closeConnectionsThroughGroup(proxy.name)
  }

  // Clear a manual pin on an automatic group (url-test/fallback/load-balance),
  // restoring automatic selection.
  const unfixProxyInGroup = async (groupName: string) => {
    await unfixProxyInGroupAPI(groupName)
    await fetchProxies()
    await closeConnectionsThroughGroup(groupName)
  }

  const isGroupProbeTarget = (name: string) => {
    const node = proxyNodeMap.value[name]
    return (
      !!node &&
      (!!node.latency ||
        ['selector', 'urltest', 'fallback', 'loadbalance', 'relay'].includes(
          node.type.toLowerCase(),
        ))
    )
  }

  const isLoadBalance = (name: string) =>
    proxyNodeMap.value[name]?.type.toLowerCase() === 'loadbalance'

  const groupSelection = (name: string) => {
    const chain = []
    const visited = new Set<string>()
    let current = name
    while (current && !visited.has(current)) {
      visited.add(current)
      chain.push(current)
      const node = proxyNodeMap.value[current]
      // LoadBalance has no stable selected member.
      if (!node || node.type.toLowerCase() === 'loadbalance') break
      current = node.latency
    }
    return JSON.stringify(chain)
  }

  const groupProbeHistory = (name: string, testUrl: string) => {
    const probe = groupProbes[name]
    return probe?.selection === groupSelection(name)
      ? (probe.history[testUrl] ?? [])
      : []
  }

  // Get now proxy node name (recursive)
  const getNowProxyNodeName = (name: string): string => {
    let node: ProxyInfo | undefined = proxyNodeMap.value[name]

    if (!name || !node) return name

    const visited = new Set<string>()
    while (node && node.latency && node.latency !== node.name) {
      if (node.type.toLowerCase() === 'loadbalance' || visited.has(node.name))
        return node.name
      visited.add(node.name)
      const nextNode: ProxyInfo | undefined = proxyNodeMap.value[node.latency]
      if (!nextNode) return node.name
      node = nextNode
    }

    return node?.name ?? name
  }

  // Get latency by name
  const getLatencyByName = (name: string, testUrl: string | null) => {
    const finalTestUrl = configStore.resolveLatencyTestUrl(testUrl)
    if (isGroupProbeTarget(name)) {
      // An interactive probe taken this session wins.
      const probe = groupProbeHistory(name, finalTestUrl)
      if (probe.length)
        return (
          probe.at(-1)?.delay ?? configStore.latencyQualityMap.NOT_CONNECTED
        )
      // No probe this session (#2287 made groupProbes the sole group source, so
      // the fetch/batch-test reading in `latencyMap` was silently dropped).
      if (isLoadBalance(name)) {
        // Load-balance spreads across all members, so the selected-member
        // fallback is meaningless — average the members instead.
        return (
          averageLoadBalanceLatency(name, finalTestUrl) ??
          configStore.latencyQualityMap.NOT_CONNECTED
        )
      }
      // Fall back to the group's currently-selected member — the pre-#2287
      // behavior.
      const member = latencyMap.value[getNowProxyNodeName(name)]
      return (
        member?.[finalTestUrl] ??
        findPositiveLatency(member) ??
        configStore.latencyQualityMap.NOT_CONNECTED
      )
    }
    const latencyMapValue = latencyMap.value
    const nowName = getNowProxyNodeName(name)

    const nodeLatencies = latencyMapValue[nowName]
    const groupLatencies = latencyMapValue[name]

    // A successful reading for the requested test url always wins.
    const direct = nodeLatencies?.[finalTestUrl]
    if (direct) return direct
    const groupDirect = groupLatencies?.[finalTestUrl]
    if (groupDirect) return groupDirect

    // The requested url has no successful reading — either the key is missing,
    // or it's present but NOT_CONNECTED (0). The latter happens when a node was
    // only ever health-checked under its provider's own test url: the proxies
    // view queries the global url and would otherwise show "---" forever even
    // though a real measurement exists. Reuse any successful reading instead.
    const reused =
      findPositiveLatency(nodeLatencies) ?? findPositiveLatency(groupLatencies)
    if (reused != null) return reused

    // Nothing succeeded anywhere — surface NOT_CONNECTED so the pill shows "---".
    return direct ?? groupDirect ?? configStore.latencyQualityMap.NOT_CONNECTED
  }

  // Get latency history by name
  const getLatencyHistoryByName = (name: string, testUrl: string | null) => {
    const finalTestUrl = configStore.resolveLatencyTestUrl(testUrl)
    if (isGroupProbeTarget(name)) {
      const probe = groupProbeHistory(name, finalTestUrl)
      if (probe.length) return probe
      // Mirror getLatencyByName: no probe this session, so surface the
      // currently-selected member's recorded series rather than leaving the
      // bar blank. Load-balance has no selected member — use the best member's.
      if (isLoadBalance(name))
        return loadBalanceHistory(name, finalTestUrl) ?? []
      const member = proxyNodeMap.value[getNowProxyNodeName(name)]
      return (
        pickLatencyHistory(member?.latencyTestHistory ?? {}, finalTestUrl) ?? []
      )
    }
    const nowProxyNodeName = getNowProxyNodeName(name)
    const nowHistories =
      proxyNodeMap.value[nowProxyNodeName]?.latencyTestHistory || {}
    const proxyHistories = proxyNodeMap.value[name]?.latencyTestHistory || {}

    // Prefer the requested url's series; otherwise reuse any non-empty series
    // the node recorded under another url so the bar mirrors getLatencyByName.
    return (
      pickLatencyHistory(nowHistories, finalTestUrl) ??
      pickLatencyHistory(proxyHistories, finalTestUrl) ??
      []
    )
  }

  // Check if proxy is a group
  const isProxyGroup = (name: string) => {
    const proxyNode = proxyNodeMap.value[name]
    if (!proxyNode) return false

    return (
      ['direct', 'reject', 'loadbalance'].includes(
        proxyNode.type.toLowerCase(),
      ) || !!proxyNode.latency
    )
  }

  // Honest, caller-facing projection of a node. Resolves the kernel's
  // `latency`-as-now alias into selectedNodeName so callers never see the trap.
  const getNode = (name: string): ProxyNodeView | undefined => {
    const info = proxyNodeMap.value[name]
    if (!info) return undefined

    const selectedNodeName =
      info.latency && info.latency !== info.name ? info.latency : undefined

    return {
      name: info.name,
      type: info.type,
      udp: info.udp,
      xudp: info.xudp,
      tfo: info.tfo,
      alive: info.alive,
      provider: info.provider,
      selectedNodeName,
    }
  }

  const aliveNodeNames = (names: string[]): string[] =>
    names.filter((name) => proxyNodeMap.value[name]?.alive === true)

  const nodeNames = (): string[] => Object.keys(proxyNodeMap.value)

  // Consolidated per-node "is a latency test running" flag: the node's own
  // test, its provider's batch test, or its group's batch test. Each caller
  // passes only the context it has (a leaf row has no groupName), preserving
  // its current OR-arity.
  const isTesting = (
    name: string,
    opts: { providerName?: string; groupName?: string } = {},
  ): boolean =>
    proxyLatencyTestingMap.value[name] ||
    (opts.providerName
      ? proxyProviderLatencyTestingMap.value[opts.providerName] || false
      : false) ||
    (opts.groupName
      ? proxyGroupLatencyTestingMap.value[opts.groupName] || false
      : false) ||
    false

  // Test-only seam: the maps are no longer exported, so specs seed through here
  // instead of assigning store.proxyNodeMap / store.latencyMap directly.
  const __seed = (partial: {
    nodes?: Record<string, ProxyInfo>
    latency?: Record<string, Record<string, number>>
  }) => {
    if (partial.nodes) proxyNodeMap.value = partial.nodes
    if (partial.latency) latencyMap.value = partial.latency
  }

  // Proxy latency test
  const proxyLatencyTest = async (
    proxyName: string,
    provider: string,
    testUrl: string | null,
    timeout: number | null,
  ) => {
    const nodeName = proxyName
    const finalTestUrl = normalizeLatencyTestUrl(testUrl)
    const group = isGroupProbeTarget(nodeName)
    if (group && proxyLatencyTestingMap.value[nodeName]) return
    const selection = group ? groupSelection(nodeName) : undefined
    let probe = groupProbes[nodeName]
    if (selection !== undefined && probe?.selection !== selection) {
      probe = { selection, history: {} }
      groupProbes[nodeName] = probe
    }
    const recordGroupProbe = (delay: number) => {
      if (
        !probe ||
        groupProbes[nodeName] !== probe ||
        selection !== groupSelection(nodeName)
      )
        return
      const history = [
        ...(probe.history[finalTestUrl] ?? []),
        {
          time: new Date().toISOString(),
          delay,
        },
      ].slice(-LATENCY_HISTORY_MAX)
      groupProbes[nodeName] = {
        ...probe,
        history: { ...probe.history, [finalTestUrl]: history },
      }
    }
    const nodeRecommendationStore = useNodeRecommendationStore()
    // The Latency pill renders a spinner while this flag is set, hiding the
    // underlying value entirely, so there's no reason to clear it pre-flight
    // — clearing it only leaks "---" out the other side when the test fails.
    proxyLatencyTestingMap.value[nodeName] = true

    try {
      const { delay } = await proxyLatencyTestAPI(
        nodeName,
        group ? '' : provider,
        finalTestUrl,
        timeout ?? configStore.latencyTestTimeoutDuration,
      )

      if (group) {
        recordGroupProbe(delay)
        return
      }
      recordLatencyTestResult(nodeName, finalTestUrl, delay)
      appendLatencyHistoryEntry(nodeName, finalTestUrl, delay)
      nodeRecommendationStore.recordTestResult(
        nodeName,
        delay > 0 ? delay : null,
        delay > 0,
      )
    } catch {
      if (group) {
        recordGroupProbe(configStore.latencyQualityMap.NOT_CONNECTED)
        return
      }
      // Transport failure (timeout/network): leave latencyMap untouched so the
      // pill keeps showing the last known value. Record a failure datapoint
      // so the stability bar / sparkline still reflect the failed attempt.
      appendLatencyHistoryEntry(
        nodeName,
        finalTestUrl,
        configStore.latencyQualityMap.NOT_CONNECTED,
      )
      nodeRecommendationStore.recordTestResult(nodeName, null, false)
    } finally {
      proxyLatencyTestingMap.value[nodeName] = false
    }
  }

  // Proxy group latency test
  const proxyGroupLatencyTest = async (proxyGroupName: string) => {
    const nodeRecommendationStore = useNodeRecommendationStore()
    proxyGroupLatencyTestingMap.value[proxyGroupName] = true

    const currentProxyGroup = proxies.value.find(
      (item) => item.name === proxyGroupName,
    )
    const finalTestUrl = configStore.resolveLatencyTestUrl(
      currentProxyGroup?.testUrl,
    )
    const memberNames = currentProxyGroup?.all ?? [proxyGroupName]

    try {
      const results = await proxyGroupLatencyTestAPI(
        proxyGroupName,
        finalTestUrl,
        currentProxyGroup?.timeout ?? configStore.latencyTestTimeoutDuration,
      )
      await fetchProxies()
      recordLatencyTestResults(results, finalTestUrl)
      nodeRecommendationStore.recordBatchResults(results)
    } catch {
      // Transport failure: leave latencyMap untouched (pills keep their last
      // known values) and only record failure datapoints in history /
      // recommendation so the bar/sparkline reflect the failed attempt.
      const failedDelay = configStore.latencyQualityMap.NOT_CONNECTED
      const failedResults: Record<string, number> = {}
      for (const memberName of memberNames) {
        const resolved = getNowProxyNodeName(memberName)
        if (!resolved) continue
        failedResults[resolved] = failedDelay
        appendLatencyHistoryEntry(resolved, finalTestUrl, failedDelay)
      }
      nodeRecommendationStore.recordBatchResults(failedResults)
    } finally {
      proxyGroupLatencyTestingMap.value[proxyGroupName] = false
    }
  }

  // Update provider
  const updateProviderByProviderName = async (providerName: string) => {
    updatingMap.value[providerName] = true

    try {
      await updateProxyProviderAPI(providerName)
    } catch {
      /* empty */
    }

    try {
      await fetchProxies()
    } finally {
      updatingMap.value[providerName] = false
    }
  }

  // Update all providers
  const updateAllProvider = async () => {
    isAllProviderUpdating.value = true

    try {
      await Promise.allSettled(
        proxyProviders.value.map((provider) =>
          updateProxyProviderAPI(provider.name),
        ),
      )
      await fetchProxies()
    } finally {
      isAllProviderUpdating.value = false
    }
  }

  const PROVIDER_LATENCY_BATCH_SIZE = 10

  // Proxy provider latency test
  const proxyProviderLatencyTest = async (providerName: string) => {
    const nodeRecommendationStore = useNodeRecommendationStore()
    proxyProviderLatencyTestingMap.value[providerName] = true

    const provider = proxyProviders.value.find(
      (item) => item.name === providerName,
    )
    const finalTestUrl = configStore.resolveLatencyTestUrl(provider?.testUrl)
    const timeout = provider?.timeout ?? configStore.latencyTestTimeoutDuration
    const memberNames = provider?.proxies.map((proxy) => proxy.name) ?? []
    const results: Record<string, number> = {}
    let failedCount = 0

    try {
      for (
        let i = 0;
        i < memberNames.length;
        i += PROVIDER_LATENCY_BATCH_SIZE
      ) {
        const batch = memberNames.slice(i, i + PROVIDER_LATENCY_BATCH_SIZE)
        await Promise.all(
          batch.map(async (memberName) => {
            const nodeName = getNowProxyNodeName(memberName)
            try {
              const { delay } = await proxyLatencyTestAPI(
                nodeName,
                providerName,
                finalTestUrl,
                timeout,
              )
              results[nodeName] = delay
              recordLatencyTestResult(nodeName, finalTestUrl, delay)
              appendLatencyHistoryEntry(nodeName, finalTestUrl, delay)
            } catch {
              failedCount++
              const failedDelay = configStore.latencyQualityMap.NOT_CONNECTED
              results[nodeName] = failedDelay
              appendLatencyHistoryEntry(nodeName, finalTestUrl, failedDelay)
            }
          }),
        )
      }

      try {
        await fetchProxies()
      } catch {
        /* best-effort refresh */
      }
      recordLatencyTestResults(results, finalTestUrl)
      nodeRecommendationStore.recordBatchResults(results)
      if (memberNames.length > 0 && failedCount === memberNames.length) {
        throw new Error(
          `All latency probes failed for provider "${providerName}"`,
        )
      }
    } finally {
      proxyProviderLatencyTestingMap.value[providerName] = false
    }
  }

  return {
    proxies,
    proxyProviders,
    proxiesLoaded,
    proxyLatencyTestingMap,
    proxyGroupLatencyTestingMap,
    proxyProviderLatencyTestingMap,
    updatingMap,
    isAllProviderUpdating,
    collapsedMap,
    fetchProxies,
    closeAllConnections,
    selectProxyInGroup,
    unfixProxyInGroup,
    getNowProxyNodeName,
    getNode,
    aliveNodeNames,
    nodeNames,
    isTesting,
    __seed,
    getLatencyByName,
    getLatencyHistoryByName,
    clearLatencyTestStateForNodes,
    clearLatencyTestStateForGroup,
    recordLatencyTestResult,
    recordLatencyTestResults,
    isProxyGroup,
    proxyLatencyTest,
    proxyGroupLatencyTest,
    updateProviderByProviderName,
    updateAllProvider,
    proxyProviderLatencyTest,
  }
})
