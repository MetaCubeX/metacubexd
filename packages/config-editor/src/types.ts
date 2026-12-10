export type ConfigValue =
  | null
  | boolean
  | number
  | string
  | ConfigValue[]
  | { [key: string]: ConfigValue }

export type ConfigObject = Record<string, ConfigValue>

export interface ConfigDiagnostic {
  path: Array<string | number>
  code:
    | 'duplicate-name'
    | 'missing-name'
    | 'missing-type'
    | 'missing-reference'
    | 'invalid-rule'
  message: string
  severity: 'error' | 'warning'
}

export interface ConfigDocument {
  data: ConfigObject
  yaml: string
  revision: string
  diagnostics: ConfigDiagnostic[]
}

export interface PatchTarget {
  path: string[]
  /** Field used as semantic identity for entries in an array. */
  key?: string
  /** Identity value for a named resource. */
  id?: string
}

export type ConfigPatchOperation =
  | {
      op: 'set'
      target: PatchTarget
      expectedHash: string
      value: ConfigValue
    }
  | {
      op: 'remove'
      target: PatchTarget
      expectedHash: string
    }
  | {
      op: 'upsert'
      target: Required<PatchTarget>
      expectedHash: string
      value: ConfigObject
    }
  | {
      op: 'delete'
      target: Required<PatchTarget>
      expectedHash: string
    }
  | {
      op: 'order'
      target: PatchTarget
      expectedHash: string
      previousIds: string[]
      ids: string[]
    }
  | {
      op: 'sequence-replace'
      target: PatchTarget & { id: string }
      expectedHash: string
      value: ConfigValue
    }
  | {
      op: 'sequence-delete'
      target: PatchTarget & { id: string }
      expectedHash: string
    }
  | {
      op: 'sequence-insert'
      target: PatchTarget & { id: string }
      expectedHash: string
      value: ConfigValue
      beforeId?: string
    }
  | {
      op: 'sequence-order'
      target: PatchTarget
      expectedHash: string
      previousIds: string[]
      ids: string[]
    }

export interface ConfigPatchV1 {
  version: 1
  baseRevision: string
  operations: ConfigPatchOperation[]
}

export interface ConfigPatchConflict {
  operation: ConfigPatchOperation
  path: Array<string | number>
  reason: 'changed' | 'missing' | 'duplicate' | 'invalid-target'
  current?: ConfigValue
}

export interface ApplyPatchResult {
  document: ConfigDocument
  conflicts: ConfigPatchConflict[]
  applied: number
}

export type ConfigResourceReferenceKind =
  | 'proxy-group-member'
  | 'rule-policy'
  | 'dialer-proxy'
  | 'provider-proxy'
  | 'listener-proxy'
  | 'tunnel-proxy'

export interface ConfigResourceReference {
  path: Array<string | number>
  kind: ConfigResourceReferenceKind
  name: string
}

export class ConfigDocumentError extends Error {
  constructor(
    message: string,
    readonly errors: string[],
  ) {
    super(message)
    this.name = 'ConfigDocumentError'
  }
}

export class ConfigPatchValidationError extends Error {
  constructor() {
    super('Invalid configuration patch')
    this.name = 'ConfigPatchValidationError'
  }
}

export const NAMED_ARRAYS: Record<string, string> = {
  proxies: 'name',
  'proxy-groups': 'name',
  listeners: 'name',
  tunnels: 'network',
}

export const NAMED_MAPS = new Set([
  'proxy-providers',
  'rule-providers',
  'sub-rules',
  'hosts',
])

export const schemaSections = [
  'general',
  'experimental',
  'profile',
  'iptables',
  'tls',
  'proxies',
  'proxy-providers',
  'proxy-groups',
  'listeners',
  'rule-providers',
  'sub-rules',
  'rules',
  'hosts',
  'ntp',
  'dns',
  'tun',
  'tuic-server',
  'authentication',
  'tunnels',
  'sniffer',
  'clash-for-android',
] as const
