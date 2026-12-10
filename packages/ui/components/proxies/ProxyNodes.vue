<script setup lang="ts">
import type { Proxy as ProxyType } from '~/types'
import ProxyNodeCard from '~/components/ProxyNodeCard.vue'
import ProxyNodeListItem from '~/components/ProxyNodeListItem.vue'
import ProxyNodeTableRow from '~/components/ProxyNodeTableRow.vue'
import { useProgressiveList } from '~/composables/useProgressiveList'
import { PROXIES_DISPLAY_MODE } from '~/constants'

const props = defineProps<{
  proxyGroup: ProxyType
  sortedProxyNames: string[]
  searchQuery?: string
  recommendedNode: string | null
  scrollRoot?: HTMLElement | null
}>()

const proxiesStore = useProxiesStore()
const configStore = useConfigStore()

const { renderCount, loadMoreSentinel, revealIndex, reset } =
  useProgressiveList({
    totalCount: () => props.sortedProxyNames.length,
    scrollRoot: () => props.scrollRoot,
  })

function revealProxy(proxyName: string) {
  revealIndex(props.sortedProxyNames.indexOf(proxyName))
}

defineExpose({ revealProxy })

watch(
  () =>
    [
      props.sortedProxyNames,
      props.proxyGroup.now,
      props.searchQuery ?? '',
    ] as const,
  ([names, now, query], previous) => {
    if (previous && previous[2] !== query) {
      reset()
      return
    }
    revealIndex(names.indexOf(now))
  },
  { immediate: true },
)

const visibleNames = computed(() =>
  props.sortedProxyNames.slice(0, renderCount.value),
)
const hasMore = computed(
  () => renderCount.value < props.sortedProxyNames.length,
)

const nodeComponent = computed(() => {
  if (configStore.proxiesDisplayMode === PROXIES_DISPLAY_MODE.LIST)
    return ProxyNodeListItem
  if (configStore.proxiesDisplayMode === PROXIES_DISPLAY_MODE.TABLE)
    return ProxyNodeTableRow
  return ProxyNodeCard
})

const isCardMode = computed(() => nodeComponent.value === ProxyNodeCard)
</script>

<template>
  <component
    :is="nodeComponent"
    v-for="proxyName in visibleNames"
    :key="proxyName"
    :proxy-name="proxyName"
    :test-url="proxyGroup.testUrl || null"
    :timeout="proxyGroup.timeout ?? null"
    :is-selected="proxyGroup.now === proxyName"
    :data-proxy-group="proxyGroup.name"
    :data-selected="proxyGroup.now === proxyName"
    v-bind="
      isCardMode
        ? {
            isRecommended: recommendedNode === proxyName,
            groupName: proxyGroup.name,
          }
        : {}
    "
    @click="proxiesStore.selectProxyInGroup(proxyGroup, proxyName)"
  />
  <div
    v-if="hasMore"
    ref="loadMoreSentinel"
    aria-hidden="true"
    class="h-px w-full"
    style="grid-column: 1 / -1"
  />
</template>
