<script setup lang="ts">
import type { ConfigValue } from '@metacubexd/config-editor'
import { IconDatabase, IconRefresh } from '@tabler/icons-vue'
import { toast } from 'vue-sonner'
import { useControlInfo } from '~/composables/useControlInfo'
import { useDnsSettings } from '~/composables/useDnsSettings'

const { t, te } = useI18n()
const editor = useDnsSettings()
const { ready } = useControlInfo()
const lists = [
  'nameserver',
  'fallback',
  'default-nameserver',
  'proxy-server-nameserver',
  'direct-nameserver',
] as const
const toggles = [
  'enable',
  'ipv6',
  'use-hosts',
  'use-system-hosts',
  'respect-rules',
  'prefer-h3',
] as const
const advanced = ref(false)
const runtimeVisible = ref(false)
const message = (value: string) => (te(value) ? t(value) : value)
const fieldLabelKeys: Record<string, string> = {
  'fake-ip-range': 'dnsFakeIpRange',
  'use-hosts': 'dnsUseHosts',
  nameserver: 'dnsNameserver',
  fallback: 'dnsFallback',
}
const fieldLabel = (key: string) =>
  fieldLabelKeys[key] ? t(fieldLabelKeys[key]) : key

watch(
  ready,
  (value) => {
    if (value) void editor.load()
  },
  { immediate: true },
)
onBeforeRouteLeave(
  () => !editor.dirty.value || confirm(t('visualEditorLeaveConfirm')),
)

function getList(key: string) {
  const value = editor.draft.value[key]
  return Array.isArray(value) ? value.join('\n') : ''
}
function setList(key: string, event: Event) {
  const text = (event.target as HTMLTextAreaElement).value
  editor.setField(
    key,
    text
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean),
  )
}
function setScalar(key: string, event: Event) {
  const value = (event.target as HTMLInputElement).value
  editor.setField(key, value === '' ? undefined : value)
}
function setToggle(key: string, event: Event) {
  const value = (event.target as HTMLSelectElement).value
  editor.setField(key, value === '' ? undefined : value === 'true')
}
function toggleValue(value: ConfigValue | undefined) {
  return typeof value === 'boolean' ? String(value) : ''
}
async function reload() {
  if (editor.dirty.value && !confirm(t('visualEditorLeaveConfirm'))) return
  await editor.load()
}
async function apply() {
  if (!editor.canApply.value || !confirm(t('dnsApplyConfirm'))) return
  if (await editor.save()) {
    toast.success(t('dnsSettingsSaved'))
    if (editor.refreshFailed.value) toast.warning(t('dnsAppliedRefreshFailed'))
  }
}
</script>

