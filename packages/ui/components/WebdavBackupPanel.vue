<!-- packages/ui/components/WebdavBackupPanel.vue -->
<script setup lang="ts">
import type { BackupScheduleStatus } from '~/types/control'
import { IconCloudDown, IconCloudUp, IconServerCog } from '@tabler/icons-vue'
import { toast } from 'vue-sonner'

const { t } = useI18n()
const webdav = useWebdavBackup()
const { available, config, busy } = webdav
const api = useControlApi()
const { hasFeature } = useControlInfo()
const { exportSettings, applySettings } = useSettingsBackup()
const { refresh: refreshProfiles } = useProfiles()
const scheduleAvailable = computed(() => hasFeature('scheduled-webdav-backup'))
const schedule = ref<BackupScheduleStatus>()
const intervalHours = ref(24)
const retention = ref(30)
const scheduleBusy = ref(false)
const scheduleError = ref('')
const selectedHistory = ref('')

async function loadSchedule() {
  if (!scheduleAvailable.value) return
  scheduleBusy.value = true
  try {
    schedule.value = await api.getBackupSchedule()
    intervalHours.value = schedule.value.intervalHours
    retention.value = schedule.value.retention
    scheduleError.value = ''
  } catch {
    scheduleError.value = t('webdavScheduleError')
  } finally {
    scheduleBusy.value = false
  }
}

watch(
  scheduleAvailable,
  (value) => {
    if (value) void loadSchedule()
  },
  { immediate: true },
)

async function saveSchedule(enabled: boolean) {
  scheduleBusy.value = true
  scheduleError.value = ''
  try {
    schedule.value = await api.setBackupSchedule(
      enabled
        ? {
            enabled: true,
            intervalHours: intervalHours.value,
            retention: retention.value,
            webdav: { ...config.value },
            uiSettings: exportSettings(),
          }
        : { enabled: false },
    )
    selectedHistory.value = ''
  } catch {
    scheduleError.value = t('webdavScheduleError')
  } finally {
    scheduleBusy.value = false
  }
}

async function restoreHistory() {
  if (!selectedHistory.value) return
  scheduleBusy.value = true
  scheduleError.value = ''
  try {
    const result = await api.webdavRestore({
      webdav: { ...config.value },
      filename: selectedHistory.value,
    })
    if (result.uiSettings) {
      applySettings(result.uiSettings as Parameters<typeof applySettings>[0])
    }
    await refreshProfiles()
    selectedHistory.value = ''
    toast.success(t('webdavRestoreSuccess'), {
      description: t('webdavRestoreCount', { count: result.restored }),
    })
  } catch (e) {
    scheduleError.value = t('webdavScheduleError')
    toast.error(t('webdavRestoreFailed'), {
      description: e instanceof Error ? e.message : String(e),
    })
  } finally {
    scheduleBusy.value = false
  }
}
</script>

