<script setup lang="ts">
import type { Config } from '~/types'
import AppearanceSettingsSection from '~/components/config/AppearanceSettingsSection.vue'
import CoreActionsCard from '~/components/config/CoreActionsCard.vue'
import DnsQueryCard from '~/components/config/DnsQueryCard.vue'
import RecommendationSettingsSection from '~/components/config/RecommendationSettingsSection.vue'
import SettingsBackupSection from '~/components/config/SettingsBackupSection.vue'
import { PORT_FIELDS, useGeneralConfig } from '~/composables/useGeneralConfig'
import {
  useConfigQuery,
  useUpdateConfigMutation,
  useVersionQuery,
} from '~/composables/useQueries'
import {
  normalizeTunStack,
  tunStackOptions,
  useTunConfig,
} from '~/composables/useTunConfig'

const { t } = useI18n()

useHead({ title: computed(() => t('config')) })
const router = useRouter()
const configStore = useConfigStore()
const endpointStore = useEndpointStore()
const proxiesStore = useProxiesStore()

const runtimeConfig = useRuntimeConfig()

const frontendVersion = `v${runtimeConfig.public.appVersion || '0.0.0'}`

// TanStack Query
const {
  data: backendConfig,
  isLoading: isLoadingConfig,
  isError: isErrorConfig,
} = useConfigQuery()
const {
  data: backendVersion,
  isLoading: isLoadingVersion,
  isError: isErrorVersion,
} = useVersionQuery()
const updateConfigMutation = useUpdateConfigMutation()

// TUN PATCH (remote backends only — desktop routes through /api/control/tun).
function saveTun(value: { enable?: boolean; stack?: string; device?: string }) {
  updateConfigMutation.mutate({ key: 'tun', value })
}

const generalConfig = useGeneralConfig({
  mutation: {
    mutate: (vars, opts) => updateConfigMutation.mutate(vars, opts),
  },
  onModeChange: () => proxiesStore.closeAllConnections(),
})

// Check if sing-box backend
const isSingBox = computed(() => isSingBoxVersion(backendVersion.value))

// TUN section wiring. On desktop (capability 'tun') flipping TUN cannot go
// through the unprivileged Clash-API PATCH — it must route through
// /api/control/tun so the agent installs/elevates the privileged helper and
// privileged-restarts mihomo. On a plain remote backend the capability is
// absent and we keep the existing PATCH behaviour (the `patch` callback).
const tunConfig = useTunConfig({
  patch: (value) => updateConfigMutation.mutateAsync({ key: 'tun', value }),
})
onMounted(() => tunConfig.init())

async function onTunToggle() {
  const saved = await tunConfig.onToggle(tunForm.tunEnable, tunForm.tunStack)
  if (tunConfig.desktopMode.value) {
    tunForm.tunEnable = tunConfig.enabled.value
  } else if (saved === false && backendConfig.value) {
    syncTunForm(backendConfig.value)
  }
}

async function onTunStackChange() {
  const saved = await tunConfig.onStackChange(tunForm.tunStack)
  if (saved === false && backendConfig.value) syncTunForm(backendConfig.value)
}

async function onRecoverNetwork() {
  await tunConfig.onRecoverNetwork()
  tunForm.tunEnable = tunConfig.enabled.value
}

async function onUninstallHelper() {
  if (!confirm(t('tunUninstallConfirm'))) return
  await tunConfig.onUninstall()
  tunForm.tunEnable = tunConfig.enabled.value
}

// TUN display adapter — merges desktop-live tun.status with remote backend config.
const tunForm = reactive({
  tunEnable: false,
  tunStack: 'Mixed',
  tunDevice: '',
})

const tunStacks = computed(() => tunStackOptions(tunForm.tunStack))

function syncTunForm(config: Config) {
  if (!tunConfig.desktopMode.value) {
    tunForm.tunEnable = config.tun?.enable || false
  }
  tunForm.tunStack = normalizeTunStack(config.tun?.stack)
  tunForm.tunDevice = config.tun?.device || ''
}

watch(
  backendConfig,
  (config) => {
    if (!config) return
    generalConfig.syncFromConfig(config)
    syncTunForm(config)
  },
  { immediate: true },
)

