<script setup lang="ts">
import type { ProxyNodeWithProvider, ProxyProvider } from '~/types'
import { IconBrandSpeedtest, IconReload } from '@tabler/icons-vue'
import Button from '~/components/Button.vue'
import ProxyNodePreview from '~/components/ProxyNodePreview.vue'
import SubscriptionInfo from '~/components/SubscriptionInfo.vue'
import { formatTimeFromNow } from '~/utils'

defineProps<{
  provider: ProxyProvider & { proxies: ProxyNodeWithProvider[] }
  sortedProxyNames: string[]
}>()

const { t, locale } = useI18n()
const proxiesStore = useProxiesStore()
</script>

<template>
  <div class="flex min-w-0 flex-1 flex-col gap-3">
    <div class="flex w-full flex-nowrap items-center justify-between gap-2">
      <div class="flex min-w-0 flex-1 flex-wrap items-center gap-2">
        <span
          class="line-clamp-1 text-lg font-semibold tracking-tight break-all text-base-content"
        >
          {{ provider.name }}
        </span>
        <div
          class="badge rounded-md border border-primary/20 bg-primary/12 px-2 py-1 badge-sm text-[0.7rem] font-semibold text-primary"
        >
          {{ provider.proxies.length }}
        </div>
        <div
          class="badge rounded-md border border-primary/20 bg-primary/12 px-2 py-1 badge-sm text-[0.7rem] font-semibold text-primary"
        >
          {{ provider.vehicleType }}
        </div>
      </div>

      <div class="flex shrink-0 items-center gap-1.5">
        <Button
          class="flex h-9 w-9 items-center justify-center rounded-lg border border-base-content/8 bg-base-content/6 text-base-content/60 transition-all duration-200 hover:-translate-y-px hover:border-primary/30 hover:bg-primary/15 hover:text-primary hover:shadow-lg hover:shadow-primary/15 active:translate-y-0 disabled:cursor-not-allowed disabled:border-success/30 disabled:bg-success/15 disabled:opacity-100"
          :disabled="proxiesStore.updatingMap[provider.name]"
          @click.stop="proxiesStore.updateProviderByProviderName(provider.name)"
        >
          <IconReload
            :size="18"
            :class="{
              'animate-spin text-success':
                proxiesStore.updatingMap[provider.name],
            }"
          />
        </Button>
        <Button
          class="flex h-9 w-9 items-center justify-center rounded-lg border border-base-content/8 bg-base-content/6 text-base-content/60 transition-all duration-200 hover:-translate-y-px hover:border-primary/30 hover:bg-primary/15 hover:text-primary hover:shadow-lg hover:shadow-primary/15 active:translate-y-0 disabled:cursor-not-allowed disabled:border-success/30 disabled:bg-success/15 disabled:opacity-100"
          :disabled="proxiesStore.proxyProviderLatencyTestingMap[provider.name]"
          @click.stop="proxiesStore.proxyProviderLatencyTest(provider.name)"
        >
          <IconBrandSpeedtest
            :size="18"
            :class="{
              'animate-pulse text-success':
                proxiesStore.proxyProviderLatencyTestingMap[provider.name],
            }"
          />
        </Button>
      </div>
    </div>

    <SubscriptionInfo :subscription-info="provider.subscriptionInfo" />

    <div class="flex flex-col gap-2.5 pt-1">
      <div
        class="inline-flex w-fit items-center gap-1.5 rounded-full bg-base-content/5 px-2.5 py-1 text-xs font-medium text-base-content/45"
      >
        {{ t('updated') }} {{ formatTimeFromNow(provider.updatedAt, locale) }}
      </div>
      <ProxyNodePreview
        v-if="!proxiesStore.collapsedMap[provider.name]"
        :proxy-name-list="sortedProxyNames"
        :test-url="provider.testUrl"
      />
    </div>
  </div>
</template>
