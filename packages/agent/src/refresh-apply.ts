import type { MihomoSupervisor, ProfileStore } from './types'
import { tmpdir } from 'node:os'
import {
  ProfileValidationError,
  validateCandidateYaml,
} from './validate-candidate'

export interface ApplyActiveRefreshOptions {
  homeDir?: string
}

// Scheduled updates never select another profile. Explicit refresh-and-activate
// can switch bases, provided the selection hasn't changed during the request.
export async function applyActiveRefresh(
  profiles: ProfileStore,
  supervisor: MihomoSupervisor,
  id: string,
  options: ApplyActiveRefreshOptions = {},
): Promise<void> {
  if ((await profiles.getActiveId()) !== id) return
  await applyRefresh(profiles, supervisor, id, id, options)
}

export async function applyRefresh(
  profiles: ProfileStore,
  supervisor: MihomoSupervisor,
  id: string,
  expectedActiveId: string | undefined,
  options: ApplyActiveRefreshOptions,
): Promise<boolean> {
  const running = supervisor.getState().status === 'running'
  const { content } = await profiles.compose(id)
  const reload = running ? await supervisor.prepareReload?.(content) : undefined
  const candidate = reload ? reload.payload : content
  if (candidate !== undefined) {
    const validation = await validateCandidateYaml(
      options.homeDir ?? tmpdir(),
      supervisor,
      candidate,
      '.refresh-',
    )
    if (!validation.valid) {
      throw new ProfileValidationError(
        validation.message || 'refreshed profile validation failed',
      )
    }
  }
  const applied = await profiles.setActiveIfCurrent(
    id,
    content,
    reload?.apply,
    expectedActiveId ?? null,
  )
  if (applied && !reload) await supervisor.restart()
  return applied
}
