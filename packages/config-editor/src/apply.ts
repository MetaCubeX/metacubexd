import type {
  ApplyPatchResult,
  ConfigDocument,
  ConfigObject,
  ConfigPatchConflict,
  ConfigPatchOperation,
  ConfigPatchV1,
  ConfigValue,
} from './types'
import { openDocument, stringifyTouched } from './document'
import { assertConfigPatch } from './validate-patch'
import {
  clone,
  ensureParent,
  getAtPath,
  hashConfigValue,
  inspectParent,
  isObject,
  ownValue,
  sequenceEntries,
  setOwn,
} from './values'

function conflict(
  operation: ConfigPatchOperation,
  reason: ConfigPatchConflict['reason'],
  current?: ConfigValue,
): ConfigPatchConflict {
  return { operation, path: operation.target.path, reason, current }
}

function applyNamedOperation(
  root: ConfigObject,
  operation: Extract<ConfigPatchOperation, { op: 'upsert' | 'delete' }>,
): ConfigPatchConflict | undefined {
  const collection = getAtPath(root, operation.target.path)
  if (!Array.isArray(collection)) {
    if (
      collection === undefined &&
      operation.op === 'upsert' &&
      operation.expectedHash === hashConfigValue(undefined)
    ) {
      const parentCheck = inspectParent(root, operation.target.path)
      if (parentCheck.status === 'invalid')
        return conflict(operation, 'invalid-target', collection)
      const parent = ensureParent(root, operation.target.path)
      const field = operation.target.path.at(-1)
      if (!parent || !field) return conflict(operation, 'invalid-target')
      setOwn(parent, field, [clone(operation.value)])
      return
    }
    return conflict(operation, 'invalid-target', collection)
  }
  const matches = collection
    .map((value, index) => ({ value, index }))
    .filter(
      ({ value }) =>
        isObject(value) &&
        String(ownValue(value, operation.target.key)) === operation.target.id,
    )
  if (matches.length > 1) return conflict(operation, 'duplicate')
  const match = matches[0]
  if (!match) {
    if (
      operation.op === 'upsert' &&
      operation.expectedHash === hashConfigValue(undefined)
    ) {
      collection.push(clone(operation.value))
      return
    }
    return conflict(operation, 'missing')
  }
  if (hashConfigValue(match.value) !== operation.expectedHash) {
    return conflict(operation, 'changed', match.value)
  }
  if (operation.op === 'delete') collection.splice(match.index, 1)
  else collection[match.index] = clone(operation.value)
}

function applyOrderOperation(
  root: ConfigObject,
  operation: Extract<ConfigPatchOperation, { op: 'order' }>,
): ConfigPatchConflict | undefined {
  const collection = getAtPath(root, operation.target.path)
  if (!Array.isArray(collection) || !operation.target.key) {
    return conflict(operation, 'invalid-target', collection)
  }
  const keyed = new Map<string, ConfigValue>()
  for (const value of collection) {
    if (
      !isObject(value) ||
      typeof ownValue(value, operation.target.key) !== 'string'
    ) {
      return conflict(operation, 'invalid-target', collection)
    }
    const id = String(value[operation.target.key])
    if (keyed.has(id)) return conflict(operation, 'duplicate')
    keyed.set(id, value)
  }
  const currentOrder = [...keyed.keys()].filter((id) =>
    operation.previousIds.includes(id),
  )
  if (operation.previousIds.some((id) => !keyed.has(id))) {
    return conflict(operation, 'missing', currentOrder)
  }
  // Unknown resources added by a refreshed Remote Profile remain at the end.
  if (hashConfigValue(currentOrder) !== operation.expectedHash) {
    return conflict(operation, 'changed', currentOrder)
  }
  const ordered = operation.ids
    .map((id) => keyed.get(id))
    .filter((v) => v !== undefined)
  const unknown = collection.filter((value) => {
    const id = String((value as ConfigObject)[operation.target.key!])
    return !operation.ids.includes(id)
  })
  collection.splice(0, collection.length, ...ordered, ...unknown)
}

