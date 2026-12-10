import type {
  ConfigDiagnostic,
  ConfigObject,
  ConfigResourceReference,
  ConfigResourceReferenceKind,
  ConfigValue,
} from './types'
import { NAMED_ARRAYS } from './types'
import { isObject } from './values'

function resourceNames(data: ConfigObject): Set<string> {
  const names = new Set([
    'DIRECT',
    'REJECT',
    'REJECT-DROP',
    'REJECT-TINYGIF',
    'PASS',
    'COMPATIBLE',
    'GLOBAL',
  ])
  for (const section of ['proxies', 'proxy-groups'] as const) {
    const entries = data[section]
    if (!Array.isArray(entries)) continue
    for (const entry of entries) {
      if (isObject(entry) && typeof entry.name === 'string')
        names.add(entry.name)
    }
  }
  return names
}

function mapNames(data: ConfigObject, section: string): Set<string> {
  const value = data[section]
  return isObject(value) ? new Set(Object.keys(value)) : new Set()
}

/**
 * Split a Mihomo rule at top-level commas only. Logical rules contain nested
 * comma-separated expressions, and quoted payloads may contain commas too, so
 * a bare String.split(',') corrupts both their policy lookup and round-trips.
 */
export function splitRuleFields(rule: string): string[] {
  const fields: string[] = []
  let field = ''
  let depth = 0
  let quote: '"' | "'" | null = null
  let escaped = false

  for (const character of rule) {
    if (escaped) {
      field += character
      escaped = false
      continue
    }
    if (character === '\\') {
      field += character
      escaped = true
      continue
    }
    if (quote) {
      field += character
      if (character === quote) quote = null
      continue
    }
    if (character === '"' || character === "'") {
      quote = character
      field += character
      continue
    }
    if (character === '(' || character === '[' || character === '{') {
      depth++
      field += character
      continue
    }
    if (character === ')' || character === ']' || character === '}') {
      depth = Math.max(0, depth - 1)
      field += character
      continue
    }
    if (character === ',' && depth === 0) {
      fields.push(field.trim())
      field = ''
      continue
    }
    field += character
  }
  fields.push(field.trim())
  return fields
}

function rulePolicy(rule: string): string | undefined {
  const fields = splitRuleFields(rule)
  const type = fields[0]?.toUpperCase()
  if (type === 'MATCH') return fields[1]
  // SUB-RULE's final field is a sub-rule collection name, not a proxy policy.
  if (type === 'SUB-RULE') return undefined
  return fields[2]
}

function collectRuleReferences(
  rules: ConfigValue | undefined,
  path: Array<string | number>,
): ConfigResourceReference[] {
  if (!Array.isArray(rules)) return []
  return rules.flatMap((rule, index) => {
    if (typeof rule !== 'string') return []
    const policy = rulePolicy(rule)
    return policy
      ? [{ path: [...path, index], kind: 'rule-policy' as const, name: policy }]
      : []
  })
}

function collectKeyReferences(
  value: ConfigValue | undefined,
  path: Array<string | number>,
  key: string,
  kind: ConfigResourceReferenceKind,
): ConfigResourceReference[] {
  if (Array.isArray(value)) {
    return value.flatMap((item, index) =>
      collectKeyReferences(item, [...path, index], key, kind),
    )
  }
  if (!isObject(value)) return []

  const references: ConfigResourceReference[] = []
  for (const [field, child] of Object.entries(value)) {
    const childPath = [...path, field]
    if (field === key && typeof child === 'string') {
      references.push({ path: childPath, kind, name: child })
    }
    references.push(...collectKeyReferences(child, childPath, key, kind))
  }
  return references
}

/** Return every named proxy/proxy-group reference in a config document. */
export function listResourceReferences(
  data: ConfigObject,
): ConfigResourceReference[] {
  const references: ConfigResourceReference[] = []
  const groups = data['proxy-groups']
  if (Array.isArray(groups)) {
    groups.forEach((group, groupIndex) => {
      if (!isObject(group) || !Array.isArray(group.proxies)) return
      group.proxies.forEach((name, memberIndex) => {
        if (typeof name !== 'string') return
        references.push({
          path: ['proxy-groups', groupIndex, 'proxies', memberIndex],
          kind: 'proxy-group-member',
          name,
        })
      })
    })
  }

  references.push(...collectRuleReferences(data.rules, ['rules']))
  const subRules = data['sub-rules']
  if (isObject(subRules)) {
    for (const [name, rules] of Object.entries(subRules)) {
      references.push(...collectRuleReferences(rules, ['sub-rules', name]))
    }
  }

  // dialer-proxy has the same named-resource meaning wherever Mihomo accepts
  // it (nodes, providers, overrides and NTP), so scan it across the document.
  references.push(
    ...collectKeyReferences(data, [], 'dialer-proxy', 'dialer-proxy'),
  )
  for (const section of ['proxy-providers', 'rule-providers'] as const) {
    references.push(
      ...collectKeyReferences(
        data[section],
        [section],
        'proxy',
        'provider-proxy',
      ),
    )
  }
  references.push(
    ...collectKeyReferences(
      data.listeners,
      ['listeners'],
      'proxy',
      'listener-proxy',
    ),
    ...collectKeyReferences(data.tunnels, ['tunnels'], 'proxy', 'tunnel-proxy'),
  )
  return references
}

