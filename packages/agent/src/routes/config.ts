import type { Router } from 'h3'
import type { ControlRouterDeps } from '../http'
import { readFile as defaultReadFile } from 'node:fs/promises'
import {
  createError,
  defineEventHandler,
  getQuery,
  setResponseHeader,
  setResponseStatus,
} from 'h3'
import {
  CONTROL_PREFIX,
  optionalBooleanField,
  readObjectBody,
  requireStringField,
  withControlErrors,
} from './helpers'

export function registerConfigRoutes(
  router: Router,
  deps: Pick<
    ControlRouterDeps,
    'supervisor' | 'profiles' | 'activeConfigPath' | 'readFile'
  >,
): void {
  const {
    supervisor,
    profiles,
    activeConfigPath,
    readFile = defaultReadFile,
  } = deps

  router.get(
    `${CONTROL_PREFIX}/config`,
    defineEventHandler(async (event) => {
      const activeId = await profiles.getActiveId()
      setResponseHeader(event, 'content-type', 'text/yaml')
      return activeId ? withControlErrors(() => profiles.read(activeId)) : ''
    }),
  )

  router.put(
    `${CONTROL_PREFIX}/config`,
    defineEventHandler(async (event) => {
      const activeId = await profiles.getActiveId()
      if (!activeId) {
        setResponseStatus(event, 409)
        return { error: 'no active profile' }
      }
      const body = await readObjectBody(event)
      const content = requireStringField(body, 'content', { allowEmpty: true })
      return withControlErrors(async () => {
        const previousContent = await profiles.read(activeId)
        await profiles.update(activeId, { content })
        await profiles.setActive(activeId)
        const validation = await supervisor.validate(activeConfigPath)
        if (!validation.valid) {
          await profiles
            .update(activeId, { content: previousContent })
            .catch(() => {})
          await profiles.rollback().catch(() => {})
          throw createError({
            statusCode: 400,
            statusMessage: 'profile validation failed',
            data: { error: validation.message },
          })
        }
        return supervisor.restart()
      })
    }),
  )

  // ---- Runtime config (read-only) ----
  router.get(
    `${CONTROL_PREFIX}/config/runtime`,
    defineEventHandler(async (event) => {
      setResponseHeader(event, 'content-type', 'text/yaml')
      try {
        return await readFile(activeConfigPath, 'utf8')
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') return ''
        throw err
      }
    }),
  )

  // ---- Config sections (top-level key read/write on the active profile) ----
  router.get(
    `${CONTROL_PREFIX}/config/section`,
    defineEventHandler(async (event) => {
      const key = String(getQuery(event).key ?? '')
      const activeId = await profiles.getActiveId()
      const value = activeId
        ? await withControlErrors(() => profiles.getSection(activeId, key))
        : null
      // Serialize explicitly so an absent section / no-active-profile still
      // yields a JSON `null` body (h3 would 204 a bare null return).
      setResponseHeader(event, 'content-type', 'application/json')
      return JSON.stringify(value ?? null)
    }),
  )

  router.put(
    `${CONTROL_PREFIX}/config/section`,
    defineEventHandler(async (event) => {
      const activeId = await profiles.getActiveId()
      if (!activeId) {
        setResponseStatus(event, 409)
        return { error: 'no active profile' }
      }
      const body = await readObjectBody(event)
      const key = requireStringField(body, 'key')
      const restart = optionalBooleanField(body, 'restart')
      const value = body.value

      return withControlErrors(async () => {
        const previousValue = await profiles.getSection(activeId, key)
        await profiles.setSection(activeId, key, value)
        await profiles.setActive(activeId)
        if (restart === false) return supervisor.getState()
        const validation = await supervisor.validate(activeConfigPath)
        if (!validation.valid) {
          await profiles
            .setSection(activeId, key, previousValue)
            .catch(() => {})
          await profiles.rollback().catch(() => {})
          throw createError({
            statusCode: 400,
            statusMessage: 'profile validation failed',
            data: { error: validation.message },
          })
        }
        return supervisor.restart()
      })
    }),
  )
}
