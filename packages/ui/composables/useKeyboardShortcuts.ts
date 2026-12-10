import type { ShortcutAction } from '~/constants/shortcuts'
import { useActiveElement } from '@vueuse/core'
import { ROUTES } from '~/constants'

interface ParsedShortcuts {
  singles: Map<string, ShortcutAction>
  sequences: Map<string, Map<string, ShortcutAction>>
}

function normalizeKey(key: string): string {
  return key.length === 1 ? key.toLowerCase() : key.toLowerCase()
}

export function useKeyboardShortcuts() {
  const router = useRouter()
  const shortcutsStore = useShortcutsStore()

  // Track active element to disable shortcuts in input fields
  const activeElement = useActiveElement()

  // Check if focus is in an input field
  const isInputFocused = computed(() => {
    const el = activeElement.value
    if (!el) return false
    const tagName = el.tagName.toLowerCase()
    return (
      tagName === 'input' ||
      tagName === 'textarea' ||
      tagName === 'select' ||
      el.getAttribute('contenteditable') === 'true'
    )
  })

  // Track active two-key sequence prefix (e.g. "g" for "g+o")
  const activePrefix = ref<string | null>(null)
  const gPrefixActive = computed(() => activePrefix.value !== null)
  const prefixTimeout = ref<ReturnType<typeof setTimeout> | null>(null)

  let listenersSetup = false

  const clearPrefix = () => {
    activePrefix.value = null
    if (prefixTimeout.value) {
      clearTimeout(prefixTimeout.value)
      prefixTimeout.value = null
    }
  }

  const setPrefix = (prefix: string) => {
    activePrefix.value = prefix
    if (prefixTimeout.value) {
      clearTimeout(prefixTimeout.value)
    }
    prefixTimeout.value = setTimeout(clearPrefix, 1500)
  }

  // Action handlers
  const actionHandlers: Record<ShortcutAction, () => void> = {
    goToOverview: () => router.push(ROUTES.Overview),
    goToProxies: () => router.push(ROUTES.Proxies),
    goToConnections: () => router.push(ROUTES.Conns),
    goToRules: () => router.push(ROUTES.Rules),
    goToLogs: () => router.push(ROUTES.Log),
    goToConfig: () => router.push(ROUTES.Config),
    refresh: () => {
      window.location.reload()
    },
    closeModal: () => {
      if (shortcutsStore.isHelpModalOpen) {
        shortcutsStore.closeHelpModal()
      }
      window.dispatchEvent(new CustomEvent('shortcut:close-modal'))
    },
    showHelp: () => {
      shortcutsStore.toggleHelpModal()
    },
  }

  const executeAction = (action: ShortcutAction) => {
    actionHandlers[action]?.()
  }

  // Dynamically derive single-key and two-key sequence maps from shortcutsStore
  const parsedShortcuts = computed<ParsedShortcuts>(() => {
    const singles = new Map<string, ShortcutAction>()
    const sequences = new Map<string, Map<string, ShortcutAction>>()
    for (const [action, binding] of Object.entries(
      shortcutsStore.shortcuts,
    ) as [ShortcutAction, string][]) {
      if (!binding) continue
      const parts = binding.split('+').map((part) => normalizeKey(part.trim()))
      if (parts.length === 2 && parts[0] && parts[1]) {
        let group = sequences.get(parts[0])
        if (!group) {
          group = new Map()
          sequences.set(parts[0], group)
        }
        group.set(parts[1], action)
      } else if (parts.length === 1 && parts[0]) {
        singles.set(parts[0], action)
      }
    }
    return { singles, sequences }
  })

  // Keyboard event handler
  const handleKeyDown = (event: KeyboardEvent) => {
    if (isInputFocused.value) return
    if (shortcutsStore.isOnboardingOpen) return

    const rawKey = event.key
    const key =
      event.shiftKey && (rawKey === '/' || rawKey === '?')
        ? '?'
        : normalizeKey(rawKey)

    const { singles, sequences } = parsedShortcuts.value

    // Always allow Escape-bound closeModal without modifier interference
    if (key === 'escape') {
      clearPrefix()
      const escapeAction = singles.get('escape')
      if (escapeAction) executeAction(escapeAction)
      return
    }

    // Complete an active two-key sequence (e.g. g then r)
    if (activePrefix.value !== null) {
      if (event.metaKey || event.ctrlKey || event.altKey) {
        clearPrefix()
        return
      }
      const action = sequences.get(activePrefix.value)?.get(key)
      clearPrefix()
      if (action) {
        event.preventDefault()
        executeAction(action)
      }
      return
    }

    // Ignore browser/OS modifier combinations (e.g. Cmd+G Find Next, Cmd+R)
    if (event.metaKey || event.ctrlKey || event.altKey) return

    // Arm sequence prefix when the key starts a configured sequence
    if (!event.shiftKey && sequences.has(key)) {
      setPrefix(key)
      return
    }

    // Match single-key bindings (including '?' via Shift+/)
    const action = singles.get(key)
    if (action) {
      event.preventDefault()
      executeAction(action)
    }
  }

  const setupKeyboardListeners = () => {
    if (typeof window !== 'undefined' && !listenersSetup) {
      listenersSetup = true
      window.addEventListener('keydown', handleKeyDown)
    }
  }

  onUnmounted(() => {
    if (typeof window !== 'undefined') {
      window.removeEventListener('keydown', handleKeyDown)
      listenersSetup = false
    }
    clearPrefix()
  })

  return {
    isInputFocused,
    gPrefixActive,
    setupKeyboardListeners,
    executeAction,
  }
}
