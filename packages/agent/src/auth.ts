import { createHash, timingSafeEqual } from 'node:crypto'

/**
 * Parse an HTTP `Authorization: Bearer <token>` header case-insensitively with
 * flexible ASCII whitespace between the scheme and the token.
 */
export function parseBearer(header: string | undefined): string | undefined {
  if (!header) return undefined
  const value = header.trim()
  let separator = 0
  while (separator < value.length && !isWhitespace(value[separator]!)) {
    separator++
  }
  if (value.slice(0, separator).toLowerCase() !== 'bearer') return undefined

  let tokenStart = separator
  while (tokenStart < value.length && isWhitespace(value[tokenStart]!)) {
    tokenStart++
  }
  return tokenStart < value.length ? value.slice(tokenStart) : undefined
}

function isWhitespace(char: string): boolean {
  return char.trim() === ''
}

/** Constant-time string compare: SHA-256 digests have equal length so no early exit leaks the token. */
export function safeEqual(given: unknown, expected: string): boolean {
  if (typeof given !== 'string') return false
  const digest = (value: string) => createHash('sha256').update(value).digest()
  return timingSafeEqual(digest(given), digest(expected))
}

/**
 * Validate a Control API credential from either `Authorization: Bearer <token>`
 * or a `?token=<token>` query parameter (used by SSE EventSource).
 */
export function isControlTokenValid(
  authHeader: string | undefined,
  queryToken: unknown,
  expectedToken: string,
): boolean {
  const bearer = parseBearer(authHeader)
  if (bearer !== undefined && safeEqual(bearer, expectedToken)) return true
  if (typeof queryToken === 'string' && safeEqual(queryToken, expectedToken))
    return true
  return false
}
