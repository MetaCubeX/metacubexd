import type { H3Event } from 'h3'
import { ConfigPatchValidationError } from '@metacubexd/config-editor'
import {
  createError,
  defineEventHandler,
  readBody,
  setResponseStatus,
} from 'h3'
import { ConfigPatchConflictError, isPlainObject } from '../merge'
import {
  ProfileEditorConflictError,
  ProfileEditorValidationError,
} from '../profile-editor'
import {
  ProfileInvalidOperationError,
  ProfileNotFoundError,
  SubscriptionFetchError,
} from '../profiles'
import { TunPreconditionError } from '../tun'
import { ProfileValidationError } from '../validate-candidate'

export const CONTROL_PREFIX = '/api/control'

export function badRequest(message: string): Error {
  return createError({
    statusCode: 400,
    statusMessage: message,
    data: { error: message },
  })
}

export async function readObjectBody(
  event: H3Event,
): Promise<Record<string, unknown>> {
  let body: unknown
  try {
    body = await readBody(event)
  } catch {
    throw badRequest('invalid request body')
  }
  if (!isPlainObject(body)) {
    throw badRequest('request body must be a JSON object')
  }
  return body
}

export function requireStringField(
  body: Record<string, unknown>,
  field: string,
  options: { allowEmpty?: boolean } = {},
): string {
  const value = body[field]
  if (typeof value !== 'string') {
    throw badRequest(`${field} must be a string`)
  }
  if (!options.allowEmpty && value.length === 0) {
    throw badRequest(`${field} is required`)
  }
  return value
}

export function optionalStringField(
  body: Record<string, unknown>,
  field: string,
): string | undefined {
  const value = body[field]
  if (value === undefined) return undefined
  if (typeof value !== 'string') {
    throw badRequest(`${field} must be a string`)
  }
  return value
}

export function optionalBooleanField(
  body: Record<string, unknown>,
  field: string,
): boolean | undefined {
  const value = body[field]
  if (value === undefined) return undefined
  if (typeof value !== 'boolean') {
    throw badRequest(`${field} must be a boolean`)
  }
  return value
}

export function optionalNumberField(
  body: Record<string, unknown>,
  field: string,
): number | undefined {
  const value = body[field]
  if (value === undefined) return undefined
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw badRequest(`${field} must be a finite number`)
  }
  return value
}

export function unavailableHandler(capability: string) {
  return defineEventHandler((event) => {
    setResponseStatus(event, 404)
    return { error: `${capability} unavailable` }
  })
}

export async function withControlErrors<T>(
  action: () => Promise<T>,
): Promise<T> {
  try {
    return await action()
  } catch (error) {
    if (error instanceof SubscriptionFetchError) {
      const message = `Subscription provider returned HTTP ${error.upstreamStatus}`
      throw createError({
        statusCode: error.upstreamStatus,
        statusMessage: message,
        data: { error: message, upstreamStatus: error.upstreamStatus },
      })
    }
    if (error instanceof ProfileValidationError) {
      throw createError({
        statusCode: 400,
        statusMessage: 'profile validation failed',
        data: { error: error.message },
      })
    }
    if (error instanceof ProfileNotFoundError) {
      throw createError({
        statusCode: 404,
        statusMessage: error.message,
        data: { error: error.message },
      })
    }
    if (error instanceof ProfileInvalidOperationError) {
      throw createError({
        statusCode: 400,
        statusMessage: error.message,
        data: { error: error.message },
      })
    }
    if (error instanceof ConfigPatchValidationError) {
      throw createError({
        statusCode: 400,
        statusMessage: 'invalid visual editor patch',
      })
    }
    if (
      error instanceof ConfigPatchConflictError ||
      error instanceof ProfileEditorConflictError
    ) {
      throw createError({
        statusCode: 409,
        statusMessage: 'profile editor conflict',
        data: { error: error.message, conflicts: error.conflicts },
      })
    }
    if (error instanceof ProfileEditorValidationError) {
      throw createError({
        statusCode: 400,
        statusMessage: 'profile editor validation failed',
        data: {
          error: error.message,
          diagnostics: error.diagnostics,
          validatorMessage: error.validatorMessage,
        },
      })
    }
    if (error instanceof TunPreconditionError) {
      throw createError({
        statusCode: error.statusCode,
        statusMessage: error.message,
        data: { error: error.message },
      })
    }
    throw error
  }
}