// Desktop: mirror the live /api/control/tun status into the toggle + stack
// select (the GET resolves after init(), and enable/disable update it).
watch(
  () => [tunConfig.enabled.value, tunConfig.stack.value] as const,
  ([enabled, stack]) => {
    if (!tunConfig.desktopMode.value) return
    tunForm.tunEnable = enabled
    if (stack) tunForm.tunStack = normalizeTunStack(stack)
  },
)

function getModeLabel(mode: string) {
  const knownModes = ['rule', 'direct', 'global']
  if (knownModes.includes(mode)) {
    return t(mode as any) || mode
  }
  return mode
}

function switchEndpoint() {
  endpointStore.setSelectedEndpoint('')
  router.push('/setup')
}

const isLoading = computed(
  () => isLoadingConfig.value || isLoadingVersion.value,
)

const isError = computed(() => isErrorConfig.value || isErrorVersion.value)

// Active section for mobile tabs
const activeSection = ref<'core' | 'xd' | 'tools'>('core')
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-1">
    <!-- p-1: overflow-y-auto forces overflow-x to compute to auto, which clips
         the config-card box-shadow ring on the left/right edges; padding on all
         sides also gives the first/last card's top/bottom ring room (gap-4 only
         spaces the inner edges). -->
    <!-- Loading State -->
    <div
      v-if="isLoading && !isError"
      class="flex h-64 items-center justify-center"
    >
      <div class="flex flex-col items-center gap-4">
        <span class="loading loading-lg loading-ring text-primary" />
        <span class="text-sm opacity-60">{{ t('config') }}</span>
      </div>
    </div>

    <!-- Error State - Backend Unreachable -->
    <div v-else-if="isError" class="flex h-64 items-center justify-center">
      <div class="flex flex-col items-center gap-4 text-center">
        <div
          class="flex h-16 w-16 items-center justify-center rounded-full bg-error/10 text-error"
        >
          <svg
            xmlns="http://www.w3.org/2000/svg"
            class="size-8"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
          >
            <circle cx="12" cy="12" r="10" />
            <path d="M15 9l-6 6M9 9l6 6" />
          </svg>
        </div>
        <div>
          <h2 class="text-lg font-bold">{{ t('connectionError') }}</h2>
          <p class="mt-1 max-w-sm text-sm opacity-60">
            {{ t('connectionErrorDesc') }}
          </p>
          <p class="mt-1 text-xs opacity-40">
            {{ endpointStore.currentEndpoint?.url }}
          </p>
        </div>
        <div class="flex gap-2">
          <button class="btn btn-primary btn-sm" @click="$router.go(0)">
            {{ t('retry') }}
          </button>
          <button
            class="btn btn-outline btn-info btn-sm"
            @click="switchEndpoint"
          >
            {{ t('switchEndpoint') }}
          </button>
        </div>
      </div>
    </div>

    <template v-else>
      <!-- Header with Version Info -->
      <div
        class="animate-fade-slide-in flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between"
      >
        <div class="flex items-center gap-3">
          <div
            class="animate-pulse-subtle flex h-12 w-12 items-center justify-center rounded-xl bg-primary/10 text-primary"
          >
            <svg
              xmlns="http://www.w3.org/2000/svg"
              class="size-6"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
            >
              <circle cx="12" cy="12" r="3" />
              <path
                d="M12 1v6m0 6v10M4.22 4.22l4.24 4.24m7.08 7.08l4.24 4.24M1 12h6m6 0h10M4.22 19.78l4.24-4.24m7.08-7.08l4.24-4.24"
              />
            </svg>
          </div>
          <div class="min-w-0">
            <h1 class="text-xl font-bold tracking-tight">{{ t('config') }}</h1>
            <button
              class="flex max-w-full items-center gap-1 text-xs opacity-60 transition-colors hover:opacity-100"
              :title="t('switchEndpoint')"
              @click="switchEndpoint"
            >
              <svg
                xmlns="http://www.w3.org/2000/svg"
                class="size-3 shrink-0"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
              >
                <path d="M16 3h5v5M4 20L21 3M21 16v5h-5M15 15l6 6M4 4l5 5" />
              </svg>
              <span class="truncate">{{
                endpointStore.currentEndpoint?.url
              }}</span>
            </button>
          </div>
        </div>
        <Versions
          horizontal
          :frontend-version="frontendVersion"
          :backend-version="backendVersion || ''"
        />
      </div>

      <!-- Mobile Section Tabs -->
      <div
        class="flex gap-1 rounded-lg border border-base-content/10 bg-base-200 p-1 sm:hidden"
      >
        <button
          class="press-tactile flex min-w-0 flex-1 cursor-pointer items-center justify-center rounded-md border-none bg-transparent px-1.5 py-1.5 text-xs font-medium text-base-content/70 transition-colors duration-200 hover:text-base-content"
          :class="
            activeSection === 'core'
              ? 'bg-primary/15 text-primary hover:text-primary'
              : ''
          "
          @click="activeSection = 'core'"
        >
          <span class="truncate">{{ t('coreConfig') }}</span>
        </button>
        <button
          class="press-tactile flex min-w-0 flex-1 cursor-pointer items-center justify-center rounded-md border-none bg-transparent px-1.5 py-1.5 text-xs font-medium text-base-content/70 transition-colors duration-200 hover:text-base-content"
          :class="
            activeSection === 'xd'
              ? 'bg-primary/15 text-primary hover:text-primary'
              : ''
          "
          @click="activeSection = 'xd'"
        >
          <span class="truncate">{{ t('xdConfig') }}</span>
        </button>
        <button
          v-if="!isSingBox"
          class="press-tactile flex min-w-0 flex-1 cursor-pointer items-center justify-center rounded-md border-none bg-transparent px-1.5 py-1.5 text-xs font-medium text-base-content/70 transition-colors duration-200 hover:text-base-content"
          :class="
            activeSection === 'tools'
              ? 'bg-primary/15 text-primary hover:text-primary'
              : ''
          "
          @click="activeSection = 'tools'"
        >
          <span class="truncate">{{ t('dnsQuery') }}</span>
        </button>
      </div>

      <!-- Main Content Grid -->
      <div class="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <!-- Core Config Card -->
        <div
          class="config-card animate-fade-slide-in-1 hidden sm:block"
          :class="{ '!block': activeSection === 'core' }"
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
              <path
                d="M12 2L2 7l10 5 10-5-10-5zM2 17l10 5 10-5M2 12l10 5 10-5"
              />
            </svg>
            <span>{{ t('coreConfig') }}</span>
          </div>

          <div class="flex flex-col gap-3 p-4">
            <!-- Basic Settings -->
            <div class="flex flex-col gap-2">
              <div
                class="flex items-center justify-between gap-4 rounded-lg px-2 py-1.5 transition-colors hover:bg-base-content/5"
              >
                <div class="flex items-center gap-2 text-sm">
                  <svg
                    xmlns="http://www.w3.org/2000/svg"
                    class="size-4 opacity-60"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="2"
                  >
                    <path
                      d="M21 12a9 9 0 01-9 9m9-9a9 9 0 00-9-9m9 9H3m9 9a9 9 0 01-9-9m9 9c1.657 0 3-4.03 3-9s-1.343-9-3-9m0 18c-1.657 0-3-4.03-3-9s1.343-9 3-9m-9 9a9 9 0 019-9"
                    />
                  </svg>
                  <span>{{ t('allowLan') }}</span>
                </div>
                <input
                  id="enable-allow-lan"
                  v-model="generalConfig.form.allowLan"
                  type="checkbox"
                  class="toggle toggle-primary"
                  @change="
                    generalConfig.save('allow-lan', generalConfig.form.allowLan)
                  "
                />
              </div>

              <div
                class="flex items-center justify-between gap-4 rounded-lg px-2 py-1.5 transition-colors hover:bg-base-content/5"
              >
                <div class="flex items-center gap-2 text-sm">
                  <svg
                    xmlns="http://www.w3.org/2000/svg"
                    class="size-4 opacity-60"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="2"
                  >
                    <path d="M13 2L3 14h9l-1 8 10-12h-9l1-8z" />
                  </svg>
                  <span>{{ t('runningMode') }}</span>
                </div>
                <select
                  id="mode"
                  v-model="generalConfig.form.mode"
                  class="select-bordered select w-32 select-sm"
                  @change="generalConfig.saveMode()"
                >
                  <option
                    v-for="mode in generalConfig.modes.value"
                    :key="mode"
                    :value="mode"
                  >
                    {{ getModeLabel(mode) }}
                  </option>
                </select>
              </div>

              <div
                v-if="!isSingBox"
                class="flex items-center justify-between gap-4 rounded-lg px-2 py-1.5 transition-colors hover:bg-base-content/5"
              >
                <div class="flex items-center gap-2 text-sm">
                  <svg
                    xmlns="http://www.w3.org/2000/svg"
                    class="size-4 opacity-60"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="2"
                  >
                    <circle cx="12" cy="12" r="10" />
                    <path d="M12 6v6l4 2" />
                  </svg>
                  <span>{{ t('unifiedDelay') }}</span>
                </div>
                <input
                  id="unified-delay"
                  v-model="generalConfig.form.unifiedDelay"
                  type="checkbox"
                  class="toggle toggle-primary"
                  @change="
                    generalConfig.save(
                      'unified-delay',
                      generalConfig.form.unifiedDelay,
                    )
                  "
                />
              </div>

              <div
                class="flex items-center justify-between gap-4 rounded-lg px-2 py-1.5 transition-colors hover:bg-base-content/5"
              >
                <div class="flex items-center gap-2 text-sm">
                  <svg
                    xmlns="http://www.w3.org/2000/svg"
                    class="size-4 opacity-60"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="2"
                  >
                    <rect x="2" y="3" width="20" height="14" rx="2" ry="2" />
                    <path d="M8 21h8M12 17v4" />
                  </svg>
                  <span>{{ t('outboundInterfaceName') }}</span>
                </div>
                <input
                  id="interface-name"
                  v-model="generalConfig.form.interfaceName"
                  type="text"
                  class="input-bordered input w-32 input-sm"
                  @change="
                    generalConfig.save(
                      'interface-name',
                      generalConfig.form.interfaceName,
                    )
                  "
                />
              </div>
            </div>

            <!-- TUN Settings (hide for sing-box) -->
            <template v-if="!isSingBox">
              <div class="divider my-2 text-xs opacity-40">TUN</div>
              <div class="flex flex-col gap-2">
                <div
                  class="flex items-center justify-between gap-4 rounded-lg px-2 py-1.5 transition-colors hover:bg-base-content/5"
                >
                  <div class="flex items-center gap-2 text-sm">
                    <svg
                      xmlns="http://www.w3.org/2000/svg"
                      class="size-4 opacity-60"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      stroke-width="2"
                    >
                      <path
                        d="M5 12.55a11 11 0 0114.08 0M1.42 9a16 16 0 0121.16 0M8.53 16.11a6 6 0 016.95 0M12 20h.01"
                      />
                    </svg>
                    <span>{{ t('enableTunDevice') }}</span>
                  </div>
                  <div class="flex items-center gap-2">
                    <span
                      v-if="tunConfig.desktopMode.value && tunConfig.busy.value"
                      class="loading loading-xs loading-spinner text-primary"
                      aria-hidden="true"
                    />
                    <input
                      id="enable-tun-device"
                      v-model="tunForm.tunEnable"
                      type="checkbox"
                      class="toggle toggle-primary"
                      :disabled="
                        tunConfig.desktopMode.value &&
                        (tunConfig.busy.value ||
                          (tunConfig.needsProfile.value &&
                            !tunConfig.enabled.value))
                      "
                      @change="onTunToggle"
                    />
                  </div>
                </div>

                <!-- Desktop (capability 'tun'): live status + install/elevation
                     note + recover-network escape hatch. -->
                <template v-if="tunConfig.desktopMode.value">
                  <div
                    class="flex items-center justify-between gap-4 rounded-lg px-2 py-1.5"
                  >
                    <span class="pl-5 text-sm opacity-70">{{
                      t('tunStatusLabel')
                    }}</span>
                    <span
                      class="badge badge-sm"
                      :class="
                        tunConfig.enabled.value
                          ? 'badge-success'
                          : 'badge-ghost'
                      "
                    >
                      {{
                        tunConfig.enabled.value
                          ? t('tunStatusActive')
                          : t('tunStatusSidecar')
                      }}
                    </span>
                  </div>

                  <p
                    v-if="tunConfig.needsProfile.value"
                    class="px-2 text-xs leading-relaxed text-warning"
                  >
                    {{ t('tunNeedsProfile') }}
                  </p>

                  <p
                    v-if="tunConfig.showInstallNote.value"
                    class="px-2 text-xs leading-relaxed opacity-60"
                  >
                    {{ t('tunInstallNote') }}
                  </p>

                  <Button
                    v-if="tunConfig.showRecoverButton.value"
                    class="btn-outline btn-error btn-sm"
                    :loading="tunConfig.busy.value"
                    @click="onRecoverNetwork"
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
                        d="M3 12a9 9 0 109-9 9.75 9.75 0 00-6.74 2.74L3 8"
                      />
                      <path d="M3 3v5h5" />
                    </svg>
                    {{ t('tunRecoverNetwork') }}
                  </Button>

                  <Button
                    v-if="tunConfig.showUninstallButton.value"
                    class="self-start btn-ghost text-error btn-xs"
                    :loading="tunConfig.busy.value"
                    @click="onUninstallHelper"
                  >
                    <svg
                      xmlns="http://www.w3.org/2000/svg"
                      class="size-4"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      stroke-width="2"
                    >
                      <path d="M3 6h18" />
                      <path
                        d="M19 6v14a2 2 0 01-2 2H7a2 2 0 01-2-2V6m3 0V4a2 2 0 012-2h4a2 2 0 012 2v2"
                      />
                    </svg>
                    {{ t('tunUninstallHelper') }}
                  </Button>
                </template>

                <div
                  class="flex items-center justify-between gap-4 rounded-lg px-2 py-1.5 transition-colors hover:bg-base-content/5"
                >
                  <div class="flex items-center gap-2 text-sm">
                    <span class="pl-5">{{ t('tunModeStack') }}</span>
                  </div>
                  <select
                    id="tun-ip-stack"
                    v-model="tunForm.tunStack"
                    class="select-bordered select w-32 select-sm"
                    :disabled="
                      tunConfig.desktopMode.value && tunConfig.busy.value
                    "
                    @change="onTunStackChange"
                  >
                    <option
                      v-for="stack in tunStacks"
                      :key="stack"
                      :value="stack"
                    >
                      {{ stack }}
                    </option>
                  </select>
                </div>

                <!-- TUN device name is agent-managed on desktop; only editable
                     against a plain remote backend (Clash-API PATCH). -->
                <div
                  v-if="!tunConfig.desktopMode.value"
                  class="flex items-center justify-between gap-4 rounded-lg px-2 py-1.5 transition-colors hover:bg-base-content/5"
                >
                  <div class="flex items-center gap-2 text-sm">
                    <span class="pl-5">{{ t('tunDeviceName') }}</span>
                  </div>
                  <input
                    id="device-name"
                    v-model="tunForm.tunDevice"
                    type="text"
                    class="input-bordered input w-32 input-sm"
                    @change="saveTun({ device: tunForm.tunDevice })"
                  />
                </div>
              </div>

              <!-- Port Settings -->
              <div class="divider my-2 text-xs opacity-40">PORTS</div>
              <div class="flex flex-col gap-2">
                <div class="grid grid-cols-2 gap-3 sm:grid-cols-3">
                  <fieldset
                    v-for="port in PORT_FIELDS"
                    :key="port.key"
                    class="fieldset"
                  >
                    <label class="label text-xs opacity-70" :for="port.key">
                      {{ t('port', { name: port.label }) }}
                    </label>
                    <input
                      :id="port.key"
                      v-model.number="generalConfig.form[port.key]"
                      type="number"
                      class="input-bordered input w-full font-mono input-sm"
                      :placeholder="t('port', { name: port.label })"
                      @change="
                        generalConfig.save(
                          port.configKey,
                          generalConfig.form[port.key],
                        )
                      "
                    />
                  </fieldset>
                </div>
              </div>
            </template>
          </div>
        </div>

        <!-- XD Config Card -->
        <div
          class="config-card animate-fade-slide-in-2 hidden sm:block"
          :class="{ '!block': activeSection === 'xd' }"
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
              <circle cx="12" cy="12" r="10" />
              <path d="M8 14s1.5 2 4 2 4-2 4-2M9 9h.01M15 9h.01" />
            </svg>
            <span>{{ t('xdConfig') }}</span>
          </div>

          <div class="flex flex-col gap-3 p-4">
            <div class="flex flex-col gap-2">
              <div
                class="flex items-center justify-between gap-4 rounded-lg px-2 py-1.5 transition-colors hover:bg-base-content/5"
              >
                <div class="flex items-center gap-2 text-sm">
                  <span>{{ t('enableTwemoji') }}</span>
                </div>
                <input
                  v-model="configStore.enableTwemoji"
                  type="checkbox"
                  class="toggle toggle-primary"
                />
              </div>

              <div
                class="flex items-center justify-between gap-4 rounded-lg px-2 py-1.5 transition-colors hover:bg-base-content/5"
              >
                <div class="flex flex-col gap-0.5">
                  <span class="text-sm">{{
                    t('enableDataUsageTracking')
                  }}</span>
                  <span class="text-xs opacity-50">{{
                    t('enableDataUsageTrackingDesc')
                  }}</span>
                </div>
                <input
                  v-model="configStore.enableDataUsageTracking"
                  type="checkbox"
                  class="toggle toggle-primary"
                />
              </div>

              <div
                class="flex items-center justify-between gap-4 rounded-lg px-2 py-1.5 transition-colors hover:bg-base-content/5"
              >
                <div class="flex flex-col gap-0.5">
                  <span class="text-sm">{{ t('resolveClientHostname') }}</span>
                  <span class="text-xs opacity-50">{{
                    t('resolveClientHostnameDesc')
                  }}</span>
                </div>
                <input
                  v-model="configStore.resolveClientHostname"
                  type="checkbox"
                  class="toggle toggle-primary"
                />
              </div>

              <!-- Mobile Bottom Nav Toggle - only visible on mobile -->
              <div
                class="flex items-center justify-between gap-4 rounded-lg px-2 py-1.5 transition-colors hover:bg-base-content/5 lg:hidden"
              >
                <div class="flex items-center gap-2 text-sm">
                  <span>{{ t('useMobileBottomNav') }}</span>
                </div>
                <input
                  v-model="configStore.useMobileBottomNav"
                  type="checkbox"
                  class="toggle toggle-primary"
                />
              </div>

              <div
                class="flex items-center justify-between gap-4 rounded-lg px-2 py-1.5 transition-colors hover:bg-base-content/5"
              >
                <div class="flex items-center gap-2 text-sm">
                  <span>{{ t('defaultPage') }}</span>
                </div>
                <select
                  v-model="configStore.defaultPage"
                  class="select-bordered select select-sm"
                >
                  <option value="overview">{{ t('overview') }}</option>
                  <option value="proxies">{{ t('proxies') }}</option>
                  <option value="connections">{{ t('connections') }}</option>
                  <option value="rules">{{ t('rules') }}</option>
                  <option value="logs">{{ t('logs') }}</option>
                  <option value="config">{{ t('config') }}</option>
                </select>
              </div>

              <div
                class="flex items-center justify-between gap-4 rounded-lg px-2 py-1.5 transition-colors hover:bg-base-content/5"
              >
                <div class="flex items-center gap-2 text-sm">
                  <span>{{ t('autoSwitchEndpoint') }}</span>
                </div>
                <input
                  v-model="configStore.autoSwitchEndpoint"
                  type="checkbox"
                  class="toggle toggle-primary"
                />
              </div>

              <div
                class="flex items-center justify-between gap-4 rounded-lg px-2 py-1.5 transition-colors hover:bg-base-content/5"
              >
                <div class="flex items-center gap-2 text-sm">
                  <span>{{ t('autoSwitchTheme') }}</span>
                </div>
                <input
                  v-model="configStore.autoSwitchTheme"
                  type="checkbox"
                  class="toggle toggle-primary"
                />
              </div>

              <template v-if="configStore.autoSwitchTheme">
                <div
                  class="flex items-center justify-between gap-4 rounded-lg px-2 py-1.5 transition-colors hover:bg-base-content/5"
                >
                  <div class="flex items-center gap-2 text-sm">
                    <span class="pl-4 text-sm opacity-70">{{
                      t('favDayTheme')
                    }}</span>
                  </div>
                  <ThemeSelector v-model="configStore.favDayTheme" />
                </div>
                <div
                  class="flex items-center justify-between gap-4 rounded-lg px-2 py-1.5 transition-colors hover:bg-base-content/5"
                >
                  <div class="flex items-center gap-2 text-sm">
                    <span class="pl-4 text-sm opacity-70">{{
                      t('favNightTheme')
                    }}</span>
                  </div>
                  <ThemeSelector v-model="configStore.favNightTheme" />
                </div>
              </template>
            </div>

            <div class="divider my-2 text-xs opacity-40">
              {{ t('appearance') }}
            </div>

            <AppearanceSettingsSection />

            <div class="divider my-2 text-xs opacity-40">
              {{ t('shortcuts.title', 'Keyboard Shortcuts') }}
            </div>

            <ShortcutsSettings />

            <div class="divider my-2 text-xs opacity-40">
              {{ t('recommendation.title', 'Smart Recommendation') }}
            </div>

            <RecommendationSettingsSection />

            <div class="divider my-2 text-xs opacity-40">
              {{ t('settingsBackup') }}
            </div>

            <SettingsBackupSection />

            <div class="divider my-2 text-xs opacity-40">ENDPOINT</div>

            <div class="flex flex-col gap-2">
              <Button
                class="w-full btn-outline btn-info"
                @click="switchEndpoint"
              >
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  class="size-4"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2"
                >
                  <path d="M16 3h5v5M4 20L21 3M21 16v5h-5M15 15l6 6M4 4l5 5" />
                </svg>
                {{ t('switchEndpoint') }}
              </Button>

              <Button
                class="w-full btn-outline btn-error"
                @click="configStore.resetXdConfig()"
              >
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  class="size-4"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2"
                >
                  <path d="M3 12a9 9 0 109-9 9.75 9.75 0 00-6.74 2.74L3 8" />
                  <path d="M3 3v5h5" />
                </svg>
                {{ t('resetSettings') }}
              </Button>
            </div>
          </div>
        </div>

        <CoreActionsCard :is-sing-box="isSingBox" />

        <DnsSettingsPanel
          v-if="!isSingBox"
          class="config-card animate-fade-slide-in-4 col-span-1 hidden sm:block lg:col-span-2"
          :class="{ '!block': activeSection === 'tools' }"
        />

        <DnsQueryCard
          v-if="!isSingBox"
          :is-active-mobile-section="activeSection === 'tools'"
        />
      </div>
    </template>
  </div>
