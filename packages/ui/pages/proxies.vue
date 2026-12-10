<script setup lang="ts">
import type { MobileNavReselectDetail } from '~/constants'
import type {
  ProxyNodeWithProvider,
  ProxyProvider,
  Proxy as ProxyType,
} from '~/types'
import {
  IconActivity,
  IconArrowUp,
  IconBrandSpeedtest,
  IconChevronsDown,
  IconChevronsUp,
  IconEdit,
  IconGlobe,
  IconReload,
  IconSearch,
  IconSettings,
  IconX,
} from '@tabler/icons-vue'
import Button from '~/components/Button.vue'
import ConnectivityBoard from '~/components/ConnectivityBoard.vue'
import ProviderProxyNodes from '~/components/proxies/ProviderProxyNodes.vue'
import ProxyGroupActions from '~/components/proxies/ProxyGroupActions.vue'
import ProxyGroupSearch from '~/components/proxies/ProxyGroupSearch.vue'
import ProxyGroupTitle from '~/components/proxies/ProxyGroupTitle.vue'
import ProxyNodes from '~/components/proxies/ProxyNodes.vue'
import ProxyProviderTitle from '~/components/proxies/ProxyProviderTitle.vue'
import { useBatchLatencyTest } from '~/composables/useBatchLatencyTest'
import {
  MOBILE_NAV_RESELECT_EVENT,
  PROXIES_DISPLAY_MODE,
  ROUTES,
} from '~/constants'
import {
  filterProxiesByAvailability,
  filterProxiesByName,
  sortProxiesByOrderingType,
} from '~/utils'
import { findRecommendedNode } from '~/utils/nodeScoring'

const { t } = useI18n()

useHead({ title: computed(() => t('proxies')) })
const proxiesStore = useProxiesStore()
const configStore = useConfigStore()
const nodeRecommendationStore = useNodeRecommendationStore()
const { hasFeature } = useControlInfo()

// Batch latency test
const {
  isRunning: isBatchTesting,
  testMultipleGroups,
  healthCheckAllProviders,
} = useBatchLatencyTest()

const activeTab = ref<'proxies' | 'proxyProviders'>('proxies')
const settingsModal = ref<{ open: () => void; close: () => void }>()
const connectivityModal = ref<{ open: () => void; close: () => void }>()
const proxyConfigEditor = ref<{ open: () => Promise<void> | void }>()
const proxyGroupsWrapper = ref<{ isTwoColumns: boolean }>()
const providersWrapper = ref<{ isTwoColumns: boolean }>()
const proxyMasterDetail = ref<{
  scrollToTop: (behavior?: ScrollBehavior) => void
}>()

const SCROLL_TO_TOP_THRESHOLD = 300
const proxiesScrollEl = ref<HTMLElement | null>(null)
const providersScrollEl = ref<HTMLElement | null>(null)
const showScrollToTop = ref(false)

const activeScrollEl = computed(() =>
  activeTab.value === 'proxies'
    ? proxiesScrollEl.value
    : providersScrollEl.value,
)

function updateScrollToTopVisibility(event: Event) {
  showScrollToTop.value =
    (event.currentTarget as HTMLElement).scrollTop > SCROLL_TO_TOP_THRESHOLD
}

function preferredScrollBehavior(): ScrollBehavior {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
    ? 'auto'
    : 'smooth'
}

function scrollActiveListToTop() {
  const scrollEl = activeScrollEl.value
  if (!scrollEl) return

  const behavior = preferredScrollBehavior()
  scrollEl.scrollTo({
    top: 0,
    behavior,
  })
  proxyMasterDetail.value?.scrollToTop(behavior)
}

// Live ProxyNodes instances keyed by group name. Jump-to-current uses them to
// grow a group's render window on demand, so the selected node is always
// mounted before we look it up — independent of the progressive window state.
const proxyNodesByGroup = new Map<
  string,
  { revealProxy: (proxyName: string) => void }
>()

function setProxyNodesRef(groupName: string, instance: unknown) {
  const revealProxy = (instance as { revealProxy?: unknown } | null)
    ?.revealProxy
  if (typeof revealProxy === 'function') {
    proxyNodesByGroup.set(groupName, {
      revealProxy: revealProxy as (proxyName: string) => void,
    })
    return
  }
  proxyNodesByGroup.delete(groupName)
}

