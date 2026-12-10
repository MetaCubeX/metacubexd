import type { ProfileStore } from '@metacubexd/agent/types'
import { parseSubscriptionDeepLink } from './deep-link'

export interface DeepLinkTarget {
  profiles: ProfileStore
  activateProfile: (id: string) => Promise<void>
}

export interface DeepLinkHandlerOptions {
  getTarget: () => DeepLinkTarget | null
  focusWindow: () => void
  notify: (title: string, detail: unknown) => void
  notifyInvalidate: (reason: string) => void
}

export interface DeepLinkHandler {
  handleLink: (link: { url: string; name?: string }) => Promise<void>
  handleFromUrl: (url: string) => void
  handleFromArgv: (argv: readonly string[]) => void
  flushPending: () => void
}

export function createDeepLinkHandler(
  opts: DeepLinkHandlerOptions,
): DeepLinkHandler {
  const { getTarget, focusWindow, notify, notifyInvalidate } = opts
  let pending: { url: string; name?: string } | null = null

  async function handleLink(link: {
    url: string
    name?: string
  }): Promise<void> {
    const target = getTarget()
    if (!target) {
      pending = link
      return
    }
    try {
      const meta = await target.profiles.importFromUrl(link.url, link.name)
      await target.activateProfile(meta.id)
      focusWindow()
      notifyInvalidate('profile')
      notify('Remote profile imported', `${meta.name} is now active.`)
    } catch (err) {
      notify('Remote profile import failed', err)
    }
  }

  return {
    handleLink,
    handleFromUrl(url: string) {
      const link = parseSubscriptionDeepLink(url)
      if (link) void handleLink(link)
    },
    handleFromArgv(argv: readonly string[]) {
      for (const arg of argv) {
        const link = parseSubscriptionDeepLink(arg)
        if (link) {
          void handleLink(link)
          return
        }
      }
    },
    flushPending() {
      if (!pending) return
      const link = pending
      pending = null
      void handleLink(link)
    },
  }
}
