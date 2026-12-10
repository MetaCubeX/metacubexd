import type { MaybeRefOrGetter } from 'vue'

export interface ProgressiveListOptions {
  totalCount: () => number
  scrollRoot?: MaybeRefOrGetter<HTMLElement | null | undefined>
  initialCount?: number
  step?: number
  rootMargin?: string
}

/**
 * Progressive rendering window backed by `IntersectionObserver` so large proxy
 * groups or providers mount incrementally instead of blocking a single frame.
 */
export function useProgressiveList(options: ProgressiveListOptions) {
  const initialCount = options.initialCount ?? 50
  const step = options.step ?? 50
  const renderCount = ref(initialCount)
  const loadMoreSentinel = ref<HTMLElement | null>(null)
  const rootEl = computed(() => toValue(options.scrollRoot) ?? null)

  function revealIndex(index: number) {
    if (index < 0 || index < renderCount.value) return
    renderCount.value = Math.min(options.totalCount(), index + step)
  }

  function reset() {
    renderCount.value = initialCount
  }

  useIntersectionObserver(
    loadMoreSentinel,
    (entries) => {
      const total = options.totalCount()
      if (entries[0]?.isIntersecting && renderCount.value < total) {
        renderCount.value = Math.min(renderCount.value + step, total)
      }
    },
    {
      root: rootEl,
      rootMargin: options.rootMargin ?? '600px',
    },
  )

  return {
    renderCount,
    loadMoreSentinel,
    revealIndex,
    reset,
  }
}
