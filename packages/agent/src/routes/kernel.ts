import type { Router } from 'h3'
import type { ControlRouterDeps } from '../http'
import type { KernelLogLine, KernelState } from '../types'
import { createEventStream, defineEventHandler, setResponseStatus } from 'h3'
import { fetchGeoAssets } from '../kernel/geo'
import { CONTROL_PREFIX } from './helpers'

export function registerKernelRoutes(
  router: Router,
  deps: Pick<
    ControlRouterDeps,
    'supervisor' | 'profiles' | 'info' | 'homeDir' | 'geoFetch'
  >,
): void {
  const { supervisor, profiles, info, homeDir, geoFetch } = deps

  router.get(
    `${CONTROL_PREFIX}/health`,
    defineEventHandler(() => ({ ok: true })),
  )
  router.get(
    `${CONTROL_PREFIX}/info`,
    defineEventHandler(() => info()),
  )

  router.get(
    `${CONTROL_PREFIX}/kernel/status`,
    defineEventHandler((): KernelState => supervisor.getState()),
  )
  router.post(
    `${CONTROL_PREFIX}/kernel/start`,
    defineEventHandler(() => supervisor.start()),
  )
  router.post(
    `${CONTROL_PREFIX}/kernel/stop`,
    defineEventHandler(() => supervisor.stop()),
  )
  router.post(
    `${CONTROL_PREFIX}/kernel/restart`,
    defineEventHandler(() => supervisor.restart()),
  )

  // Restore the last-known-good Active Config (the .bak snapshot written by the
  // previous setActive) and restart (#2109). 404 when no backup exists.
  router.post(
    `${CONTROL_PREFIX}/kernel/rollback`,
    defineEventHandler(async (event) => {
      const restored = await profiles.rollback()
      if (!restored) {
        setResponseStatus(event, 404)
        return { error: 'no backup config to roll back to' }
      }
      return supervisor.restart()
    }),
  )

  // Reset Active Config to a minimal file, drop activeId, and restart on
  // Mihomo defaults (#2109).
  router.post(
    `${CONTROL_PREFIX}/kernel/recover`,
    defineEventHandler(async () => {
      await profiles.resetActive()
      return supervisor.restart()
    }),
  )

  // ---- Kernel logs (SSE) ----
  router.get(
    `${CONTROL_PREFIX}/kernel/logs`,
    defineEventHandler((event) => {
      const stream = createEventStream(event)
      const safePush = (payload: string) => {
        void Promise.resolve(stream.push(payload)).catch(() => {
          // Ignore writes racing a closing SSE connection.
        })
      }
      const onLog = (l: KernelLogLine) =>
        safePush(JSON.stringify({ type: 'log', ...l }))
      const onState = (s: KernelState) =>
        safePush(JSON.stringify({ type: 'state', ...s }))
      supervisor.on('log', onLog)
      supervisor.on('state', onState)
      stream.onClosed(() => {
        supervisor.off('log', onLog)
        supervisor.off('state', onState)
      })
      safePush(JSON.stringify({ type: 'state', ...supervisor.getState() }))
      return stream.send()
    }),
  )

  // ---- Geo assets ----
  router.post(
    `${CONTROL_PREFIX}/geo/update`,
    defineEventHandler(async () => {
      const { files } = await fetchGeoAssets(homeDir, { fetch: geoFetch })
      return { ok: true, files }
    }),
  )
}
