<script setup lang="ts">
import { encodeSvg } from '~/utils'

defineProps<{ icon?: string }>()

const configStore = useConfigStore()
</script>

<template>
  <template v-if="icon">
    <div
      v-if="icon.startsWith('data:image/svg+xml')"
      :style="{
        height: `${configStore.iconHeight}px`,
        width: `${configStore.iconHeight}px`,
        color: 'var(--color-primary)',
        backgroundColor: 'currentColor',
        marginRight: `${configStore.iconMarginRight}px`,
        maskImage: `url('${encodeSvg(icon)}')`,
        maskSize: '100% 100%',
      }"
    />
    <img
      v-else
      :src="icon"
      :style="{
        height: `${configStore.iconHeight}px`,
        marginRight: `${configStore.iconMarginRight}px`,
      }"
    />
  </template>
</template>