<template>
  <div
    v-if="available"
    class="rounded-xl border border-base-content/10 bg-base-200 p-4"
  >
    <div class="mb-3 flex items-center gap-2">
      <span class="flex items-center gap-2 font-semibold text-base-content">
        <IconServerCog :size="18" />
        {{ t('webdavBackup') }}
      </span>
    </div>

    <p class="mb-3 text-sm text-base-content/60">
      {{ t('webdavBackupDescription') }}
    </p>

    <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
      <label class="flex flex-col gap-1 text-sm sm:col-span-2">
        <span class="text-base-content/60">{{ t('webdavUrl') }}</span>
        <input
          v-model="config.url"
          type="url"
          inputmode="url"
          class="input-bordered input w-full font-mono input-sm"
          :placeholder="t('webdavUrlPlaceholder')"
          :disabled="busy"
          spellcheck="false"
        />
      </label>

      <label class="flex flex-col gap-1 text-sm">
        <span class="text-base-content/60">{{ t('webdavUsername') }}</span>
        <input
          v-model="config.username"
          type="text"
          class="input-bordered input w-full input-sm"
          :disabled="busy"
          autocomplete="username"
          spellcheck="false"
        />
      </label>

      <label class="flex flex-col gap-1 text-sm">
        <span class="text-base-content/60">{{ t('webdavPassword') }}</span>
        <input
          v-model="config.password"
          type="password"
          class="input-bordered input w-full input-sm"
          :disabled="busy"
          autocomplete="current-password"
        />
      </label>

      <label class="flex flex-col gap-1 text-sm sm:col-span-2">
        <span class="text-base-content/60">{{ t('webdavDir') }}</span>
        <input
          v-model="config.dir"
          type="text"
          class="input-bordered input w-full font-mono input-sm"
          :placeholder="t('webdavDirPlaceholder')"
          :disabled="busy"
          spellcheck="false"
        />
      </label>
    </div>

    <div class="mt-3 flex flex-wrap gap-2">
      <Button
        class="btn-primary btn-sm"
        :loading="busy"
        :disabled="!config.url"
        @click="webdav.backup()"
      >
        <IconCloudUp :size="16" />
        {{ t('webdavBackupNow') }}
      </Button>
      <Button
        class="btn-outline btn-secondary btn-sm"
        :loading="busy"
        :disabled="!config.url"
        @click="webdav.restore()"
      >
        <IconCloudDown :size="16" />
        {{ t('webdavRestore') }}
      </Button>
    </div>

    <div
      v-if="scheduleAvailable"
      class="mt-4 border-t border-base-content/10 pt-4"
    >
      <p class="font-semibold">{{ t('webdavSchedule') }}</p>
      <p class="mb-3 text-sm text-base-content/60">
        {{ t('webdavScheduleDescription') }}
      </p>
      <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <label class="flex flex-col gap-1 text-sm">
          {{ t('webdavScheduleInterval') }}
          <input
            v-model.number="intervalHours"
            type="number"
            min="1"
            max="720"
            class="input-bordered input w-full input-sm"
            :disabled="scheduleBusy"
          />
        </label>
        <label class="flex flex-col gap-1 text-sm">
          {{ t('webdavScheduleRetention') }}
          <input
            v-model.number="retention"
            type="number"
            min="0"
            max="365"
            class="input-bordered input w-full input-sm"
            :disabled="scheduleBusy"
          />
        </label>
      </div>
      <div class="mt-3 flex flex-wrap gap-2">
        <Button
          class="btn-primary btn-sm"
          :loading="scheduleBusy"
          :disabled="!config.url || busy || schedule?.busy"
          @click="saveSchedule(true)"
          >{{ t('webdavScheduleSave') }}</Button
        >
        <Button
          v-if="schedule?.enabled"
          class="btn-outline btn-sm"
          :disabled="scheduleBusy || schedule.busy"
          @click="saveSchedule(false)"
          >{{ t('webdavScheduleDisable') }}</Button
        >
        <Button
          class="btn-outline btn-sm"
          :disabled="scheduleBusy"
          @click="loadSchedule()"
          >{{ t('webdavScheduleRefresh') }}</Button
        >
      </div>
      <p class="mt-2 text-sm">
        {{
          schedule?.enabled
            ? t('webdavScheduleEnabled')
            : t('webdavScheduleDisabled')
        }}
      </p>
      <p v-if="schedule?.nextAt" class="text-sm">
        {{ t('webdavScheduleNext') }}:
        {{ new Date(schedule.nextAt).toLocaleString() }}
      </p>
      <p v-if="schedule?.lastSuccess" class="text-sm">
        {{ t('webdavScheduleLast') }}:
        {{ new Date(schedule.lastSuccess).toLocaleString() }}
      </p>
      <p v-if="schedule?.lastError || scheduleError" class="text-sm text-error">
        {{ scheduleError || t('webdavScheduleError') }}
      </p>
      <div v-if="schedule?.history.length" class="mt-3 flex flex-wrap gap-2">
        <select
          v-model="selectedHistory"
          class="select-bordered select select-sm"
        >
          <option value="">{{ t('webdavScheduleHistory') }}</option>
          <option
            v-for="name in [...schedule.history].reverse()"
            :key="name"
            :value="name"
          >
            {{ name }}
          </option>
        </select>
        <Button
          class="btn-outline btn-sm"
          :disabled="!selectedHistory || scheduleBusy || busy || !config.url"
          @click="restoreHistory()"
          >{{ t('webdavRestore') }}</Button
        >
      </div>
    </div>
  </div>
</template>
