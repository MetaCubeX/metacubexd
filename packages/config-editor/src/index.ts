export { applyPatch } from './apply'
export { diffDocument } from './diff'
export { openDocument, replaceDocumentData } from './document'
export {
  ConfigDocumentError,
  ConfigPatchValidationError,
  schemaSections,
} from './types'
export type {
  ApplyPatchResult,
  ConfigDiagnostic,
  ConfigDocument,
  ConfigObject,
  ConfigPatchConflict,
  ConfigPatchOperation,
  ConfigPatchV1,
  ConfigResourceReference,
  ConfigResourceReferenceKind,
  ConfigValue,
  PatchTarget,
} from './types'
export {
  findResourceReferences,
  listResourceReferences,
  splitRuleFields,
  validateDocument,
} from './validate'
export { assertConfigPatch } from './validate-patch'
export { hashConfigValue } from './values'