<template>
  <section aria-labelledby="dns-settings-title" data-testid="dns-settings">
    <div
      class="flex items-center justify-between gap-2 border-b border-base-content/5 bg-base-300/30 px-4 py-3"
    >
      <h2
        id="dns-settings-title"
        class="flex items-center gap-2 text-sm font-semibold"
      >
        <IconDatabase :size="20" />
        {{ t('dnsSettings') }}
      </h2>
      <Button
        v-if="editor.available.value"
        class="btn-ghost btn-sm"
        :disabled="editor.busy.value"
        @click="reload"
      >
        <IconRefresh :size="16" />{{ t('profilesRefresh') }}
      </Button>
    </div>
    <div class="flex flex-col gap-4 p-4">
      <p v-if="!ready || editor.state.value === 'idle'" role="status">
        {{ t('dnsLoading') }}
      </p>
      <p
        v-else-if="!editor.available.value"
        role="status"
        data-testid="dns-unavailable"
      >
        {{ t('dnsUnavailable') }}
      </p>
      <template v-else>
        <p class="text-sm">{{ t('dnsSettingsNote') }}</p>
        <p v-if="editor.profileName.value" class="text-sm font-medium">
          {{ t('dnsProfileSource', { name: editor.profileName.value }) }}
        </p>
        <p v-if="editor.state.value === 'no-active-profile'" role="status">
          {{ t('routingEditorNoActiveProfile') }}
        </p>
        <p
          v-if="editor.state.value === 'conflict'"
          role="alert"
          class="text-sm text-warning"
        >
          {{ t('dnsConflict') }}
        </p>
        <p
          v-if="editor.state.value === 'error'"
          role="alert"
          class="text-sm text-error"
        >
          {{ editor.errorMessage.value || t('dnsLoadFailed') }}
        </p>
        <NuxtLink :to="editor.fullEditorPath.value" class="link text-sm">{{
          t('dnsFullEditor')
        }}</NuxtLink>

        <template
          v-if="
            editor.state.value === 'ready' || editor.state.value === 'conflict'
          "
        >
          <fieldset
            :disabled="!editor.canEdit.value || !!editor.yamlError.value"
            class="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2"
          >
            <label class="flex flex-col gap-1 text-sm" for="dns-enhanced-mode">
              {{ t('dnsEnhancedMode') }}
              <select
                id="dns-enhanced-mode"
                class="select-bordered select w-full select-sm"
                :value="editor.draft.value['enhanced-mode'] ?? ''"
                @change="setScalar('enhanced-mode', $event)"
              >
                <option value="">{{ t('dnsInherit') }}</option>
                <option value="redir-host">redir-host</option>
                <option value="fake-ip">fake-ip</option>
              </select>
            </label>
            <label
              v-for="key in ['listen', 'fake-ip-range']"
              :key="key"
              class="flex flex-col gap-1 text-sm"
              :for="`dns-${key}`"
            >
              <span>
                {{ fieldLabel(key) }}
                <span
                  v-if="fieldLabelKeys[key]"
                  class="ml-1 font-mono text-xs text-base-content/50"
                  >{{ key }}</span
                >
              </span>
              <input
                :id="`dns-${key}`"
                class="input-bordered input w-full font-mono input-sm"
                :value="editor.draft.value[key] ?? ''"
                :placeholder="t('dnsInherit')"
                @change="setScalar(key, $event)"
              />
            </label>
            <label
              v-for="key in toggles"
              :key="key"
              class="flex flex-col gap-1 text-sm"
              :for="`dns-${key}`"
            >
              <span>
                {{ fieldLabel(key) }}
                <span
                  v-if="fieldLabelKeys[key]"
                  class="ml-1 font-mono text-xs text-base-content/50"
                  >{{ key }}</span
                >
              </span>
              <select
                :id="`dns-${key}`"
                class="select-bordered select w-full select-sm"
                :value="toggleValue(editor.draft.value[key])"
                @change="setToggle(key, $event)"
              >
                <option value="">{{ t('dnsInherit') }}</option>
                <option value="true">true</option>
                <option value="false">false</option>
              </select>
            </label>
            <label
              v-for="key in lists"
              :key="key"
              class="flex flex-col gap-1 text-sm"
              :for="`dns-${key}`"
            >
              <span>
                {{ fieldLabel(key) }}
                <span
                  v-if="fieldLabelKeys[key]"
                  class="ml-1 font-mono text-xs text-base-content/50"
                  >{{ key }}</span
                >
              </span>
              <textarea
                :id="`dns-${key}`"
                class="textarea-bordered textarea w-full font-mono text-xs"
                rows="3"
                spellcheck="false"
                :value="getList(key)"
                :placeholder="t('dnsNameserverPlaceholder')"
                @change="setList(key, $event)"
              />
            </label>
          </fieldset>

          <details
            :open="advanced"
            @toggle="advanced = ($event.target as HTMLDetailsElement).open"
          >
            <summary class="cursor-pointer text-sm font-medium">
              {{ t('dnsAdvanced') }}
            </summary>
            <p class="my-2 text-sm">{{ t('dnsAdvancedNote') }}</p>
            <label class="sr-only" for="dns-yaml">{{ t('dnsAdvanced') }}</label>
            <textarea
              id="dns-yaml"
              :value="editor.yaml.value"
              :disabled="!editor.canEdit.value"
              rows="14"
              spellcheck="false"
              class="textarea-bordered textarea w-full font-mono text-xs"
              @input="
                editor.setYaml(($event.target as HTMLTextAreaElement).value)
              "
            />
          </details>
          <p
            v-if="editor.yamlError.value"
            role="alert"
            class="text-sm text-error"
          >
            {{ t(editor.yamlError.value) }}
          </p>
          <p
            v-for="(diagnostic, i) in editor.diagnostics.value"
            :key="i"
            class="text-sm"
            :class="
              diagnostic.severity === 'error' ? 'text-error' : 'text-warning'
            "
          >
            {{ diagnostic.path.join('.') }}: {{ diagnostic.message }}
          </p>

          <details
            :open="runtimeVisible"
            @toggle="
              runtimeVisible = ($event.target as HTMLDetailsElement).open
            "
          >
            <summary class="cursor-pointer text-sm font-medium">
              {{ t('dnsRuntime') }}
            </summary>
            <p class="my-2 text-sm">{{ t('dnsRuntimeNote') }}</p>
            <Button
              class="mb-2 btn-ghost btn-sm"
              :loading="editor.runtimeLoading.value"
              :disabled="editor.busy.value"
              @click="editor.refreshRuntime()"
              >{{ t('profilesRefresh') }}</Button
            >
            <p
              v-if="
                editor.runtimeError.value || editor.runtimeYaml.value === null
              "
              role="status"
            >
              {{ t('dnsRuntimeUnavailable') }}
            </p>
            <pre
              v-else
              class="max-h-64 overflow-auto rounded-lg bg-base-300/40 p-3 text-xs"
              data-testid="dns-runtime"
            ><code>{{ editor.runtimeYaml.value }}</code></pre>
          </details>

          <p
            v-if="editor.operationError.value"
            role="alert"
            class="text-sm text-error"
          >
            {{ message(editor.operationError.value) }}
          </p>
          <div
            v-if="editor.previewYaml.value !== null"
            class="flex flex-col gap-2"
            data-testid="dns-preview"
          >
            <h3 class="text-sm font-medium">{{ t('dnsPreview') }}</h3>
            <p class="text-sm">{{ t('dnsPreviewNote') }}</p>
            <pre
              class="max-h-64 overflow-auto rounded-lg bg-base-300/40 p-3 text-xs"
            ><code>{{ editor.previewYaml.value }}</code></pre>
          </div>
          <div class="flex flex-wrap gap-2">
            <Button
              class="btn-outline"
              :loading="editor.previewing.value"
              :disabled="!editor.canPreview.value"
              @click="editor.preview()"
              >{{ t('visualEditorPreview') }}</Button
            >
            <Button
              class="btn-primary"
              :loading="editor.applying.value"
              :disabled="!editor.canApply.value"
              @click="apply"
              >{{ t('visualEditorApply') }}</Button
            >
          </div>
        </template>
      </template>
    </div>
  </section>
</template>
