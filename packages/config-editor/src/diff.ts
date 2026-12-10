import type {
  ConfigDocument,
  ConfigObject,
  ConfigPatchOperation,
  ConfigPatchV1,
  ConfigValue,
} from './types'
import { openDocument } from './document'
import { NAMED_ARRAYS, NAMED_MAPS } from './types'
import {
  clone,
  hashConfigValue,
  isObject,
  ownValue,
  sequenceEntries,
  valuesEqual,
} from './values'

function namedArrayDiff(
  section: string,
  key: string,
  before: ConfigValue[],
  after: ConfigValue[],
): ConfigPatchOperation[] | null {
  const beforeById = new Map<string, ConfigObject>()
  const afterById = new Map<string, ConfigObject>()
  for (const value of before) {
    if (!isObject(value) || typeof value[key] !== 'string') return null
    const id = String(value[key])
    if (beforeById.has(id)) return null
    beforeById.set(id, value)
  }
  for (const value of after) {
    if (!isObject(value) || typeof value[key] !== 'string') return null
    const id = String(value[key])
    if (afterById.has(id)) return null
    afterById.set(id, value)
  }

  const operations: ConfigPatchOperation[] = []
  for (const [id, previous] of beforeById) {
    const next = afterById.get(id)
    if (!next) {
      operations.push({
        op: 'delete',
        target: { path: [section], key, id },
        expectedHash: hashConfigValue(previous),
      })
    } else if (!valuesEqual(previous, next)) {
      operations.push({
        op: 'upsert',
        target: { path: [section], key, id },
        expectedHash: hashConfigValue(previous),
        value: clone(next),
      })
    }
  }
  for (const [id, next] of afterById) {
    if (beforeById.has(id)) continue
    operations.push({
      op: 'upsert',
      target: { path: [section], key, id },
      expectedHash: hashConfigValue(undefined),
      value: clone(next),
    })
  }

  const beforeOrder = before.map((value) =>
    String((value as ConfigObject)[key]),
  )
  const afterOrder = after.map((value) => String((value as ConfigObject)[key]))
  if (!valuesEqual(beforeOrder, afterOrder)) {
    operations.push({
      op: 'order',
      target: { path: [section], key },
      expectedHash: hashConfigValue(
        beforeOrder.filter((id) => afterById.has(id)),
      ),
      previousIds: beforeOrder.filter((id) => afterById.has(id)),
      ids: afterOrder,
    })
  }
  return operations
}

function namedMapDiff(
  section: string,
  before: ConfigObject,
  after: ConfigObject,
): ConfigPatchOperation[] {
  const operations: ConfigPatchOperation[] = []
  for (const [id, previous] of Object.entries(before)) {
    const next = ownValue(after, id)
    if (next === undefined) {
      operations.push({
        op: 'remove',
        target: { path: [section, id] },
        expectedHash: hashConfigValue(previous),
      })
    } else if (!valuesEqual(previous, next)) {
      operations.push({
        op: 'set',
        target: { path: [section, id] },
        expectedHash: hashConfigValue(previous),
        value: clone(next),
      })
    }
  }
  for (const [id, next] of Object.entries(after)) {
    if (ownValue(before, id) !== undefined) continue
    operations.push({
      op: 'set',
      target: { path: [section, id] },
      expectedHash: hashConfigValue(undefined),
      value: clone(next),
    })
  }
  return operations
}

function sequenceDiff(
  section: string,
  before: ConfigValue[],
  after: ConfigValue[],
): ConfigPatchOperation[] {
  const previous = sequenceEntries(before)
  const next = sequenceEntries(after)
  const previousById = new Map(previous.map((entry) => [entry.id, entry]))
  const nextById = new Map(next.map((entry) => [entry.id, entry]))
  const operations: ConfigPatchOperation[] = []
  const consumedPrevious = new Set<string>()
  const consumedNext = new Set<string>()

  // An in-place edit is represented as replace rather than delete+insert.
  for (let index = 0; index < Math.min(previous.length, next.length); index++) {
    const oldEntry = previous[index]!
    const newEntry = next[index]!
    if (oldEntry.id === newEntry.id) continue
    if (!nextById.has(oldEntry.id) && !previousById.has(newEntry.id)) {
      operations.push({
        op: 'sequence-replace',
        target: { path: [section], id: oldEntry.id },
        expectedHash: oldEntry.hash,
        value: clone(newEntry.value),
      })
      consumedPrevious.add(oldEntry.id)
      consumedNext.add(newEntry.id)
    }
  }

  for (const entry of previous) {
    if (consumedPrevious.has(entry.id) || nextById.has(entry.id)) continue
    operations.push({
      op: 'sequence-delete',
      target: { path: [section], id: entry.id },
      expectedHash: entry.hash,
    })
  }
  for (let index = 0; index < next.length; index++) {
    const entry = next[index]!
    if (consumedNext.has(entry.id) || previousById.has(entry.id)) continue
    const beforeId = next
      .slice(index + 1)
      .find((candidate) => previousById.has(candidate.id))?.id
    operations.push({
      op: 'sequence-insert',
      target: { path: [section], id: entry.id },
      expectedHash: hashConfigValue(undefined),
      value: clone(entry.value),
      ...(beforeId ? { beforeId } : {}),
    })
  }

  const retainedPrevious = previous
    .filter(
      (entry) => nextById.has(entry.id) && !consumedPrevious.has(entry.id),
    )
    .map((entry) => entry.id)
  const retainedNext = next
    .filter(
      (entry) => previousById.has(entry.id) && !consumedNext.has(entry.id),
    )
    .map((entry) => entry.id)
  if (!valuesEqual(retainedPrevious, retainedNext)) {
    operations.push({
      op: 'sequence-order',
      target: { path: [section] },
      expectedHash: hashConfigValue(retainedPrevious),
      previousIds: retainedPrevious,
      ids: retainedNext,
    })
  }
  return operations
}

export function diffDocument(
  base: ConfigDocument | string,
  draft: ConfigDocument | string,
): ConfigPatchV1 {
  const before = typeof base === 'string' ? openDocument(base) : base
  const after = typeof draft === 'string' ? openDocument(draft) : draft
  const operations: ConfigPatchOperation[] = []
  const keys = new Set([
    ...Object.keys(before.data),
    ...Object.keys(after.data),
  ])

  for (const key of keys) {
    const previous = ownValue(before.data, key)
    const next = ownValue(after.data, key)
    if (valuesEqual(previous, next)) continue
    const semanticKey = Object.hasOwn(NAMED_ARRAYS, key)
      ? NAMED_ARRAYS[key]
      : undefined
    if (semanticKey && Array.isArray(previous) && Array.isArray(next)) {
      const semantic = namedArrayDiff(key, semanticKey, previous, next)
      if (semantic) {
        operations.push(...semantic)
        continue
      }
    }
    if (NAMED_MAPS.has(key) && isObject(previous) && isObject(next)) {
      operations.push(...namedMapDiff(key, previous, next))
      continue
    }
    if (key === 'rules' && Array.isArray(previous) && Array.isArray(next)) {
      operations.push(...sequenceDiff(key, previous, next))
      continue
    }
    if (next === undefined) {
      operations.push({
        op: 'remove',
        target: { path: [key] },
        expectedHash: hashConfigValue(previous),
      })
    } else {
      operations.push({
        op: 'set',
        target: { path: [key] },
        expectedHash: hashConfigValue(previous),
        value: clone(next),
      })
    }
  }

  return { version: 1, baseRevision: before.revision, operations }
}
