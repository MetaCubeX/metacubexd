<script setup lang="ts">
import type { MobileNavReselectDetail } from '~/constants'
import {
  IconChartAreaLine,
  IconFileStack,
  IconGlobe,
  IconHome,
  IconNetwork,
  IconPlus,
  IconRuler,
  IconServerCog,
  IconSettings,
  IconX,
} from '@tabler/icons-vue'
import { MOBILE_NAV_RESELECT_EVENT, ROUTES } from '~/constants'

const { t } = useI18n()
const route = useRoute()
const { hasAgent } = useControlInfo()

// Primary 4 nav items (around the FAB)
const primaryItems = computed(() => [
  { href: '/overview', name: t('overview'), icon: IconHome },
  { href: '/proxies', name: t('proxies'), icon: IconGlobe },
  { href: '/rules', name: t('rules'), icon: IconRuler },
  { href: '/connections', name: t('connections'), icon: IconNetwork },
])

const leftPrimaryItems = computed(() => primaryItems.value.slice(0, 2))
const rightPrimaryItems = computed(() => primaryItems.value.slice(2, 4))

// Secondary items in the FAB popup
const secondaryItems = computed(() => {
  const items = [
    { href: '/traffic', name: t('dataUsage'), icon: IconChartAreaLine },
    { href: '/logs', name: t('logs'), icon: IconFileStack },
    { href: '/config', name: t('config'), icon: IconSettings },
  ]
  // Desktop/server only: keep the Control Center reachable on narrow viewports
  // (e.g. a phone hitting the server-mode dashboard). Hidden in the plain web
  // dashboard, mirroring the desktop Sidebar gate.
  if (hasAgent.value) {
    items.push({
      href: '/control',
      name: t('controlCenter'),
      icon: IconServerCog,
    })
  }
  return items
})

const isActive = (href: string) => route.path === href

function onPrimaryNavClick(href: string, event: MouseEvent) {
  if (href !== ROUTES.Proxies || !isActive(href)) return

  event.preventDefault()
  window.dispatchEvent(
    new CustomEvent<MobileNavReselectDetail>(MOBILE_NAV_RESELECT_EVENT, {
      detail: { path: href },
    }),
  )
}

// FAB popup state
const popupOpen = ref(false)
const togglePopup = () => {
  popupOpen.value = !popupOpen.value
}
const closePopup = () => {
  popupOpen.value = false
}

// Close popup when navigating
watch(() => route.path, closePopup)

// Whether the active route is a secondary item
const isSecondaryActive = computed(() =>
  secondaryItems.value.some((item) => item.href === route.path),
)

// Entrance animation
const isVisible = ref(false)
onMounted(() => {
  requestAnimationFrame(() => {
    isVisible.value = true
  })
})
</script>