async function scrollToSelectedProxy(proxyGroup: ProxyType) {
  // ProxyNodes is lazily mounted by Collapse, so reveal the group before
  // looking up its selected node.
  proxiesStore.collapsedMap[proxyGroup.name] = true
  await nextTick()

  // The progressive window may not include the selected node yet (e.g. right
  // after a per-group search restarted it), so grow it before scrolling.
  proxyNodesByGroup.get(proxyGroup.name)?.revealProxy(proxyGroup.now)
  await nextTick()

  const candidates =
    proxiesScrollEl.value?.querySelectorAll<HTMLElement>(
      '[data-proxy-group][data-selected="true"]',
    ) ?? []
  const selectedProxy = [...candidates].find(
    (element) => element.dataset.proxyGroup === proxyGroup.name,
  )

  selectedProxy?.scrollIntoView({
    block: 'center',
    inline: 'nearest',
    behavior: preferredScrollBehavior(),
  })
}

function onMobileNavReselect(event: Event) {
  const detail = (event as CustomEvent<MobileNavReselectDetail>).detail
  if (detail?.path === ROUTES.Proxies) scrollActiveListToTop()
}

async function onProxyConfigSaved() {
  await proxiesStore.fetchProxies()
}

watch([activeTab, () => configStore.proxiesDisplayMode], () => {
  showScrollToTop.value = false
})

// Get recommended node for a proxy group
const getRecommendedNode = (proxyGroup: ProxyType) => {
  const nodeNames = proxyGroup.all ?? []
  return findRecommendedNode(
    nodeNames,
    nodeRecommendationStore.performanceData,
    nodeRecommendationStore.excludedNodes,
    nodeRecommendationStore.scoringWeights,
  )
}

// Test all proxy groups
const testAllGroups = async () => {
  const groupNames = renderProxies.value.map((p) => p.name)
  await testMultipleGroups(groupNames)
  autoSwitchAfterTest(renderProxies.value)
}

// Switch to recommended node in a group. No-op when there is no better node
// than the one already selected — avoids needlessly pinning an automatic
// (url-test/fallback) group to its current node.
const switchToRecommended = (proxyGroup: ProxyType) => {
  const recommended = getRecommendedNode(proxyGroup)
  if (recommended && recommended !== proxyGroup.now) {
    proxiesStore.selectProxyInGroup(proxyGroup, recommended)
  }
}

// Honor the "auto switch to recommended" setting (#1971): once a latency test
// has refreshed the performance data, move the tested group(s) to their
// recommended node. Does nothing unless the user enabled the toggle.
const autoSwitchAfterTest = (proxyGroups: ProxyType[]) => {
  if (!nodeRecommendationStore.autoSwitchEnabled) return
  // A member that is itself a group (selector/url-test/…) must never be
  // auto-selected: picking a nested group by its transitive latency silently
  // overrides the user's manual select-group choice (#2040 — a `select` group
  // jumping to a sub-group on test). Matches clash-verge-rev: a test never
  // reselects. The explicit "Switch to Recommended" button still allows it.
  const groupNames = new Set(proxiesStore.proxies.map((group) => group.name))
  for (const proxyGroup of proxyGroups) {
    const recommended = getRecommendedNode(proxyGroup)
    if (!recommended || recommended === proxyGroup.now) continue
    if (groupNames.has(recommended)) continue
    proxiesStore.selectProxyInGroup(proxyGroup, recommended)
  }
}

const renderProxies = computed(() =>
  proxiesStore.proxies.filter((proxy) => !proxy.hidden),
)

// Whether any rendered proxy group is currently expanded. Drives the
// collapse/expand-all toggle: if any group is open we offer "collapse all",
// otherwise "expand all". (collapsedMap[name] === true means expanded.)
const anyGroupExpanded = computed(() =>
  renderProxies.value.some((proxy) => proxiesStore.collapsedMap[proxy.name]),
)

const toggleAllGroups = () => {
  const expand = !anyGroupExpanded.value
  for (const proxyGroup of renderProxies.value) {
    proxiesStore.collapsedMap[proxyGroup.name] = expand
  }
}

const tabs = computed(() => [
  {
    type: 'proxies' as const,
    name: t('proxies'),
    count: renderProxies.value.length,
  },
  {
    type: 'proxyProviders' as const,
    name: t('proxyProviders'),
    count: proxiesStore.proxyProviders.length,
  },
])