function applySequenceOperation(
  root: ConfigObject,
  operation: Extract<
    ConfigPatchOperation,
    {
      op:
        | 'sequence-replace'
        | 'sequence-delete'
        | 'sequence-insert'
        | 'sequence-order'
    }
  >,
): ConfigPatchConflict | undefined {
  const collection = getAtPath(root, operation.target.path)
  if (!Array.isArray(collection)) {
    return conflict(operation, 'invalid-target', collection)
  }
  const entries = sequenceEntries(collection)
  if (operation.op === 'sequence-order') {
    const byId = new Map(entries.map((entry) => [entry.id, entry.value]))
    if (operation.previousIds.some((id) => !byId.has(id))) {
      return conflict(
        operation,
        'missing',
        entries.map((entry) => entry.id),
      )
    }
    const currentOrder = entries
      .map((entry) => entry.id)
      .filter((id) => operation.previousIds.includes(id))
    if (hashConfigValue(currentOrder) !== operation.expectedHash) {
      return conflict(operation, 'changed', currentOrder)
    }
    const ordered = operation.ids
      .map((id) => byId.get(id))
      .filter((value) => value !== undefined)
    const unknown = entries
      .filter((entry) => !operation.ids.includes(entry.id))
      .map((entry) => entry.value)
    collection.splice(0, collection.length, ...ordered, ...unknown)
    return
  }

  const index = entries.findIndex((entry) => entry.id === operation.target.id)
  if (operation.op === 'sequence-insert') {
    if (index >= 0) return conflict(operation, 'duplicate', collection[index])
    let targetIndex = collection.length
    if (operation.beforeId) {
      targetIndex = entries.findIndex(
        (entry) => entry.id === operation.beforeId,
      )
      if (targetIndex < 0) return conflict(operation, 'missing')
    }
    collection.splice(targetIndex, 0, clone(operation.value))
    return
  }
  if (index < 0) return conflict(operation, 'missing')
  if (entries[index]!.hash !== operation.expectedHash) {
    return conflict(operation, 'changed', collection[index])
  }
  if (operation.op === 'sequence-delete') collection.splice(index, 1)
  else collection[index] = clone(operation.value)
}

function isSequenceOperation(
  operation: ConfigPatchOperation,
): operation is Extract<
  ConfigPatchOperation,
  {
    op:
      | 'sequence-replace'
      | 'sequence-delete'
      | 'sequence-insert'
      | 'sequence-order'
  }
> {
  return operation.op.startsWith('sequence-')
}

function applyPathOperation(
  root: ConfigObject,
  operation: Extract<ConfigPatchOperation, { op: 'set' | 'remove' }>,
): ConfigPatchConflict | undefined {
  const field = operation.target.path.at(-1)
  if (!field) return conflict(operation, 'invalid-target')

  const parentState = inspectParent(root, operation.target.path)
  if (parentState.status === 'invalid') {
    return conflict(operation, 'invalid-target')
  }

  const currentValue = getAtPath(root, operation.target.path)
  if (hashConfigValue(currentValue) !== operation.expectedHash) {
    return conflict(operation, 'changed', currentValue)
  }

  if (operation.op === 'remove') {
    if (parentState.status === 'found') {
      delete parentState.parent[field]
    }
    return
  }

  const parent =
    parentState.status === 'found'
      ? parentState.parent
      : ensureParent(root, operation.target.path)
  if (!parent) return conflict(operation, 'invalid-target')
  setOwn(parent, field, clone(operation.value))
}

export function applyPatch(
  current: ConfigDocument | string,
  patch: ConfigPatchV1,
): ApplyPatchResult {
  assertConfigPatch(patch)
  const source = typeof current === 'string' ? openDocument(current) : current
  const data = clone(source.data)
  const conflicts: ConfigPatchConflict[] = []
  const touched = new Set<string>()
  let applied = 0

  for (const operation of patch.operations) {
    let opConflict: ConfigPatchConflict | undefined
    if (operation.op === 'upsert' || operation.op === 'delete') {
      opConflict = applyNamedOperation(data, operation)
    } else if (operation.op === 'order') {
      opConflict = applyOrderOperation(data, operation)
    } else if (isSequenceOperation(operation)) {
      opConflict = applySequenceOperation(data, operation)
    } else {
      opConflict = applyPathOperation(data, operation)
    }
    if (opConflict) {
      conflicts.push(opConflict)
    } else {
      const top = operation.target.path[0]
      if (top) touched.add(top)
      applied++
    }
  }

  const yaml = stringifyTouched(source.yaml, data, touched)
  return { document: openDocument(yaml), conflicts, applied }
}
