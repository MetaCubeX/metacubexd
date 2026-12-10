<script setup lang="ts">
import type { ProxyNodeWithProvider, ProxyProvider } from '~/types'
import ProxyNodeCard from '~/components/ProxyNodeCard.vue'
import ProxyNodeListItem from '~/components/ProxyNodeListItem.vue'
import ProxyNodeTableRow from '~/components/ProxyNodeTableRow.vue'
import { useProgressiveList } from '~/composables/useProgressiveList'
import { PROXIES_DISPLAY_MODE } from '~/constants'

const props = defineProps<{
  provider: ProxyProvider & { proxies: ProxyNodeWithProvider[] }
  sortedProxyNames: string[]
  scrollRoot?: HTMLElement | null
}>()

const configStore = useConfigStore()

const { renderCount, loadMoreSentinel } = useProgressiveList({
  totalCount: () => props.sortedProxyNames.length,
  scrollRoot: () => props.scrollRoot,
})

const visibleNames = computed(() =>
  props.sortedProxyNames.slice(0, renderCount.value),
)
const hasMore = computed(
  () => renderCount.value < props.sortedProxyNames.length,
)

const nodeComponent = computed(() => {
  const mode =
    configStore.proxiesDisplayMode === PROXIES_DISPLAY_MODE.MASTER
      ? PROXIES_DISPLAY_MODE.LIST
      : configStore.proxiesDisplayMode
  if (mode === PROXIES_DISPLAY_MODE.LIST) return ProxyNodeListItem
  if (mode === PROXIES_DISPLAY_MODE.TABLE) return ProxyNodeTableRow
  return ProxyNodeCard
})
</script>

<template>
  <component
    :is="nodeComponent"
    v-for="proxyName in visibleNames"
    :key="proxyName"
    :proxy-name="proxyName"
    :test-url="provider.testUrl"
    :timeout="provider.timeout ?? null"
    :provider-name="provider.name"
  />
  <div
    v-if="hasMore"
    ref="loadMoreSentinel"
    aria-hidden="true"
    class="h-px w-full"
    style="grid-column: 1 / -1"
  />
</template>
