import type { Ref } from 'vue'
import { effectScope } from 'vue'

let sharedTouchQuery: Ref<boolean> | null = null

/**
 * Shared singleton `(pointer: coarse)` media query so lists of dozens or
 * hundreds of proxy node cards do not register one `MediaQueryList` listener
 * per mounted card.
 */
export function useTouchDevice(): Ref<boolean> {
  if (!sharedTouchQuery) {
    const scope = effectScope(true)
    sharedTouchQuery = scope.run(() => useMediaQuery('(pointer: coarse)'))!
  }
  return sharedTouchQuery
}
