import type { ConfigPatchV1 } from '@metacubexd/config-editor'
import type { H3Event, Router } from 'h3'
import type { ProfileConfigEditor } from '../profile-editor'
import { assertConfigPatch } from '@metacubexd/config-editor'
import { defineEventHandler, getRouterParam, readBody } from 'h3'
import { CONTROL_PREFIX, withControlErrors } from './helpers'

export function registerEditorRoutes(
  router: Router,
  profileEditor: ProfileConfigEditor | undefined,
): void {
  if (!profileEditor) return

  const readEditorPatch = async (event: H3Event): Promise<ConfigPatchV1> => {
    const body = (await readBody(event)) as { patch?: unknown } | null
    const patch = body?.patch
    assertConfigPatch(patch)
    return patch
  }

  router.get(
    `${CONTROL_PREFIX}/profiles/:id/editor`,
    defineEventHandler((event) => {
      const id = getRouterParam(event, 'id')!
      return withControlErrors(() => profileEditor.open(id))
    }),
  )
  router.post(
    `${CONTROL_PREFIX}/profiles/:id/editor/preview`,
    defineEventHandler((event) => {
      const id = getRouterParam(event, 'id')!
      return withControlErrors(async () => {
        const patch = await readEditorPatch(event)
        return profileEditor.preview(id, patch)
      })
    }),
  )
  router.put(
    `${CONTROL_PREFIX}/profiles/:id/editor`,
    defineEventHandler((event) => {
      const id = getRouterParam(event, 'id')!
      return withControlErrors(async () => {
        const patch = await readEditorPatch(event)
        return profileEditor.apply(id, patch)
      })
    }),
  )
  router.delete(
    `${CONTROL_PREFIX}/profiles/:id/editor/overlay`,
    defineEventHandler((event) => {
      const id = getRouterParam(event, 'id')!
      return withControlErrors(async () => {
        const kernel = await profileEditor.resetManagedOverlay(id)
        return kernel ?? { ok: true }
      })
    }),
  )
}