<template>
  <!-- Backdrop to close popup on outside click -->
  <Transition name="fade">
    <div
      v-if="popupOpen"
      class="fixed inset-0 z-40 lg:hidden"
      aria-hidden="true"
      @click="closePopup"
    />
  </Transition>

  <!-- Secondary popup panel -->
  <Transition name="slide-up">
    <div
      v-if="popupOpen"
      class="fixed inset-x-0 bottom-[calc(5rem+env(safe-area-inset-bottom))] z-50 mx-auto w-max lg:hidden"
    >
      <div
        class="mx-auto flex w-max flex-col overflow-hidden rounded-2xl shadow-xl backdrop-blur-[16px]"
        :style="{
          border:
            '1px solid color-mix(in oklab, var(--color-base-content) 12%, transparent)',
          background:
            'color-mix(in oklab, var(--color-base-300) 95%, transparent)',
        }"
      >
        <NuxtLink
          v-for="item in secondaryItems"
          :key="item.href"
          :to="item.href"
          class="flex items-center gap-3 px-5 py-3 text-sm font-medium no-underline transition-colors duration-200"
          :class="
            isActive(item.href)
              ? 'bg-primary/10 text-primary'
              : 'text-base-content/70 hover:bg-base-content/5 hover:text-base-content'
          "
        >
          <component :is="item.icon" class="h-5 w-5 shrink-0" />
          <span>{{ item.name }}</span>
          <!-- Active indicator dot -->
          <span
            v-if="isActive(item.href)"
            class="ml-auto h-1.5 w-1.5 rounded-full bg-primary"
          />
        </NuxtLink>
      </div>
    </div>
  </Transition>

  <!-- Bottom nav bar -->
  <nav
    aria-label="Mobile bottom navigation"
    class="fixed inset-x-0 bottom-0 z-50 pb-[env(safe-area-inset-bottom)] transition-all duration-500 ease-[cubic-bezier(0.22,1,0.36,1)] lg:hidden"
    :class="
      isVisible ? 'translate-y-0 opacity-100' : 'translate-y-full opacity-0'
    "
  >
    <div
      class="mx-1 mb-2 overflow-hidden rounded-2xl shadow-lg backdrop-blur-[12px] sm:mx-2"
      :style="{
        border:
          '1px solid color-mix(in oklab, var(--color-base-content) 10%, transparent)',
        background:
          'color-mix(in oklab, var(--color-base-300) 90%, transparent)',
      }"
    >
      <div class="grid min-h-16 w-full grid-cols-5">
        <!-- Left 2 items: Overview, Proxies -->
        <NuxtLink
          v-for="nav in leftPrimaryItems"
          :key="nav.href"
          :to="nav.href"
          class="group relative flex min-w-0 flex-col items-center justify-center gap-0.5 px-1 py-1.5 no-underline transition-all duration-200 ease-in-out active:scale-90"
          :class="
            isActive(nav.href)
              ? 'text-primary'
              : 'text-base-content/60 hover:text-base-content'
          "
          @click="onPrimaryNavClick(nav.href, $event)"
        >
          <!-- Active background glow -->
          <div
            class="absolute inset-1 rounded-xl transition-all duration-300 ease-in-out"
            :class="
              isActive(nav.href)
                ? 'bg-primary/10'
                : 'bg-transparent group-hover:bg-base-content/5'
            "
          />
          <!-- Active indicator pill -->
          <div
            class="absolute top-1 h-1 rounded-full bg-primary transition-all duration-300 ease-in-out"
            :class="isActive(nav.href) ? 'w-8 opacity-100' : 'w-0 opacity-0'"
          />
          <div
            class="relative z-10 transition-transform duration-300 ease-in-out group-hover:scale-105"
            :class="isActive(nav.href) ? 'scale-110' : 'scale-100'"
          >
            <component :is="nav.icon" class="h-5 w-5" />
          </div>
          <span class="sr-only">{{ `Navigate to ${nav.name}` }}</span>
          <span
            aria-hidden="true"
            class="relative z-10 max-w-full truncate text-xs leading-tight font-medium transition-opacity duration-300"
            :class="isActive(nav.href) ? 'opacity-100' : 'opacity-80'"
          >
            {{ nav.name }}
          </span>
        </NuxtLink>

        <!-- Center More menu button (aligned cleanly inside the dock bar) -->
        <button
          type="button"
          class="group relative flex min-w-0 cursor-pointer flex-col items-center justify-center gap-0.5 border-none bg-transparent px-1 py-1.5 transition-all duration-200 ease-in-out active:scale-90"
          :class="
            popupOpen || isSecondaryActive
              ? 'text-primary'
              : 'text-base-content/60 hover:text-base-content'
          "
          aria-label="More menu"
          aria-haspopup="menu"
          :aria-expanded="popupOpen"
          @click="togglePopup"
        >
          <!-- Active/open background glow -->
          <div
            class="absolute inset-1 rounded-xl transition-all duration-300 ease-in-out"
            :class="
              popupOpen || isSecondaryActive
                ? 'bg-primary/10'
                : 'bg-transparent group-hover:bg-base-content/5'
            "
          />
          <!-- Active indicator pill -->
          <div
            class="absolute top-1 h-1 rounded-full bg-primary transition-all duration-300 ease-in-out"
            :class="
              popupOpen || isSecondaryActive
                ? 'w-8 opacity-100'
                : 'w-0 opacity-0'
            "
          />
          <div
            class="relative z-10 flex h-5 w-5 items-center justify-center transition-transform duration-300 ease-in-out group-hover:scale-105"
            :class="popupOpen || isSecondaryActive ? 'scale-110' : 'scale-100'"
          >
            <Transition name="icon-spin" mode="out-in">
              <IconX v-if="popupOpen" class="h-5 w-5" />
              <IconPlus v-else class="h-5 w-5" />
            </Transition>
          </div>
          <span
            aria-hidden="true"
            class="relative z-10 max-w-full truncate text-xs leading-tight font-medium transition-opacity duration-300"
            :class="
              popupOpen || isSecondaryActive ? 'opacity-100' : 'opacity-80'
            "
          >
            {{ t('more') }}
          </span>
        </button>

        <!-- Right 2 items: Rules, Connections -->
        <NuxtLink
          v-for="nav in rightPrimaryItems"
          :key="nav.href"
          :to="nav.href"
          class="group relative flex min-w-0 flex-col items-center justify-center gap-0.5 px-1 py-1.5 no-underline transition-all duration-200 ease-in-out active:scale-90"
          :class="
            isActive(nav.href)
              ? 'text-primary'
              : 'text-base-content/60 hover:text-base-content'
          "
          @click="onPrimaryNavClick(nav.href, $event)"
        >
          <!-- Active background glow -->
          <div
            class="absolute inset-1 rounded-xl transition-all duration-300 ease-in-out"
            :class="
              isActive(nav.href)
                ? 'bg-primary/10'
                : 'bg-transparent group-hover:bg-base-content/5'
            "
          />
          <!-- Active indicator pill -->
          <div
            class="absolute top-1 h-1 rounded-full bg-primary transition-all duration-300 ease-in-out"
            :class="isActive(nav.href) ? 'w-8 opacity-100' : 'w-0 opacity-0'"
          />
          <div
            class="relative z-10 transition-transform duration-300 ease-in-out group-hover:scale-105"
            :class="isActive(nav.href) ? 'scale-110' : 'scale-100'"
          >
            <component :is="nav.icon" class="h-5 w-5" />
          </div>
          <span class="sr-only">{{ `Navigate to ${nav.name}` }}</span>
          <span
            aria-hidden="true"
            class="relative z-10 max-w-full truncate text-xs leading-tight font-medium transition-opacity duration-300"
            :class="isActive(nav.href) ? 'opacity-100' : 'opacity-80'"
          >
            {{ nav.name }}
          </span>
        </NuxtLink>
      </div>
    </div>
  </nav>
</template>

<style scoped>
/* Popup slide-up transition */
.slide-up-enter-active,
.slide-up-leave-active {
  transition: all 0.25s cubic-bezier(0.34, 1.56, 0.64, 1);
}
.slide-up-enter-from,
.slide-up-leave-to {
  opacity: 0;
  transform: translateY(12px) scale(0.95);
}

/* Backdrop fade */
.fade-enter-active,
.fade-leave-active {
  transition: opacity 0.2s ease;
}
.fade-enter-from,
.fade-leave-to {
  opacity: 0;
}

/* Icon spin for + <-> X */
.icon-spin-enter-active,
.icon-spin-leave-active {
  transition: all 0.2s ease;
}
.icon-spin-enter-from {
  opacity: 0;
  transform: rotate(-90deg) scale(0.5);
}
.icon-spin-leave-to {
  opacity: 0;
  transform: rotate(90deg) scale(0.5);
}
</style>