function getSortedProxyNames(proxyGroup: ProxyType) {
  const orderingType = configStore.proxiesOrderingType
  const sorted = sortProxiesByOrderingType({
    proxyNames: proxyGroup.all ?? [],
    orderingType,
    testUrl: proxyGroup.testUrl || null,
    getLatencyByName: proxiesStore.getLatencyByName,
    isProxyGroup: proxiesStore.isProxyGroup,
    latencyQualityMap: configStore.latencyQualityMap,
    urlForLatencyTest: configStore.urlForLatencyTest,
    performanceData: nodeRecommendationStore.performanceData,
    scoringWeights: nodeRecommendationStore.scoringWeights,
  })

  const available = filterProxiesByAvailability({
    proxyNames: sorted,
    enabled: configStore.hideUnAvailableProxies,
    testUrl: proxyGroup.testUrl || null,
    getLatencyByName: proxiesStore.getLatencyByName,
    isProxyGroup: proxiesStore.isProxyGroup,
    latencyQualityMap: configStore.latencyQualityMap,
    urlForLatencyTest: configStore.urlForLatencyTest,
  })

  return filterProxiesByName(available, configStore.proxiesGroupNameFilter)
}

function getProviderProxyNames(
  provider: ProxyProvider & { proxies: ProxyNodeWithProvider[] },
) {
  const sorted = sortProxiesByOrderingType({
    proxyNames: provider.proxies.map((p) => p.name),
    orderingType: configStore.proxiesOrderingType,
    testUrl: provider.testUrl,
    getLatencyByName: proxiesStore.getLatencyByName,
    isProxyGroup: proxiesStore.isProxyGroup,
    latencyQualityMap: configStore.latencyQualityMap,
    urlForLatencyTest: configStore.urlForLatencyTest,
    performanceData: nodeRecommendationStore.performanceData,
    scoringWeights: nodeRecommendationStore.scoringWeights,
  })

  return filterProxiesByName(sorted, configStore.proxiesGroupNameFilter)
}

// Cache sorted/filtered proxy names per group so each render reuses the result
// instead of recomputing the sort + availability filter on every re-render
// (previously called twice per group per frame from the template).
const sortedNamesByGroup = computed(() => {
  const map: Record<string, string[]> = {}
  for (const proxyGroup of renderProxies.value) {
    map[proxyGroup.name] = getSortedProxyNames(proxyGroup)
  }
  return map
})

// Per-group node search. Persisted in the config store and keyed by group
// name, so every group keeps its own independent query. The two searches
// intersect: sortedNamesByGroup is already filtered by the global
// proxiesGroupNameFilter, so applying the group keyword on top narrows further.
// Providers keep the global filter only.
const filteredNamesByGroup = computed(() => {
  const map: Record<string, string[]> = {}
  for (const proxyGroup of renderProxies.value) {
    map[proxyGroup.name] = filterProxiesByName(
      sortedNamesByGroup.value[proxyGroup.name] ?? [],
      configStore.proxyGroupSearchQueries[proxyGroup.name] ?? '',
    )
  }
  return map
})

const sortedNamesByProvider = computed(() => {
  const map: Record<string, string[]> = {}
  for (const provider of proxiesStore.proxyProviders) {
    map[provider.name] = getProviderProxyNames(provider)
  }
  return map
})

// Fetch proxies on mount
onMounted(() => {
  proxiesStore.fetchProxies()
  window.addEventListener(MOBILE_NAV_RESELECT_EVENT, onMobileNavReselect)
})

onUnmounted(() => {
  window.removeEventListener(MOBILE_NAV_RESELECT_EVENT, onMobileNavReselect)
})

// Enable window focus refetch for proxies data
watch(
  useWindowFocus(),
  useThrottleFn(
    (focused) => {
      if (focused) proxiesStore.fetchProxies()
    },
    30000,
    true,
    true,
  ),
)

// Master-detail is a page-level layout (Proxies tab only), not a per-group
// node renderer, so it gets its own branch in the template.
const isMasterMode = computed(
  () => configStore.proxiesDisplayMode === PROXIES_DISPLAY_MODE.MASTER,
)
</script>

