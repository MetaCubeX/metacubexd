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
    | 'tunController'
    | 'profiles'
    | 'info'
    | 'homeDir'
    | 'geoFetch'
  >,
): void {
  const { supervisor, profiles, info, homeDir, geoFetch, tunController } = deps

  // Desktop wires its facade after creating the agent and before serving requests.
  async function run(action: 'start' | 'stop' | 'restart' | 'recover') {
    const kernel = tunController?.kernel
    if (kernel) {
      await kernel[action]()
      return kernel.getState()
    }
    if (action === 'recover') {
      await profiles.resetActive()
      return supervisor.restart()
    }
    return supervisor[action]()
  }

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
    defineEventHandler(
      () => tunController?.kernel?.getState() ?? supervisor.getState(),
    ),
  )
  // Recovery restarts on defaults (#2109). Desktop must stop the current
  // owner before clearing the active profile.
  for (const action of ['start', 'stop', 'restart', 'recover'] as const) {
    router.post(
      `${CONTROL_PREFIX}/kernel/${action}`,
      defineEventHandler(() => run(action)),
    )
  }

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
      return run('restart')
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
      const kernel = tunController?.kernel
      // A slow helper reply must not overwrite a newer handoff or a closed stream.
      let revision = 0
      const onState = async (sidecar?: KernelState) => {
        const request = ++revision
        try {
          const state = kernel
            ? await kernel.getState()
            : (sidecar ?? supervisor.getState())
          if (request === revision)
            safePush(JSON.stringify({ type: 'state', ...state }))
        } catch {
          if (request === revision) void stream.close()
        }
      }
      const unsubscribe = kernel?.onStateChange(onState)
      supervisor.on('log', onLog)
      supervisor.on('state', onState)
      stream.onClosed(() => {
        revision++
        unsubscribe?.()
        supervisor.off('log', onLog)
        supervisor.off('state', onState)
      })
      void onState()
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
