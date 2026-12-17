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
    | 'supervisor'
    | 'kernelControl'
    | 'profiles'
    | 'info'
    | 'homeDir'
    | 'geoFetch'
  >,
): void {
  const { supervisor, profiles, info, homeDir, geoFetch } = deps

  // Desktop wires its facade after creating the agent and before serving requests.
  const kernel = () => deps.kernelControl?.() ?? supervisor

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
    defineEventHandler(() => kernel().getState()),
  )
  router.post(
    `${CONTROL_PREFIX}/kernel/start`,
    defineEventHandler(() => kernel().start()),
  )
  router.post(
    `${CONTROL_PREFIX}/kernel/stop`,
    defineEventHandler(() => kernel().stop()),
  )
  router.post(
    `${CONTROL_PREFIX}/kernel/restart`,
    defineEventHandler(() => kernel().restart()),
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
      return kernel().restart()
    }),
  )

  // Reset Active Config to a minimal file, drop activeId, and restart on
  // Mihomo defaults (#2109).
  router.post(
    `${CONTROL_PREFIX}/kernel/recover`,
    defineEventHandler(async () => {
      await profiles.resetActive()
      return kernel().restart()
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
      const pushState = (s: KernelState) =>
        safePush(JSON.stringify({ type: 'state', ...s }))
      const control = deps.kernelControl?.()
      // A slow helper reply must not overwrite a newer handoff or a closed stream.
      let revision = 0
      const refresh = () => {
        const request = ++revision
        void control?.getState().then(
          (state) => {
            if (request === revision) pushState(state)
          },
          () => {
            if (request === revision) void stream.close()
          },
        )
      }
      const onState = control ? refresh : pushState
      const unsubscribe = control?.onStateChange(refresh)
      supervisor.on('log', onLog)
      supervisor.on('state', onState)
      stream.onClosed(() => {
        revision++
        unsubscribe?.()
        supervisor.off('log', onLog)
        supervisor.off('state', onState)
      })
      if (control) refresh()
      else pushState(supervisor.getState())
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