<template>
  <div class="relative flex h-full min-h-0 min-w-0 flex-col gap-3">
    <!-- First-run nudge: shown only when the agent is present and no base
         profile exists yet (self-gating; nothing in web mode). -->
    <OnboardingEmptyState context="proxies" />

    <!-- Header with Tabs and Actions -->
    <div
      class="animate-fade-slide-in flex shrink-0 flex-wrap items-center gap-3"
    >
      <!-- Tabs -->
      <div
        class="flex gap-1 rounded-xl border border-base-content/8 bg-base-200/60 p-1 backdrop-blur-sm"
      >
        <button
          v-for="tab in tabs"
          :key="tab.type"
          class="flex items-center gap-2 rounded-lg px-3 py-1.5 text-sm text-base-content/70 transition-all duration-200 hover:bg-base-content/5"
          :class="{
            'bg-primary text-primary-content shadow-md shadow-primary/30 hover:bg-primary':
              activeTab === tab.type,
          }"
          @click="activeTab = tab.type"
        >
          <span class="font-medium">{{ tab.name }}</span>
          <span
            class="rounded-md bg-base-content/10 px-1.5 py-0.5 text-xs font-semibold"
            :class="{
              'bg-primary-content/20': activeTab === tab.type,
            }"
          >
            {{ tab.count }}
          </span>
        </button>
      </div>

      <!-- Action Buttons -->
      <div class="flex items-center gap-2">
        <ProxiesDisplayModeSwitcher />
        <ProxiesSortSelect />
        <ProxiesCardSizeSelect
          v-if="configStore.proxiesDisplayMode === PROXIES_DISPLAY_MODE.CARD"
        />

        <!-- Collapse / Expand All Groups Button — master-detail has no
             collapsible group panels, so the toggle is meaningless there. -->
        <Button
          v-if="activeTab === 'proxies' && !isMasterMode"
          class="flex h-9 w-9 items-center justify-center rounded-[0.625rem] border border-base-content/10 bg-base-200/80 transition-all duration-200 hover:border-primary/30 hover:bg-primary/15 hover:text-primary"
          :title="
            anyGroupExpanded
              ? t('collapseAll', 'Collapse All')
              : t('expandAll', 'Expand All')
          "
          @click="toggleAllGroups"
        >
          <IconChevronsUp v-if="anyGroupExpanded" :size="18" />
          <IconChevronsDown v-else :size="18" />
        </Button>

        <!-- Edit managed proxy definitions -->
        <Button
          v-if="activeTab === 'proxies' && hasFeature('visual-config-editor')"
          class="flex h-9 w-9 items-center justify-center rounded-[0.625rem] border border-primary/20 bg-primary/10 text-primary transition-all duration-200 hover:bg-primary/20"
          :title="t('editProxies')"
          @click="proxyConfigEditor?.open()"
        >
          <IconEdit :size="16" />
        </Button>

        <!-- Test All Groups Button -->
        <Button
          v-if="activeTab === 'proxies'"
          class="flex h-9 w-9 items-center justify-center rounded-[0.625rem] border border-base-content/10 bg-base-200/80 transition-all duration-200 hover:border-primary/30 hover:bg-primary/15 hover:text-primary"
          :disabled="isBatchTesting"
          :title="t('recommendation.testAllGroups', 'Test All Groups')"
          @click="testAllGroups"
        >
          <IconBrandSpeedtest
            :size="18"
            :class="{ 'animate-pulse text-success': isBatchTesting }"
          />
        </Button>

        <!-- Batch Test Progress Indicator -->
        <div
          v-if="isBatchTesting"
          class="flex items-center gap-2 rounded-lg bg-success/10 px-3 py-1.5 text-sm text-success"
        >
          <span class="loading loading-xs loading-spinner" />
          <span>
            {{ nodeRecommendationStore.batchTestProgress.completed }}/{{
              nodeRecommendationStore.batchTestProgress.total
            }}
          </span>
          <span
            v-if="nodeRecommendationStore.batchTestProgress.current"
            class="max-w-24 truncate text-xs opacity-70"
          >
            {{ nodeRecommendationStore.batchTestProgress.current }}
          </span>
        </div>

        <!-- Health-check All Providers Button -->
        <Button
          v-if="activeTab === 'proxyProviders'"
          class="flex h-9 w-9 items-center justify-center rounded-[0.625rem] border border-base-content/10 bg-base-200/80 transition-all duration-200 hover:border-primary/30 hover:bg-primary/15 hover:text-primary"
          :disabled="isBatchTesting"
          :title="t('healthCheckAllProviders')"
          @click="healthCheckAllProviders"
        >
          <IconBrandSpeedtest
            :size="18"
            :class="{ 'animate-pulse text-success': isBatchTesting }"
          />
        </Button>

        <Button
          v-if="activeTab === 'proxyProviders'"
          class="flex h-9 w-9 items-center justify-center rounded-[0.625rem] border border-base-content/10 bg-base-200/80 transition-all duration-200 hover:border-primary/30 hover:bg-primary/15 hover:text-primary"
          :disabled="proxiesStore.isAllProviderUpdating"
          @click="proxiesStore.updateAllProvider"
        >
          <IconReload
            :size="18"
            :class="{
              'animate-spin text-success': proxiesStore.isAllProviderUpdating,
            }"
          />
        </Button>
      </div>

      <!-- Node Name Filter -->
      <div
        class="ml-auto flex h-9 min-w-40 flex-1 items-center gap-2 rounded-[0.625rem] border border-base-content/10 bg-base-200/80 px-3 transition-all duration-200 focus-within:border-primary/40 focus-within:shadow-[0_0_0_3px] focus-within:shadow-primary/10 sm:max-w-64"
      >
        <IconSearch :size="16" class="shrink-0 opacity-50" />
        <input
          v-model="configStore.proxiesGroupNameFilter"
          class="w-full bg-transparent text-sm outline-none placeholder:opacity-50"
          type="text"
          inputmode="search"
          role="searchbox"
          :placeholder="t('filterNodesByName')"
        />
        <Button
          v-if="configStore.proxiesGroupNameFilter"
          class="flex h-5 w-5 shrink-0 items-center justify-center rounded-md text-base-content/45 transition-colors duration-200 hover:bg-base-content/10 hover:text-base-content"
          :title="t('clear')"
          @click="configStore.proxiesGroupNameFilter = ''"
        >
          <IconX :size="14" />
        </Button>
      </div>

      <!-- Connectivity Board Button -->
      <div>
        <Button
          class="flex h-9 w-9 items-center justify-center rounded-[0.625rem] border border-base-content/10 bg-base-200/80 text-base-content/70 transition-all duration-200 hover:border-primary/30 hover:bg-primary/15 hover:text-primary"
          :title="t('connectivityBoard')"
          @click="connectivityModal?.open()"
        >
          <IconActivity :size="18" />
        </Button>
      </div>

      <!-- Settings Button -->
      <div>
        <Button
          class="flex h-9 w-9 items-center justify-center rounded-[0.625rem] border border-base-content/10 bg-primary/10 text-primary transition-all duration-200 hover:border-primary/30 hover:bg-primary/15"
          @click="settingsModal?.open()"
        >
          <IconSettings :size="18" />
        </Button>
      </div>
    </div>

    <!-- Proxy Groups Content -->
    <div
      v-if="activeTab === 'proxies'"
      ref="proxiesScrollEl"
      data-testid="proxies-scroll-container"
      class="min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto"
      @scroll.passive="updateScrollToTopVisibility"
    >
      <!-- Loading skeleton: first load / refetch before anything resolves -->
      <div
        v-if="!proxiesStore.proxiesLoaded && renderProxies.length === 0"
        class="flex flex-col gap-3 p-1"
      >
        <div
          v-for="i in 4"
          :key="i"
          class="h-20 animate-pulse rounded-xl bg-base-content/5"
        />
      </div>
      <!-- Empty state: loaded but no proxy groups to show -->
      <div
        v-else-if="renderProxies.length === 0"
        class="flex h-full flex-col items-center justify-center gap-2 py-12 text-center text-base-content/40"
      >
        <span class="text-sm">{{ t('noData') }}</span>
      </div>
      <template v-else>
        <ProxyMasterDetail
          v-if="isMasterMode"
          ref="proxyMasterDetail"
          :groups="renderProxies"
          :sorted-names-by-group="filteredNamesByGroup"
          @scroll="updateScrollToTopVisibility"
        >
          <template #actions="{ group }">
            <ProxyGroupSearch
              :proxy-group="group"
              :filtered-count="(filteredNamesByGroup[group.name] || []).length"
            />
            <ProxyGroupActions
              :proxy-group="group"
              :recommended-node="getRecommendedNode(group)"
              @switch-to-recommended="switchToRecommended"
              @tested="(g) => autoSwitchAfterTest([g])"
            />
          </template>
        </ProxyMasterDetail>
        <ProxiesRenderWrapper v-else ref="proxyGroupsWrapper">
          <template v-if="proxyGroupsWrapper?.isTwoColumns" #even>
            <Collapse
              v-for="(proxyGroup, index) in renderProxies.filter(
                (_, i) => i % 2 === 0,
              )"
              :key="proxyGroup.name"
              class="animate-fade-slide-in"
              :style="{ animationDelay: `${index * 50}ms` }"
              :is-open="proxiesStore.collapsedMap[proxyGroup.name] || false"
              @collapse="
                (val) => (proxiesStore.collapsedMap[proxyGroup.name] = val)
              "
            >
              <template #title>
                <ProxyGroupTitle
                  :proxy-group="proxyGroup"
                  :sorted-proxy-names="
                    filteredNamesByGroup[proxyGroup.name] || []
                  "
                  :recommended-node="getRecommendedNode(proxyGroup)"
                  @jump-to-current="scrollToSelectedProxy"
                  @switch-to-recommended="switchToRecommended"
                  @tested="(g) => autoSwitchAfterTest([g])"
                />
              </template>
              <ProxyNodes
                :ref="(el) => setProxyNodesRef(proxyGroup.name, el)"
                :proxy-group="proxyGroup"
                :sorted-proxy-names="
                  filteredNamesByGroup[proxyGroup.name] || []
                "
                :search-query="
                  configStore.proxyGroupSearchQueries[proxyGroup.name] || ''
                "
                :recommended-node="getRecommendedNode(proxyGroup)"
                :scroll-root="proxiesScrollEl"
              />
            </Collapse>
          </template>

          <template v-if="proxyGroupsWrapper?.isTwoColumns" #odd>
            <Collapse
              v-for="(proxyGroup, index) in renderProxies.filter(
                (_, i) => i % 2 === 1,
              )"
              :key="proxyGroup.name"
              class="animate-fade-slide-in"
              :style="{ animationDelay: `${index * 50 + 25}ms` }"
              :is-open="proxiesStore.collapsedMap[proxyGroup.name] || false"
              @collapse="
                (val) => (proxiesStore.collapsedMap[proxyGroup.name] = val)
              "
            >
              <template #title>
                <ProxyGroupTitle
                  :proxy-group="proxyGroup"
                  :sorted-proxy-names="
                    filteredNamesByGroup[proxyGroup.name] || []
                  "
                  :recommended-node="getRecommendedNode(proxyGroup)"
                  @jump-to-current="scrollToSelectedProxy"
                  @switch-to-recommended="switchToRecommended"
                  @tested="(g) => autoSwitchAfterTest([g])"
                />
              </template>
              <ProxyNodes
                :ref="(el) => setProxyNodesRef(proxyGroup.name, el)"
                :proxy-group="proxyGroup"
                :sorted-proxy-names="
                  filteredNamesByGroup[proxyGroup.name] || []
                "
                :search-query="
                  configStore.proxyGroupSearchQueries[proxyGroup.name] || ''
                "
                :recommended-node="getRecommendedNode(proxyGroup)"
                :scroll-root="proxiesScrollEl"
              />
            </Collapse>
          </template>

          <template v-if="!proxyGroupsWrapper?.isTwoColumns" #default>
            <Collapse
              v-for="(proxyGroup, index) in renderProxies"
              :key="proxyGroup.name"
              class="animate-fade-slide-in"
              :style="{ animationDelay: `${index * 40}ms` }"
              :is-open="proxiesStore.collapsedMap[proxyGroup.name] || false"
              @collapse="
                (val) => (proxiesStore.collapsedMap[proxyGroup.name] = val)
              "
            >
              <template #title>
                <ProxyGroupTitle
                  :proxy-group="proxyGroup"
                  :sorted-proxy-names="
                    filteredNamesByGroup[proxyGroup.name] || []
                  "
                  :recommended-node="getRecommendedNode(proxyGroup)"
                  @jump-to-current="scrollToSelectedProxy"
                  @switch-to-recommended="switchToRecommended"
                  @tested="(g) => autoSwitchAfterTest([g])"
                />
              </template>
              <ProxyNodes
                :ref="(el) => setProxyNodesRef(proxyGroup.name, el)"
                :proxy-group="proxyGroup"
                :sorted-proxy-names="
                  filteredNamesByGroup[proxyGroup.name] || []
                "
                :search-query="
                  configStore.proxyGroupSearchQueries[proxyGroup.name] || ''
                "
                :recommended-node="getRecommendedNode(proxyGroup)"
                :scroll-root="proxiesScrollEl"
              />
            </Collapse>
          </template>
        </ProxiesRenderWrapper>
      </template>
    </div>

    <!-- Proxy Providers Content -->
    <div
      v-else
      ref="providersScrollEl"
      data-testid="providers-scroll-container"
      class="min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto"
      @scroll.passive="updateScrollToTopVisibility"
    >
      <!-- Loading skeleton: first load before providers resolve -->
      <div
        v-if="
          !proxiesStore.proxiesLoaded &&
          proxiesStore.proxyProviders.length === 0
        "
        class="flex flex-col gap-3 p-1"
      >
        <div
          v-for="i in 3"
          :key="i"
          class="h-20 animate-pulse rounded-xl bg-base-content/5"
        />
      </div>
      <!-- Empty state: loaded but no providers -->
      <div
        v-else-if="proxiesStore.proxyProviders.length === 0"
        class="flex h-full flex-col items-center justify-center gap-2 py-12 text-center text-base-content/40"
      >
        <span class="text-sm">{{ t('noData') }}</span>
      </div>
      <ProxiesRenderWrapper v-else ref="providersWrapper">
        <template v-if="providersWrapper?.isTwoColumns" #even>
          <Collapse
            v-for="(provider, index) in proxiesStore.proxyProviders.filter(
              (_, i) => i % 2 === 0,
            )"
            :key="provider.name"
            class="animate-fade-slide-in"
            :style="{ animationDelay: `${index * 50}ms` }"
            :is-open="proxiesStore.collapsedMap[provider.name] || false"
            @collapse="
              (val) => (proxiesStore.collapsedMap[provider.name] = val)
            "
          >
            <template #title>
              <ProxyProviderTitle
                :provider="provider"
                :sorted-proxy-names="sortedNamesByProvider[provider.name] || []"
              />
            </template>
            <ProviderProxyNodes
              :provider="provider"
              :sorted-proxy-names="sortedNamesByProvider[provider.name] || []"
              :scroll-root="providersScrollEl"
            />
          </Collapse>
        </template>

        <template v-if="providersWrapper?.isTwoColumns" #odd>
          <Collapse
            v-for="(provider, index) in proxiesStore.proxyProviders.filter(
              (_, i) => i % 2 === 1,
            )"
            :key="provider.name"
            class="animate-fade-slide-in"
            :style="{ animationDelay: `${index * 50 + 25}ms` }"
            :is-open="proxiesStore.collapsedMap[provider.name] || false"
            @collapse="
              (val) => (proxiesStore.collapsedMap[provider.name] = val)
            "
          >
            <template #title>
              <ProxyProviderTitle
                :provider="provider"
                :sorted-proxy-names="sortedNamesByProvider[provider.name] || []"
              />
            </template>
            <ProviderProxyNodes
              :provider="provider"
              :sorted-proxy-names="sortedNamesByProvider[provider.name] || []"
              :scroll-root="providersScrollEl"
            />
          </Collapse>
        </template>

        <template v-if="!providersWrapper?.isTwoColumns" #default>
          <Collapse
            v-for="(provider, index) in proxiesStore.proxyProviders"
            :key="provider.name"
            class="animate-fade-slide-in"
            :style="{ animationDelay: `${index * 40}ms` }"
            :is-open="proxiesStore.collapsedMap[provider.name] || false"
            @collapse="
              (val) => (proxiesStore.collapsedMap[provider.name] = val)
            "
          >
            <template #title>
              <ProxyProviderTitle
                :provider="provider"
                :sorted-proxy-names="sortedNamesByProvider[provider.name] || []"
              />
            </template>
            <ProviderProxyNodes
              :provider="provider"
              :sorted-proxy-names="sortedNamesByProvider[provider.name] || []"
              :scroll-root="providersScrollEl"
            />
          </Collapse>
        </template>
      </ProxiesRenderWrapper>
    </div>

    <Transition
      enter-active-class="transition duration-200 ease-out"
      enter-from-class="translate-y-2 scale-90 opacity-0"
      leave-active-class="transition duration-150 ease-in"
      leave-to-class="translate-y-2 scale-90 opacity-0"
    >
      <Button
        v-if="showScrollToTop"
        data-testid="scroll-to-top"
        class="absolute right-[max(0.75rem,env(safe-area-inset-right))] bottom-[max(0.75rem,env(safe-area-inset-bottom))] z-30 flex size-11 items-center justify-center rounded-full border border-primary/30 bg-primary text-primary-content shadow-lg shadow-primary/25 hover:-translate-y-0.5 hover:bg-primary/90"
        :aria-label="t('backToTop')"
        :title="t('backToTop')"
        @click="scrollActiveListToTop"
      >
        <IconArrowUp :size="20" />
      </Button>
    </Transition>

    <!-- Settings Modal -->
    <Modal ref="settingsModal" :title="t('proxiesSettings')">
      <template #icon>
        <IconGlobe :size="24" />
      </template>

      <div class="flex flex-col gap-4">
        <div>
          <ConfigTitle with-divider>
            {{ t('autoCloseConns') }}
          </ConfigTitle>
          <div class="flex w-full justify-center">
            <input
              v-model="configStore.autoCloseConns"
              class="toggle toggle-primary"
              type="checkbox"
            />
          </div>
        </div>

        <div class="flex flex-col">
          <ConfigTitle with-divider>
            {{ t('urlForLatencyTest') }}
          </ConfigTitle>
          <input
            v-model="configStore.urlForLatencyTest"
            class="input-bordered input w-full"
            type="text"
          />
        </div>

        <div class="flex flex-col">
          <ConfigTitle with-divider>
            {{ t('latencyTestUrlSource') }}
          </ConfigTitle>
          <select
            v-model="configStore.latencyTestUrlSource"
            class="select-bordered select w-full"
          >
            <option value="core">
              {{ t('latencyTestUrlSourceCore') }}
            </option>
            <option value="dashboard">
              {{ t('latencyTestUrlSourceDashboard') }}
            </option>
          </select>
        </div>

        <div>
          <ConfigTitle with-divider>
            {{ t('latencyTestTimeoutDuration') }} ({{ t('ms') }})
          </ConfigTitle>
          <input
            v-model.number="configStore.latencyTestTimeoutDuration"
            class="input-bordered input w-full"
            type="number"
          />
        </div>

        <div>
          <ConfigTitle with-divider>
            {{ t('latencyMediumThreshold') }} ({{ t('ms') }})
          </ConfigTitle>
          <input
            v-model.number="configStore.latencyMediumThreshold"
            :placeholder="t('thresholdAutoPlaceholder')"
            class="input-bordered input w-full"
            type="number"
            min="0"
          />
        </div>

        <div>
          <ConfigTitle with-divider>
            {{ t('latencyHighThreshold') }} ({{ t('ms') }})
          </ConfigTitle>
          <input
            v-model.number="configStore.latencyHighThreshold"
            :placeholder="t('thresholdAutoPlaceholder')"
            class="input-bordered input w-full"
            type="number"
            min="0"
          />
        </div>

        <div>
          <ConfigTitle with-divider>
            {{ t('hideUnavailableProxies') }}
          </ConfigTitle>
          <div class="flex w-full justify-center">
            <input
              v-model="configStore.hideUnAvailableProxies"
              class="toggle toggle-primary"
              type="checkbox"
            />
          </div>
        </div>

        <div>
          <ConfigTitle with-divider>
            {{ t('renderInTwoColumns') }}
          </ConfigTitle>
          <div class="flex w-full justify-center">
            <input
              v-model="configStore.renderProxiesInTwoColumns"
              class="toggle toggle-primary"
              type="checkbox"
            />
          </div>
        </div>

        <div>
          <ConfigTitle with-divider>
            {{ t('proxiesPreviewType') }}
          </ConfigTitle>
          <select
            v-model="configStore.proxiesPreviewType"
            class="select-bordered select w-full"
          >
            <option value="auto">
              {{ t('auto') }}
            </option>
            <option value="dots">
              {{ t('dots') }}
            </option>
            <option value="bar">
              {{ t('bar') }}
            </option>
            <option value="off">
              {{ t('off') }}
            </option>
          </select>

          <template
            v-if="configStore.proxiesPreviewType === PROXIES_PREVIEW_TYPE.Auto"
          >
            <ConfigTitle with-divider>
              {{ t('proxiesPreviewAutoThreshold') }}
            </ConfigTitle>
            <input
              v-model.number="configStore.proxiesPreviewAutoThreshold"
              class="input-bordered input w-full"
              type="number"
              min="1"
            />
          </template>
        </div>

        <div>
          <ConfigTitle with-divider>
            {{ t('iconHeight') }}
          </ConfigTitle>
          <input
            v-model.number="configStore.iconHeight"
            class="input-bordered input w-full"
            type="number"
          />

          <ConfigTitle with-divider>
            {{ t('iconMarginRight') }}
          </ConfigTitle>
          <input
            v-model.number="configStore.iconMarginRight"
            class="input-bordered input w-full"
            type="number"
          />
        </div>

        <div>
          <button
            class="btn w-full btn-error"
            @click="configStore.resetProxiesSettings()"
          >
            {{ t('resetSettings') }}
          </button>
        </div>
      </div>
    </Modal>

    <!-- Connectivity Board Modal -->
    <Modal ref="connectivityModal" :title="t('connectivityBoard')">
      <template #icon>
        <IconActivity :size="24" />
      </template>

      <ConnectivityBoard />
    </Modal>

    <ProxyConfigEditor ref="proxyConfigEditor" @saved="onProxyConfigSaved" />
  </div>
</template>

<style scoped>
/* Custom animation keyframe - cannot be done with Tailwind */
@keyframes fade-slide-in {
  from {
    opacity: 0;
    transform: translateY(8px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}

.animate-fade-slide-in {
  animation: fade-slide-in 0.4s ease-out backwards;
}
</style>
