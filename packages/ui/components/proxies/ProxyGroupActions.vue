<script setup lang="ts">
import type { Proxy as ProxyType } from '~/types'
import { IconBrandSpeedtest, IconPinnedOff, IconWand } from '@tabler/icons-vue'
import Button from '~/components/Button.vue'

const props = defineProps<{
  proxyGroup: ProxyType
  recommendedNode: string | null
}>()

const emit = defineEmits<{
  switchToRecommended: [group: ProxyType]
  tested: [group: ProxyType]
}>()

const { t } = useI18n()
const proxiesStore = useProxiesStore()

const hasRecommendation = computed(
  () =>
    props.recommendedNode !== null &&
    props.recommendedNode !== props.proxyGroup.now,
)

const isTesting = computed(
  () => !!proxiesStore.proxyGroupLatencyTestingMap[props.proxyGroup.name],
)

async function onLatencyTest(e: MouseEvent) {
  e.stopPropagation()
  await proxiesStore.proxyGroupLatencyTest(props.proxyGroup.name)
  emit('tested', props.proxyGroup)
}
</script>

<template>
  <Button
    v-if="hasRecommendation"
    class="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-warning/20 bg-warning/10 text-warning transition-all duration-200 hover:-translate-y-px hover:border-warning/40 hover:bg-warning/20 hover:shadow-lg hover:shadow-warning/15 active:translate-y-0"
    :title="
      t('recommendation.switchToRecommended', 'Switch to Recommended: ') +
      recommendedNode
    "
    @click.stop="emit('switchToRecommended', proxyGroup)"
  >
    <IconWand :size="18" />
  </Button>

  <Button
    v-if="proxyGroup.fixed"
    class="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-warning/20 bg-warning/10 text-warning transition-all duration-200 hover:-translate-y-px hover:border-warning/40 hover:bg-warning/20 hover:shadow-lg hover:shadow-warning/15 active:translate-y-0"
    :title="t('unfixProxy')"
    @click.stop="proxiesStore.unfixProxyInGroup(proxyGroup.name)"
  >
    <IconPinnedOff :size="18" />
  </Button>

  <Button
    class="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-base-content/8 bg-base-content/6 text-base-content/60 transition-all duration-200 hover:-translate-y-px hover:border-primary/30 hover:bg-primary/15 hover:text-primary hover:shadow-lg hover:shadow-primary/15 active:translate-y-0 disabled:cursor-not-allowed disabled:border-success/30 disabled:bg-success/15 disabled:opacity-100"
    data-testid="proxy-group-latency-test"
    :data-proxy-group="proxyGroup.name"
    :disabled="isTesting"
    @click="onLatencyTest"
  >
    <IconBrandSpeedtest
      :size="18"
      :class="{ 'animate-pulse text-success': isTesting }"
    />
  </Button>
</template>
