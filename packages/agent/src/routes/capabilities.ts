import type { Router } from 'h3'
import type { ControlRouterDeps } from '../http'
import { defineEventHandler, setResponseStatus } from 'h3'
import {
  badRequest,
  CONTROL_PREFIX,
  optionalBooleanField,
  optionalStringField,
  readObjectBody,
  requireStringField,
  unavailableHandler,
  withControlErrors,
} from './helpers'

export function registerCapabilityRoutes(
  router: Router,
  deps: Pick<
    ControlRouterDeps,
    'systemProxy' | 'kernelManager' | 'tunController'
  >,
): void {
  const { systemProxy, kernelManager, tunController } = deps

  // ---- System proxy (capability-gated) ----
  if (systemProxy) {
    router.get(
      `${CONTROL_PREFIX}/sysproxy`,
      defineEventHandler(async () => ({
        enabled: await systemProxy.isEnabled(),
        ...systemProxy.describe(),
      })),
    )
    router.post(
      `${CONTROL_PREFIX}/sysproxy`,
      defineEventHandler(async (event) => {
        const body = await readObjectBody(event)
        const enabled = optionalBooleanField(body, 'enabled')
        if (enabled === undefined) {
          throw badRequest('enabled must be a boolean')
        }
        const rawBypass = body.bypass
        let bypass: string[] | undefined
        if (rawBypass !== undefined) {
          if (
            !Array.isArray(rawBypass) ||
            !rawBypass.every((item) => typeof item === 'string')
          ) {
            throw badRequest('bypass must be a string array')
          }
          bypass = rawBypass
        }
        const mode = optionalStringField(body, 'mode')
        if (mode !== undefined && mode !== 'fixed' && mode !== 'pac') {
          throw badRequest(`invalid sysproxy mode: ${mode}`)
        }
        const pacUrl = optionalStringField(body, 'pacUrl')

        if (bypass && bypass.length > 0) {
          systemProxy.setDefaultBypass?.(bypass)
        }
        if (mode === 'pac') {
          if (enabled) {
            if (!pacUrl) {
              setResponseStatus(event, 400)
              return { error: 'pacUrl required for pac mode' }
            }
            await systemProxy.setAutoProxy(pacUrl)
          } else {
            await systemProxy.disableAutoProxy()
          }
        } else if (enabled) {
          await systemProxy.enable(bypass)
        } else {
          await systemProxy.disable()
        }
        return {
          enabled: await systemProxy.isEnabled(),
          ...systemProxy.describe(),
        }
      }),
    )
  } else {
    const unavailable = unavailableHandler('system-proxy')
    router.get(`${CONTROL_PREFIX}/sysproxy`, unavailable)
    router.post(`${CONTROL_PREFIX}/sysproxy`, unavailable)
  }

  // ---- Kernel version management (capability-gated) ----
  if (kernelManager) {
    router.get(
      `${CONTROL_PREFIX}/kernel/versions`,
      defineEventHandler(() => kernelManager.listVersions()),
    )
    router.post(
      `${CONTROL_PREFIX}/kernel/switch`,
      defineEventHandler(async (event) => {
        const body = await readObjectBody(event)
        const version = requireStringField(body, 'version')
        await kernelManager.switch(version)
        return { ok: true }
      }),
    )
  } else {
    const unavailable = unavailableHandler('kernel-version')
    router.get(`${CONTROL_PREFIX}/kernel/versions`, unavailable)
    router.post(`${CONTROL_PREFIX}/kernel/switch`, unavailable)
  }

  // ---- TUN mode (capability-gated) ----
  const tunUnavailable = unavailableHandler('tun')
  if (tunController) {
    const { uninstall } = tunController
    router.get(
      `${CONTROL_PREFIX}/tun`,
      defineEventHandler(() => tunController.status()),
    )
    router.post(
      `${CONTROL_PREFIX}/tun`,
      defineEventHandler(async (event) => {
        const body = await readObjectBody(event)
        const enabled = optionalBooleanField(body, 'enabled')
        if (enabled === undefined) {
          throw badRequest('enabled must be a boolean')
        }
        const stack = optionalStringField(body, 'stack')
        await withControlErrors(async () => {
          if (enabled) {
            await tunController.enable({ stack: stack ?? '' })
          } else {
            await tunController.disable()
          }
        })
        return tunController.status()
      }),
    )
    router.post(
      `${CONTROL_PREFIX}/tun/uninstall`,
      uninstall
        ? defineEventHandler(async () => {
            await uninstall()
            return tunController.status()
          })
        : tunUnavailable,
    )
  } else {
    router.get(`${CONTROL_PREFIX}/tun`, tunUnavailable)
    router.post(`${CONTROL_PREFIX}/tun`, tunUnavailable)
    router.post(`${CONTROL_PREFIX}/tun/uninstall`, tunUnavailable)
  }
}
