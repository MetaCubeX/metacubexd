import type { Router } from 'h3'
import type { ControlRouterDeps } from '../http'
import { createError, defineEventHandler, readBody } from 'h3'
import {
  BackupBusyError,
  backupPath,
  buildBackup,
  isHistoryName,
  validBackupPlan,
} from '../backup-scheduler'
import { isPlainObject } from '../merge'
import { createWebdavClient as defaultCreateWebdavClient } from '../webdav'
import {
  badRequest,
  CONTROL_PREFIX,
  optionalStringField,
  readObjectBody,
  requireStringField,
} from './helpers'

interface WebdavCredentials {
  url: string
  username: string
  password: string
  dir?: string
}

function parseWebdavCredentials(
  body: Record<string, unknown>,
): WebdavCredentials {
  const raw = body.webdav
  if (!isPlainObject(raw)) {
    throw badRequest('webdav credentials object is required')
  }
  const url = requireStringField(raw, 'url')
  const username = requireStringField(raw, 'username', { allowEmpty: true })
  const password = requireStringField(raw, 'password', { allowEmpty: true })
  const dir = optionalStringField(raw, 'dir')
  return { url, username, password, ...(dir !== undefined ? { dir } : {}) }
}

interface RestorableProfile {
  meta: {
    id?: string
    name: string
    type?: string
    enabled?: boolean
    baseProfileId?: string
    managedBy?: 'visual-editor'
    editorStatus?: 'clean' | 'conflicted'
  }
  content: string
}

export function registerBackupRoutes(
  router: Router,
  deps: Pick<
    ControlRouterDeps,
    'profiles' | 'createWebdavClient' | 'backupScheduler' | 'token'
  >,
): void {
  const {
    profiles,
    createWebdavClient = defaultCreateWebdavClient,
    backupScheduler,
    token,
  } = deps

  if (backupScheduler && token) {
    router.get(
      `${CONTROL_PREFIX}/backup/schedule`,
      defineEventHandler(() => backupScheduler.status()),
    )
    router.put(
      `${CONTROL_PREFIX}/backup/schedule`,
      defineEventHandler(async (event) => {
        const body: unknown = await readBody(event)
        if (
          !body ||
          typeof body !== 'object' ||
          !('enabled' in body) ||
          (body.enabled !== false && !validBackupPlan(body))
        ) {
          throw createError({
            statusCode: 400,
            statusMessage: 'Invalid backup plan',
          })
        }
        try {
          await backupScheduler.configure(validBackupPlan(body) ? body : null)
        } catch (err) {
          if (err instanceof BackupBusyError) {
            throw createError({
              statusCode: 409,
              statusMessage: 'Backup is busy',
            })
          }
          throw err
        }
        return backupScheduler.status()
      }),
    )
  }

  router.post(
    `${CONTROL_PREFIX}/backup`,
    defineEventHandler(async (event) => {
      const body = await readObjectBody(event)
      const webdav = parseWebdavCredentials(body)
      const client = createWebdavClient({
        url: webdav.url,
        username: webdav.username,
        password: webdav.password,
      })
      const bundle = await buildBackup(profiles, body.uiSettings)
      if (webdav.dir) {
        await client.mkcol(webdav.dir).catch(() => {})
      }
      const path = backupPath(webdav.dir)
      await client.put(path, bundle)
      return { ok: true, path }
    }),
  )

  router.post(
    `${CONTROL_PREFIX}/restore`,
    defineEventHandler(async (event) => {
      const body = await readObjectBody(event)
      const webdav = parseWebdavCredentials(body)
      const rawFilename = body.filename
      if (
        rawFilename !== undefined &&
        (typeof rawFilename !== 'string' || !isHistoryName(rawFilename))
      ) {
        throw createError({
          statusCode: 400,
          statusMessage: 'Invalid backup filename',
        })
      }
      const client = createWebdavClient({
        url: webdav.url,
        username: webdav.username,
        password: webdav.password,
      })
      const raw = await client.get(backupPath(webdav.dir, rawFilename))
      let parsed: unknown
      try {
        parsed = JSON.parse(raw)
      } catch {
        throw badRequest('invalid backup bundle JSON')
      }
      if (!isPlainObject(parsed)) {
        throw badRequest('invalid backup bundle format')
      }
      const rawProfiles = parsed.profiles
      if (rawProfiles !== undefined && !Array.isArray(rawProfiles)) {
        throw badRequest('invalid backup bundle profiles list')
      }
      const entries = (rawProfiles ?? []).filter(
        (entry): entry is RestorableProfile =>
          isPlainObject(entry) &&
          isPlainObject(entry.meta) &&
          typeof entry.meta.name === 'string' &&
          typeof entry.content === 'string',
      )

      let restored = 0
      const restoredIds = new Map<string, string>()
      const ordinary = entries.filter(
        (profile) => profile.meta.managedBy !== 'visual-editor',
      )
      const managed = entries.filter(
        (profile) => profile.meta.managedBy === 'visual-editor',
      )
      for (const p of [...ordinary, ...managed]) {
        const type =
          p.meta.type === 'merge' || p.meta.type === 'script'
            ? p.meta.type
            : 'local'
        const mappedBaseId = p.meta.baseProfileId
          ? restoredIds.get(p.meta.baseProfileId)
          : undefined
        // Skip orphaned visual-editor overlays whose base profile wasn't in the
        // bundle instead of aborting mid-restore.
        if (p.meta.managedBy === 'visual-editor' && !mappedBaseId) {
          continue
        }
        const created = await profiles.create({
          name: p.meta.name,
          content: p.content,
          type,
          ...(typeof p.meta.enabled === 'boolean'
            ? { enabled: p.meta.enabled }
            : {}),
          ...(mappedBaseId ? { baseProfileId: mappedBaseId } : {}),
          ...(p.meta.managedBy === 'visual-editor'
            ? { managedBy: 'visual-editor' as const }
            : {}),
          ...(p.meta.editorStatus === 'clean' ||
          p.meta.editorStatus === 'conflicted'
            ? { editorStatus: p.meta.editorStatus }
            : {}),
        })
        if (p.meta.id) restoredIds.set(p.meta.id, created.id)
        restored += 1
      }
      return { ok: true, restored, uiSettings: parsed.uiSettings }
    }),
  )
}
