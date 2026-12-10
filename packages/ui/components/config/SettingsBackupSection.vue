<script setup lang="ts">
const { t } = useI18n()
const { downloadSettings, importSettings } = useSettingsBackup()
const settingsFileInput = ref<HTMLInputElement>()

async function onImportSettings(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  if (!file) return
  try {
    await importSettings(file)
    window.location.reload()
  } catch {
    input.value = ''
  }
}
</script>

<template>
  <input
    ref="settingsFileInput"
    type="file"
    accept="application/json,.json"
    class="hidden"
    @change="onImportSettings"
  />
  <div class="grid grid-cols-2 gap-2">
    <Button class="btn-outline btn-secondary" @click="downloadSettings">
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
      {{ t('exportSettings') }}
    </Button>
    <Button
      class="btn-outline btn-secondary"
      @click="settingsFileInput?.click()"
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
          d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4M17 8l-5-5-5 5M12 3v12"
        />
      </svg>
      {{ t('importSettings') }}
    </Button>
  </div>
</template>
