<script setup lang="ts">
import type { Proxy as ProxyType } from '~/types'
import { IconSearch, IconX } from '@tabler/icons-vue'
import Button from '~/components/Button.vue'

const props = defineProps<{
  proxyGroup: ProxyType
  filteredCount: number
}>()

const { t } = useI18n()
const configStore = useConfigStore()

const isExpanded = ref(false)
const inputRef = ref<HTMLInputElement | null>(null)

const query = computed({
  get: () => configStore.proxyGroupSearchQueries[props.proxyGroup.name] ?? '',
  set: (value: string) => {
    configStore.proxyGroupSearchQueries[props.proxyGroup.name] = value
  },
})

const showInput = computed(() => isExpanded.value || query.value.length > 0)
const hasNoMatch = computed(
  () => query.value.trim().length > 0 && props.filteredCount === 0,
)

function onFocusout(event: FocusEvent) {
  if (
    event.target === inputRef.value &&
    !(event.currentTarget as HTMLElement).contains(
      event.relatedTarget as Node | null,
    )
  ) {
    isExpanded.value = false
  }
}

async function expandAndFocus() {
  isExpanded.value = true
  await nextTick()
  inputRef.value?.focus()
}

function clearQuery() {
  query.value = ''
  isExpanded.value = false
}
</script>

<template>
  <div
    :class="
      showInput
        ? 'flex w-24 max-w-full min-w-0 flex-col gap-1.5 select-text sm:w-32 lg:w-40'
        : 'flex shrink-0'
    "
    @click.stop
    @focusout="onFocusout"
  >
    <template v-if="showInput">
      <div
        class="flex h-9 items-center gap-2 rounded-lg border border-base-content/10 bg-base-100/60 px-2.5 transition-colors duration-200 focus-within:border-primary/40"
      >
        <IconSearch :size="14" class="shrink-0 opacity-50" />
        <input
          ref="inputRef"
          v-model="query"
          type="text"
          inputmode="search"
          role="searchbox"
          class="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:opacity-50"
          :placeholder="t('filterNodesByName')"
          :aria-label="`${t('filterNodesByName')}: ${proxyGroup.name}`"
          data-testid="proxy-group-search"
          :data-proxy-group="proxyGroup.name"
        />
        <Button
          v-if="query.length > 0"
          class="flex h-5 w-5 shrink-0 items-center justify-center rounded-md text-base-content/45 transition-colors duration-200 hover:bg-base-content/10 hover:text-base-content"
          :title="t('clear')"
          :aria-label="t('clear')"
          data-testid="proxy-group-search-clear"
          :data-proxy-group="proxyGroup.name"
          @click="clearQuery"
        >
          <IconX :size="14" />
        </Button>
      </div>
      <p
        v-if="hasNoMatch"
        class="px-0.5 text-xs leading-4 text-base-content/45"
        role="status"
        data-testid="proxy-group-search-empty"
        :data-proxy-group="proxyGroup.name"
      >
        {{ t('noData') }}
      </p>
    </template>
    <Button
      v-else
      class="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-base-content/8 bg-base-content/6 text-base-content/60 transition-all duration-200 hover:border-primary/30 hover:bg-primary/15 hover:text-primary"
      :title="t('filterNodesByName')"
      :aria-label="`${t('filterNodesByName')}: ${proxyGroup.name}`"
      data-testid="proxy-group-search-toggle"
      :data-proxy-group="proxyGroup.name"
      @click="expandAndFocus"
    >
      <IconSearch :size="18" />
    </Button>
  </div>
</template>
