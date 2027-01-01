import type { MihomoSupervisor } from './types'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export class ProfileValidationError extends Error {}

/**
 * Materialize candidate YAML inside an isolated temporary directory with
 * owner-only permissions (`0o600`), run `supervisor.validate`, and always clean
 * up the directory afterwards. Prevents concurrent validations from colliding
 * or leaving credential-bearing profile YAML readable by other local users.
 */
export async function validateCandidateYaml(
  homeDir: string,
  supervisor: Pick<MihomoSupervisor, 'validate'>,
  content: string,
  prefix = '.validate-',
): Promise<{ valid: boolean; message: string }> {
  const directory = await mkdtemp(join(homeDir, prefix))
  try {
    const candidate = join(directory, 'candidate.yaml')
    await writeFile(candidate, content, { mode: 0o600 })
    return await supervisor.validate(candidate)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}
