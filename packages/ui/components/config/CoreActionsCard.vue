<script setup lang="ts">
import { useConfigActions } from '~/composables/useApi'

defineProps<{
  isSingBox: boolean
}>()

const { t } = useI18n()
const configActions = useConfigActions()
const remoteConfigURL = ref('')

async function onFetchRemoteConfig() {
  if (!remoteConfigURL.value) return
  try {
    await configActions.fetchRemoteConfigAPI(remoteConfigURL.value)
  } catch {
    /* error already logged in API */
  }
}
</script>

<template>
  <div class="config-card animate-fade-slide-in-3 col-span-1 lg:col-span-2">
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
        <path
          d="M14.7 6.3a1 1 0 000 1.4l1.6 1.6a1 1 0 001.4 0l3.77-3.77a6 6 0 01-7.94 7.94l-6.91 6.91a2.12 2.12 0 01-3-3l6.91-6.91a6 6 0 017.94-7.94l-3.76 3.76z"
        />
      </svg>
      <span>{{ t('coreConfig') }} - Actions</span>
    </div>

    <div class="flex flex-col gap-3 p-4">
      <!-- Remote Config URL -->
      <form
        class="flex flex-col gap-2 sm:flex-row"
        @submit.prevent="onFetchRemoteConfig"
      >
        <input
          v-model="remoteConfigURL"
          type="text"
          inputmode="url"
          class="input-bordered input h-10 min-h-10 flex-1 appearance-none px-3"
          :placeholder="t('remoteConfigURLPlaceholder')"
        />
        <Button
          type="submit"
          class="btn-secondary"
          :loading="configActions.fetchingRemoteConfig.value"
          :disabled="!remoteConfigURL"
        >
          <svg
            xmlns="http://www.w3.org/2000/svg"
            class="size-4"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
          >
            <path
              d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4M7 10l5 5 5-5M12 15V3"
            />
          </svg>
          {{ t('fetchRemoteConfig') }}
        </Button>
      </form>

      <div class="divider my-3" />

      <!-- Action Buttons Grid -->
      <div class="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
        <Button
          class="btn-primary"
          :loading="configActions.reloadingConfigFile.value"
          @click="configActions.reloadConfigFileAPI"
        >
          <svg
            xmlns="http://www.w3.org/2000/svg"
            class="size-4"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
          >
            <path
              d="M23 4v6h-6M1 20v-6h6M3.51 9a9 9 0 0114.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0020.49 15"
            />
          </svg>
          <Marquee class="w-full flex-1">
            {{ t('reloadConfig') }}
          </Marquee>
        </Button>

        <Button
          class="btn-warning"
          :loading="configActions.restartingBackend.value"
          @click="configActions.restartBackendAPI"
        >
          <svg
            xmlns="http://www.w3.org/2000/svg"
            class="size-4"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
          >
            <polygon points="5 3 19 12 5 21 5 3" />
          </svg>
          <Marquee class="w-full flex-1">
            {{ t('restartCore') }}
          </Marquee>
        </Button>

        <Button
          class="btn-accent"
          :loading="configActions.flushingFakeIPData.value"
          @click="configActions.flushFakeIPDataAPI"
        >
          <svg
            xmlns="http://www.w3.org/2000/svg"
            class="size-4"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
          >
            <path
              d="M21 16V8a2 2 0 00-1-1.73l-7-4a2 2 0 00-2 0l-7 4A2 2 0 003 8v8a2 2 0 001 1.73l7 4a2 2 0 002 0l7-4A2 2 0 0021 16z"
            />
          </svg>
          <Marquee class="w-full flex-1">
            {{ t('flushFakeIP') }}
          </Marquee>
        </Button>

        <Button
          class="btn-info"
          :loading="configActions.flushingDNSCache.value"
          @click="configActions.flushDNSCacheAPI"
        >
          <svg
            xmlns="http://www.w3.org/2000/svg"
            class="size-4"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
          >
            <ellipse cx="12" cy="5" rx="9" ry="3" />
            <path d="M21 12c0 1.66-4 3-9 3s-9-1.34-9-3" />
            <path d="M3 5v14c0 1.66 4 3 9 3s9-1.34 9-3V5" />
          </svg>
          <Marquee class="w-full flex-1">
            {{ t('flushDNSCache') }}
          </Marquee>
        </Button>

        <Button
          v-if="!isSingBox"
          class="btn-secondary"
          :loading="configActions.updatingGEODatabases.value"
          @click="configActions.updateGEODatabasesAPI"
        >
          <svg
            xmlns="http://www.w3.org/2000/svg"
            class="size-4"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
          >
            <circle cx="12" cy="12" r="10" />
            <path
              d="M2 12h20M12 2a15.3 15.3 0 014 10 15.3 15.3 0 01-4 10 15.3 15.3 0 01-4-10 15.3 15.3 0 014-10z"
            />
          </svg>
          <Marquee class="w-full flex-1">
            {{ t('updateGEODatabases') }}
          </Marquee>
        </Button>
      </div>
    </div>
  </div>
</template>
