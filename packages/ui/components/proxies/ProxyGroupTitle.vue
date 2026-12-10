<script setup lang="ts">
import type { Proxy as ProxyType } from '~/types'
import { IconChevronRight, IconTarget } from '@tabler/icons-vue'
import byteSize from 'byte-size'
import Button from '~/components/Button.vue'
import ProxyGroupActions from '~/components/proxies/ProxyGroupActions.vue'
import ProxyGroupSearch from '~/components/proxies/ProxyGroupSearch.vue'
import ProxyGroupIcon from '~/components/ProxyGroupIcon.vue'
import ProxyNodePreview from '~/components/ProxyNodePreview.vue'
import { formatProxyType } from '~/utils'

const props = defineProps<{
  proxyGroup: ProxyType
  sortedProxyNames: string[]
  recommendedNode: string | null
}>()

const emit = defineEmits<{
  jumpToCurrent: [group: ProxyType]
  switchToRecommended: [group: ProxyType]
  tested: [group: ProxyType]
}>()

const { t } = useI18n()
const proxiesStore = useProxiesStore()
const connectionsStore = useConnectionsStore()

const totalProxyCount = computed(() => props.proxyGroup.all?.length ?? 0)
const aliveProxyCount = computed(
  () => proxiesStore.aliveNodeNames(props.proxyGroup.all ?? []).length,
)
const hasVisibleCurrentProxy = computed(
  () =>
    !!props.proxyGroup.now &&
    props.sortedProxyNames.includes(props.proxyGroup.now),
)

const speedLabel = computed(
  () =>
    `${byteSize(connectionsStore.speedGroupByName[props.proxyGroup.name] || 0).toString()}/s`,
)
</script>

<template>
  <div class="flex min-w-0 flex-1 flex-col gap-3">
    <div class="flex w-full min-w-0 items-center justify-between gap-2">
      <div class="flex min-w-0 flex-1 basis-0 flex-wrap items-center gap-2">
        <ProxyGroupIcon :icon="proxyGroup.icon" />
        <span
          class="line-clamp-1 text-lg font-semibold tracking-tight break-all text-base-content"
        >
          {{ proxyGroup.name }}
        </span>
        <div
          class="badge rounded-md border border-primary/20 bg-primary/12 px-2 py-1 badge-sm text-[0.7rem] font-semibold text-primary"
        >
          {{ aliveProxyCount }} / {{ totalProxyCount }}
        </div>
      </div>

      <div
        class="flex min-w-0 flex-[2] basis-0 flex-wrap items-start justify-end gap-1.5"
      >
        <ProxyGroupSearch
          :proxy-group="proxyGroup"
          :filtered-count="sortedProxyNames.length"
        />
        <Button
          class="hidden h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-base-content/8 bg-base-content/6 text-base-content/60 transition-all duration-200 hover:-translate-y-px hover:border-primary/30 hover:bg-primary/15 hover:text-primary hover:shadow-lg hover:shadow-primary/15 active:translate-y-0 disabled:cursor-not-allowed disabled:opacity-40 sm:flex"
          :disabled="!hasVisibleCurrentProxy"
          :title="t('jumpToCurrent')"
          :aria-label="`${t('jumpToCurrent')}: ${proxyGroup.name}`"
          data-testid="jump-to-current"
          :data-proxy-group="proxyGroup.name"
          @click.stop="emit('jumpToCurrent', proxyGroup)"
        >
          <IconTarget :size="18" />
        </Button>
        <ProxyGroupActions
          :proxy-group="proxyGroup"
          :recommended-node="recommendedNode"
          @switch-to-recommended="emit('switchToRecommended', $event)"
          @tested="emit('tested', $event)"
        />
      </div>
    </div>

    <div class="flex flex-col gap-2.5 pt-1">
      <div
        class="badge inline-flex max-w-full items-center gap-1 badge-sm badge-primary"
      >
        <span class="shrink-0 font-bold">
          {{ formatProxyType(proxyGroup.type, t) }}
        </span>
        <template v-if="proxyGroup.now?.length > 0">
          <IconChevronRight :size="18" class="shrink-0" />
          <span class="min-w-0 truncate">{{ proxyGroup.now }}</span>
        </template>
      </div>
      <div class="badge badge-sm badge-secondary">{{ speedLabel }}</div>
    </div>

    <ProxyNodePreview
      v-if="!proxiesStore.collapsedMap[proxyGroup.name]"
      :proxy-name-list="sortedProxyNames"
      :now="proxyGroup.now"
      :test-url="proxyGroup.testUrl || null"
      @select="(name) => proxiesStore.selectProxyInGroup(proxyGroup, name)"
    />
  </div>
</template>