export function findResourceReferences(
  data: ConfigObject,
  name: string,
): ConfigResourceReference[] {
  return listResourceReferences(data).filter(
    (reference) => reference.name === name,
  )
}

function validateNamedSections(
  data: ConfigObject,
  proxyProviders: Set<string>,
  diagnostics: ConfigDiagnostic[],
): void {
  for (const [section, identity] of Object.entries(NAMED_ARRAYS)) {
    const entries = data[section]
    if (!Array.isArray(entries)) continue
    const seen = new Set<string>()
    entries.forEach((entry, index) => {
      if (
        !isObject(entry) ||
        typeof entry[identity] !== 'string' ||
        !entry[identity]
      ) {
        diagnostics.push({
          path: [section, index, identity],
          code: 'missing-name',
          message: `${section} entry requires ${identity}`,
          severity: 'error',
        })
        return
      }
      const id = String(entry[identity])
      if (seen.has(id)) {
        diagnostics.push({
          path: [section, index, identity],
          code: 'duplicate-name',
          message: `Duplicate ${section} identity: ${id}`,
          severity: 'error',
        })
      }
      seen.add(id)
      if (
        ['proxies', 'proxy-groups', 'listeners'].includes(section) &&
        typeof entry.type !== 'string'
      ) {
        diagnostics.push({
          path: [section, index, 'type'],
          code: 'missing-type',
          message: `${section} entry requires type`,
          severity: 'error',
        })
      }
      if (section === 'proxy-groups' && Array.isArray(entry.use)) {
        entry.use.forEach((reference, refIndex) => {
          if (typeof reference === 'string' && !proxyProviders.has(reference)) {
            diagnostics.push({
              path: [section, index, 'use', refIndex],
              code: 'missing-reference',
              message: `Unknown proxy provider: ${reference}`,
              severity: 'error',
            })
          }
        })
      }
    })
  }
}

function validateRuleCollections(
  data: ConfigObject,
  ruleProviders: Set<string>,
  diagnostics: ConfigDiagnostic[],
): void {
  const ruleCollections: Array<{
    path: Array<string | number>
    rules: ConfigValue | undefined
  }> = [{ path: ['rules'], rules: data.rules }]
  const subRules = data['sub-rules']
  if (isObject(subRules)) {
    for (const [name, rules] of Object.entries(subRules)) {
      ruleCollections.push({ path: ['sub-rules', name], rules })
    }
  }
  for (const collection of ruleCollections) {
    if (!Array.isArray(collection.rules)) continue
    collection.rules.forEach((rule, index) => {
      if (typeof rule !== 'string' || !rule.includes(',')) {
        diagnostics.push({
          path: [...collection.path, index],
          code: 'invalid-rule',
          message: 'Rule must be a comma-separated string',
          severity: 'error',
        })
        return
      }
      const parts = splitRuleFields(rule)
      const ruleType = parts[0]?.toUpperCase()
      if (ruleType === 'RULE-SET' && parts[1] && !ruleProviders.has(parts[1])) {
        diagnostics.push({
          path: [...collection.path, index],
          code: 'missing-reference',
          message: `Unknown rule provider: ${parts[1]}`,
          severity: 'error',
        })
      }
      if (
        ruleType === 'SUB-RULE' &&
        parts[2] &&
        (!isObject(subRules) || !Object.hasOwn(subRules, parts[2]))
      ) {
        diagnostics.push({
          path: [...collection.path, index],
          code: 'missing-reference',
          message: `Unknown sub-rule: ${parts[2]}`,
          severity: 'error',
        })
      }
    })
  }
}

export function validateDocument(data: ConfigObject): ConfigDiagnostic[] {
  const diagnostics: ConfigDiagnostic[] = []
  const names = resourceNames(data)
  const proxyProviders = mapNames(data, 'proxy-providers')
  const ruleProviders = mapNames(data, 'rule-providers')

  validateNamedSections(data, proxyProviders, diagnostics)

  for (const reference of listResourceReferences(data)) {
    if (names.has(reference.name)) continue
    diagnostics.push({
      path: reference.path,
      code: 'missing-reference',
      message: `Unknown proxy or group: ${reference.name}`,
      // Composite rules are parsed at top-level only. Keep their policy
      // diagnostics advisory and let Mihomo's validator remain authoritative.
      severity: reference.kind === 'rule-policy' ? 'warning' : 'error',
    })
  }

  validateRuleCollections(data, ruleProviders, diagnostics)
  return diagnostics
}
