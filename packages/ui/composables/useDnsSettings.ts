import type { ConfigObject, ConfigValue } from '@metacubexd/config-editor'
import type { ActiveProfileEditorLoadResult } from './useActiveProfileEditor'
import {
  diffDocument,
  openDocument,
  replaceDocumentData,
} from '@metacubexd/config-editor'
import { controlErrorMessage } from '~/utils/controlError'
import { useActiveProfileEditor } from './useActiveProfileEditor'
import { useControlApi } from './useControlApi'
import { useControlInfo } from './useControlInfo'

function isObject(value: ConfigValue | undefined): value is ConfigObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** A complete DNS section, including fields not exposed by the common controls. */
function dnsYaml(value: ConfigValue | undefined): string {
  return replaceDocumentData(
    openDocument('dns:\n'),
    value === undefined ? {} : { dns: value },
  ).yaml
}

// DNS is not part of Mihomo's GET/PATCH /configs contract. Use the managed
// Profile editor for reads, conflict-aware persistence, validation and apply.
// Runtime-file feedback is separate from the editable Profile (merges/scripts
// may change it); neither is presented as live in-memory DNS configuration.
export function useDnsSettings() {
  const session = useActiveProfileEditor()
  const api = useControlApi()
  const { hasFeature } = useControlInfo()
  const state = ref<ActiveProfileEditorLoadResult | 'idle'>('idle')
  const yaml = ref('')
  const yamlError = ref('')
  const operationError = ref('')
  const previewYaml = ref<string | null>(null)
  const previewing = ref(false)
  const runtimeYaml = ref<string | null>(null)
  const runtimeError = ref('')
  const runtimeLoading = ref(false)
  const applying = ref(false)
  const refreshFailed = ref(false)
  const available = session.available
  const draft = computed(() => {
    const value = session.data.value?.dns
    return isObject(value) ? value : {}
  })
  const dirty = computed(() => session.dirty.value || !!yamlError.value)
  const busy = computed(
    () => session.loading.value || previewing.value || applying.value,
  )
  const canEdit = computed(() => state.value === 'ready' && !busy.value)
  const canPreview = computed(
    () =>
      canEdit.value &&
      dirty.value &&
      !yamlError.value &&
      !session.hasErrors.value,
  )
  const canApply = computed(
    () => canPreview.value && previewYaml.value !== null,
  )
  let runtimeGeneration = 0

  function clearPreview() {
    previewYaml.value = null
    operationError.value = ''
    refreshFailed.value = false
  }

  function setField(key: string, value: ConfigValue | undefined) {
    if (!canEdit.value || yamlError.value) return
    const next = { ...draft.value }
    if (value === undefined) delete next[key]
    else next[key] = value
    session.replaceSections({ dns: next })
    yaml.value = dnsYaml(next)
    clearPreview()
  }

  // Parse on input, not blur: invalid text must disable Apply and must never
  // silently save the last valid draft instead of what the user is looking at.
  function setYaml(value: string) {
    if (!canEdit.value) return
    yaml.value = value
    clearPreview()
    try {
      const doc = openDocument(value)
      if (
        Object.keys(doc.data).some((key) => key !== 'dns') ||
        (doc.data.dns !== undefined && !isObject(doc.data.dns))
      ) {
        yamlError.value = 'dnsYamlObjectRequired'
        return
      }
      session.replaceSections({ dns: doc.data.dns })
      yamlError.value = ''
    } catch {
      yamlError.value = 'dnsYamlInvalid'
    }
  }

  async function refreshRuntime() {
    const request = ++runtimeGeneration
    runtimeYaml.value = null
    runtimeError.value = ''
    if (!hasFeature('runtime-config')) return
    runtimeLoading.value = true
    try {
      const content = await api.getRuntimeConfig()
      if (request !== runtimeGeneration) return
      if (!content.trim()) throw new Error('dnsRuntimeUnavailable')
      runtimeYaml.value = dnsYaml(openDocument(content).data.dns)
    } catch {
      if (request === runtimeGeneration)
        runtimeError.value = 'dnsRuntimeUnavailable'
    } finally {
      if (request === runtimeGeneration) runtimeLoading.value = false
    }
  }

  async function load() {
    if (busy.value) return
    ++runtimeGeneration
    state.value = 'idle'
    yaml.value = ''
    yamlError.value = ''
    runtimeYaml.value = null
    runtimeError.value = ''
    clearPreview()
    const result = await session.load()
    state.value = result
    if (result === 'ready' || result === 'conflict') {
      // An active Profile can change between listProfiles and getProfileEditor.
      if (!session.snapshot.value?.active) {
        state.value = 'conflict'
        return
      }
      yaml.value = dnsYaml(session.data.value?.dns)
      await refreshRuntime()
    }
    return state.value
  }

  async function preview() {
    if (!canPreview.value || !session.snapshot.value) return false
    previewing.value = true
    operationError.value = ''
    previewYaml.value = null
    try {
      const original = session.snapshot.value
      const draftDocument = replaceDocumentData(
        openDocument(original.editableYaml),
        session.data.value!,
      )
      const result = await api.previewProfileEditor(
        original.profile.id,
        diffDocument(original.editableYaml, draftDocument),
      )
      if (result.conflicts.length || !result.active) {
        state.value = 'conflict'
        return false
      }
      if (result.diagnostics.some((item) => item.severity === 'error')) {
        operationError.value = 'dnsValidationFailed'
        return false
      }
      previewYaml.value = dnsYaml(openDocument(result.composedYaml).data.dns)
      return true
    } catch (error) {
      operationError.value = controlErrorMessage(error)
      return false
    } finally {
      previewing.value = false
    }
  }

  async function save() {
    if (!canApply.value || !session.snapshot.value) return false
    applying.value = true
    operationError.value = ''
    try {
      // Do not activate a formerly active Profile after another user switched it.
      const profiles = await api.listProfiles()
      if (
        !profiles.some(
          (item) =>
            item.id === session.snapshot.value!.profile.id && item.active,
        )
      ) {
        state.value = 'conflict'
        previewYaml.value = null
        return false
      }
      const result = await session.save()
      if (result !== 'saved' && result !== 'unchanged') {
        if (result === 'conflict') state.value = 'conflict'
        operationError.value =
          session.errorMessage.value || 'dnsValidationFailed'
        previewYaml.value = null
        return false
      }
      // Apply already succeeded. A subsequent read failure must not encourage
      // another restart by claiming that the write itself failed.
      const loaded = await session.load()
      state.value = loaded
      refreshFailed.value = loaded !== 'ready'
      if (loaded === 'ready') yaml.value = dnsYaml(session.data.value?.dns)
      previewYaml.value = null
      await refreshRuntime()
      refreshFailed.value ||= !!runtimeError.value
      return true
    } catch (error) {
      operationError.value = controlErrorMessage(error)
      return false
    } finally {
      applying.value = false
    }
  }

  return {
    available,
    state,
    draft,
    yaml,
    yamlError,
    operationError,
    dirty,
    busy,
    canEdit,
    canPreview,
    canApply,
    previewYaml,
    previewing,
    runtimeYaml,
    runtimeError,
    runtimeLoading,
    refreshFailed,
    applying,
    profileName: computed(() => session.snapshot.value?.profile.name ?? ''),
    diagnostics: session.diagnostics,
    errorMessage: session.errorMessage,
    fullEditorPath: session.fullEditorPath,
    load,
    setField,
    setYaml,
    preview,
    save,
    refreshRuntime,
  }
}
