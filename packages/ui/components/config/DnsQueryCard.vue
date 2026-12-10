<script setup lang="ts">
import type { DNSQuery } from '~/types'
import { useMutation } from '@tanstack/vue-query'
import { useRequest } from '~/composables/useApi'

defineProps<{
  isActiveMobileSection: boolean
}>()

const { t } = useI18n()

const dnsQuery = reactive({
  name: '',
  type: 'A',
})
const dnsQueryResult = ref<string[]>([])

const dnsQueryMutation = useMutation({
  mutationFn: async ({ name, type }: { name: string; type: string }) => {
    const request = useRequest()
    const result = await request
      .get('dns/query', {
        searchParams: { name: name || 'google.com', type },
      })
      .json<DNSQuery>()
    return result.Answer?.map(({ data }) => data) || []
  },
  onSuccess: (data) => {
    dnsQueryResult.value = data
  },
})

function onDnsQueryInput() {
  if (!dnsQuery.name) dnsQueryResult.value = []
}

function onDnsQuery() {
  dnsQueryMutation.mutate({ name: dnsQuery.name, type: dnsQuery.type })
}
</script>

<template>
  <div
    class="config-card animate-fade-slide-in-4 col-span-1 hidden sm:block lg:col-span-2"
    :class="{ '!block': isActiveMobileSection }"
  >
    <div
      class="flex items-center gap-2 border-b border-base-content/5 bg-base-300/30 px-4 py-3 text-sm font-semibold"
    >
      <svg
        xmlns="http://www.w3.org/2000/svg"
        class="size-5"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
      >
        <circle cx="11" cy="11" r="8" />
        <path d="M21 21l-4.35-4.35" />
      </svg>
      <span>{{ t('dnsQuery') }}</span>
    </div>

    <div class="flex flex-col gap-3 p-4">
      <form
        class="flex flex-col gap-3 sm:flex-row"
        @submit.prevent="onDnsQuery"
      >
        <input
          v-model="dnsQuery.name"
          type="text"
          enterkeyhint="search"
          class="input-bordered input h-10 min-h-10 flex-1 appearance-none px-3 font-mono"
          placeholder="google.com"
          @input="onDnsQueryInput"
        />

        <select
          v-model="dnsQuery.type"
          class="select-bordered select h-10 min-h-10 w-full appearance-none px-3 sm:w-auto"
        >
          <option>A</option>
          <option>AAAA</option>
          <option>CNAME</option>
          <option>TXT</option>
          <option>MX</option>
          <option>SRV</option>
          <option>HTTPS</option>
          <option>NS</option>
          <option>DNSKEY</option>
          <option>DS</option>
          <option>SIG</option>
          <option>SOA</option>
          <option>RRSIG</option>
          <option>RP</option>
        </select>

        <Button
          type="submit"
          class="btn-primary"
          :loading="dnsQueryMutation.isPending.value"
        >
          <svg
            xmlns="http://www.w3.org/2000/svg"
            class="size-4"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
          >
            <circle cx="11" cy="11" r="8" />
            <path d="M21 21l-4.35-4.35" />
          </svg>
          {{ t('dnsQuery') }}
        </Button>
      </form>

      <div
        v-if="dnsQueryResult.length > 0"
        class="mt-4 flex flex-col gap-1 rounded-xl bg-base-300/50 p-3"
      >
        <div
          v-for="(item, index) in dnsQueryResult"
          :key="item"
          class="animate-slide-in rounded-lg bg-base-content/5 px-3 py-2"
          :style="{ animationDelay: `${index * 50}ms` }"
        >
          <span class="font-mono text-sm">{{ item }}</span>
        </div>
      </div>
    </div>
  </div>
</template>
