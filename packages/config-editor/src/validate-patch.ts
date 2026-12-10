import type { ConfigPatchV1, ConfigValue } from './types'
import { ConfigPatchValidationError } from './types'
import { isObject } from './values'

const UNSAFE_PATH_SEGMENTS = new Set(['__proto__', 'prototype', 'constructor'])

function isConfigValue(value: unknown): value is ConfigValue {
  if (value === null || typeof value === 'boolean' || typeof value === 'string')
    return true
  if (typeof value === 'number') return Number.isFinite(value)
  if (Array.isArray(value)) return value.every(isConfigValue)
  return isObject(value) && Object.values(value).every(isConfigValue)
}

function isUniqueStringArray(value: unknown): value is string[] {
  if (!Array.isArray(value)) return false
  const seen = new Set<string>()
  for (const item of value) {
    if (typeof item !== 'string' || seen.has(item)) return false
    seen.add(item)
  }
  return true
}

/** Validate the complete untrusted patch before applying any operation. */
export function assertConfigPatch(
  patch: unknown,
): asserts patch is ConfigPatchV1 {
  function invalid(): never {
    throw new ConfigPatchValidationError()
  }
  if (
    !isObject(patch) ||
    patch.version !== 1 ||
    typeof patch.baseRevision !== 'string' ||
    !Array.isArray(patch.operations)
  )
    invalid()
  for (const operation of patch.operations) {
    if (
      !isObject(operation) ||
      !isObject(operation.target) ||
      typeof operation.expectedHash !== 'string'
    )
      invalid()
    const { target } = operation
    if (
      !Array.isArray(target.path) ||
      target.path.length === 0 ||
      !target.path.every(
        (part) =>
          typeof part === 'string' &&
          part.length > 0 &&
          !UNSAFE_PATH_SEGMENTS.has(part),
      )
    )
      invalid()
    if (
      target.key !== undefined &&
      (typeof target.key !== 'string' ||
        !target.key ||
        UNSAFE_PATH_SEGMENTS.has(target.key))
    )
      invalid()
    if (target.id !== undefined && typeof target.id !== 'string') invalid()

    switch (operation.op) {
      case 'set':
      case 'sequence-replace':
      case 'sequence-insert':
        if (
          !Object.hasOwn(operation, 'value') ||
          !isConfigValue(operation.value)
        )
          invalid()
        if (operation.op !== 'set' && typeof target.id !== 'string') invalid()
        if (
          operation.op === 'sequence-insert' &&
          operation.beforeId !== undefined &&
          typeof operation.beforeId !== 'string'
        )
          invalid()
        break
      case 'remove':
        break
      case 'upsert':
      case 'delete':
        if (typeof target.key !== 'string' || typeof target.id !== 'string')
          invalid()
        if (
          operation.op === 'upsert' &&
          (!isObject(operation.value) || !isConfigValue(operation.value))
        )
          invalid()
        break
      case 'order':
      case 'sequence-order':
        if (operation.op === 'order' && typeof target.key !== 'string')
          invalid()
        if (
          !isUniqueStringArray(operation.ids) ||
          !isUniqueStringArray(operation.previousIds)
        )
          invalid()
        break
      case 'sequence-delete':
        if (typeof target.id !== 'string') invalid()
        break
      default:
        invalid()
    }
  }
}
