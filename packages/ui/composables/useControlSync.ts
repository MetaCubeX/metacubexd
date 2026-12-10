// Subscribe capability composables to Desktop App backend-invalidate IPC events. (#2148)

/**
 * Subscribe `cb` to desktop backend-invalidate events. Returns the unsubscribe
 * fn (and auto-cleans via onScopeDispose when called inside an effect scope).
 */
export function onControlInvalidate(cb: () => void): () => void {
  const bridge = typeof window !== 'undefined' ? window.metacubexd : undefined
  const unsub = bridge?.isDesktop
    ? bridge.onBackendInvalidate?.(() => cb())
    : undefined
  if (!unsub) return () => {}
  if (getCurrentScope()) onScopeDispose(unsub)
  return unsub
}
