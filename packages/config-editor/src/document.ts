import type { ConfigDocument, ConfigObject } from './types'
import { isMap, parseDocument } from 'yaml'
import { ConfigDocumentError } from './types'
import { validateDocument } from './validate'
import { hashConfigValue, isObject, ownValue, valuesEqual } from './values'

function parseYaml(yaml: string): ConfigObject {
  const doc = parseDocument(yaml, { prettyErrors: true, uniqueKeys: true })
  const errors = doc.errors.map((error) => error.message)
  if (errors.length) {
    throw new ConfigDocumentError('Invalid YAML configuration', errors)
  }
  if (!isMap(doc.contents)) {
    throw new ConfigDocumentError('Configuration root must be a mapping', [
      'Configuration root must be a mapping',
    ])
  }
  const value = doc.toJS({ mapAsMap: false }) as unknown
  if (!isObject(value)) {
    throw new ConfigDocumentError('Configuration root must be a mapping', [
      'Configuration root must be a mapping',
    ])
  }
  return value
}

export function openDocument(yaml: string): ConfigDocument {
  const normalizedYaml = yaml.trim() ? yaml : '{}\n'
  const data = parseYaml(normalizedYaml)
  return {
    data,
    yaml: normalizedYaml,
    revision: hashConfigValue(data),
    diagnostics: validateDocument(data),
  }
}

export function stringifyTouched(
  sourceYaml: string,
  data: ConfigObject,
  touched: Set<string>,
): string {
  if (touched.size === 0) return sourceYaml
  const doc = parseDocument(sourceYaml, {
    prettyErrors: true,
    uniqueKeys: true,
  })
  if (!isMap(doc.contents)) return sourceYaml
  for (const key of touched) {
    const value = ownValue(data, key)
    if (value === undefined) doc.delete(key)
    else doc.set(key, doc.createNode(value))
  }
  return String(doc)
}

/** Replace the JS view while preserving untouched top-level YAML nodes. */
export function replaceDocumentData(
  source: ConfigDocument | string,
  nextData: ConfigObject,
): ConfigDocument {
  const current = typeof source === 'string' ? openDocument(source) : source
  const touched = new Set<string>()
  const keys = new Set([...Object.keys(current.data), ...Object.keys(nextData)])
  for (const key of keys) {
    if (!valuesEqual(ownValue(current.data, key), ownValue(nextData, key)))
      touched.add(key)
  }
  return openDocument(stringifyTouched(current.yaml, nextData, touched))
}