</template>

<style scoped>
/* Card base styles - applied across extracted config cards via :deep */
:deep(.config-card),
.config-card {
  position: relative;
  overflow: hidden;
  border-radius: 1rem;
  border: 1px solid
    color-mix(in oklab, var(--color-base-content) 10%, transparent);
  backdrop-filter: blur(4px);
  transition: all 0.3s;
  background-color: color-mix(in oklab, var(--color-base-200) 50%, transparent);
  box-shadow:
    0 0 0 1px color-mix(in oklab, var(--color-primary) 20%, transparent),
    0 4px 24px -4px color-mix(in oklab, var(--color-primary) 10%, transparent);
}

:deep(.config-card:hover),
.config-card:hover {
  border-color: color-mix(in oklab, var(--color-primary) 30%, transparent);
  box-shadow:
    0 0 0 1px color-mix(in oklab, var(--color-primary) 30%, transparent),
    0 8px 32px -4px color-mix(in oklab, var(--color-primary) 10%, transparent);
}

/* Animations */
@keyframes fadeSlideIn {
  from {
    opacity: 0;
    transform: translateY(10px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}

@keyframes slideIn {
  from {
    opacity: 0;
    transform: translateX(-10px);
  }
  to {
    opacity: 1;
    transform: translateX(0);
  }
}

@keyframes pulseSubtle {
  0%,
  100% {
    opacity: 1;
  }
  50% {
    opacity: 0.7;
  }
}

.animate-fade-slide-in {
  animation: fadeSlideIn 0.4s ease-out;
}

.animate-fade-slide-in-1 {
  animation: fadeSlideIn 0.5s ease-out backwards;
  animation-delay: 0.1s;
}

.animate-fade-slide-in-2 {
  animation: fadeSlideIn 0.5s ease-out backwards;
  animation-delay: 0.15s;
}

:deep(.animate-fade-slide-in-3),
.animate-fade-slide-in-3 {
  animation: fadeSlideIn 0.5s ease-out backwards;
  animation-delay: 0.2s;
}

:deep(.animate-fade-slide-in-4),
.animate-fade-slide-in-4 {
  animation: fadeSlideIn 0.5s ease-out backwards;
  animation-delay: 0.25s;
}

:deep(.animate-slide-in),
.animate-slide-in {
  animation: slideIn 0.3s ease-out backwards;
}

.animate-pulse-subtle {
  animation: pulseSubtle 3s ease-in-out infinite;
}
</style>
