import type { Socket } from 'node:net'
import type {
  HelperOkResponse,
  HelperRequest,
  HelperRequestType,
  HelperResponse,
} from './protocol'
import type { HelperKernelStartOptions } from './server'
import { connect } from 'node:net'
import {
  encodeMessage,
  HELPER_PROTOCOL_VERSION,
  parseMessages,
} from './protocol'

/** How long (ms) to wait for a single response before rejecting. */
const DEFAULT_TIMEOUT_MS = 10_000

/**
 * How long (ms) close() waits for the socket's natural 'close' before forcing
 * it down with destroy().
 */
const DEFAULT_CLOSE_TIMEOUT_MS = 3_000

const MAX_BUFFER_BYTES = 1024 * 1024

export interface CreateHelperClientOptions {
  socketPath: string
  /** Per-install shared secret stamped onto every request. */
  secret: string
  /** Per-request response timeout in ms (defaults to 10s). */
  timeoutMs?: number
  /** How long close() waits for the socket's natural 'close' before forcing it down. */
  closeTimeoutMs?: number
  /** Fired once when the connection drops unexpectedly (not on deliberate close()). */
  onDisconnect?: (err?: Error) => void
}

/** A type-narrowed `startKernel` response (carries the running state). */
export type HelperStartKernelResponse = HelperOkResponse & {
  type: 'startKernel'
  running: boolean
}

/** A type-narrowed `status` response (carries the running state). */
export type HelperStatusResponse = HelperOkResponse & {
  type: 'status'
  running: boolean
}

export interface HelperClient {
  ping: () => Promise<HelperResponse>
  getVersion: () => Promise<HelperResponse>
  startKernel: (
    opts: HelperKernelStartOptions,
  ) => Promise<HelperStartKernelResponse>
  stopKernel: () => Promise<HelperResponse>
  status: (inspectListeners?: boolean) => Promise<HelperStatusResponse>
  close: () => Promise<void>
}

class HelperRequestError extends Error {
  constructor(
    message: string,
    public readonly responseType: HelperRequestType,
  ) {
    super(message)
    this.name = 'HelperRequestError'
  }
}

export class HelperVersionMismatchError extends Error {
  constructor(
    public readonly helperVersion: string,
    public readonly clientVersion: string,
  ) {
    super(
      `helper: protocol version mismatch (helper ${helperVersion}, client ${clientVersion})`,
    )
    this.name = 'HelperVersionMismatchError'
  }
}

export function createHelperClient(
  opts: CreateHelperClientOptions,
): HelperClient {
  const { socketPath, secret, onDisconnect } = opts
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const closeTimeoutMs = opts.closeTimeoutMs ?? DEFAULT_CLOSE_TIMEOUT_MS

  interface Pending {
    expectedType: HelperRequestType
    resolve: (res: HelperResponse) => void
    reject: (err: Error) => void
    timer: ReturnType<typeof setTimeout>
  }
  const pending: Pending[] = []
  let buffer = ''
  let fatal: Error | undefined
  let closing = false
  let disconnected = false

  function reportDisconnect(err?: Error): void {
    if (closing || disconnected) return
    disconnected = true
    onDisconnect?.(err)
  }

  /** Reject every in-flight request when the connection is lost or corrupted. */
  function failAll(err: Error): void {
    if (!fatal) fatal = err
    while (pending.length > 0) {
      const next = pending.shift()
      if (!next) break
      clearTimeout(next.timer)
      next.reject(err)
    }
  }

  const socket: Socket = connect(socketPath)
  socket.setEncoding('utf8')

  socket.on('data', (chunk: string) => {
    if (buffer.length + chunk.length > MAX_BUFFER_BYTES) {
      const err = new Error('helper: response frame exceeded size limit')
      failAll(err)
      socket.destroy()
      return
    }
    buffer += chunk
    let parsed: ReturnType<typeof parseMessages<HelperResponse>>
    try {
      parsed = parseMessages<HelperResponse>(buffer)
    } catch {
      const err = new Error('helper: received malformed response frame')
      failAll(err)
      socket.destroy()
      return
    }
    const { messages, rest } = parsed
    buffer = rest
    for (const res of messages) {
      if (!res || typeof res !== 'object' || typeof res.type !== 'string') {
        const err = new Error('helper: invalid response object')
        failAll(err)
        socket.destroy()
        return
      }
      const next = pending.shift()
      if (!next) continue
      clearTimeout(next.timer)
      if (res.ok) {
        if (res.type !== next.expectedType) {
          const err = new Error(
            `helper: mismatched response type "${res.type}" (expected "${next.expectedType}")`,
          )
          next.reject(err)
          failAll(err)
          socket.destroy()
          return
        }
        next.resolve(res)
      } else if (
        res.type === 'getVersion' &&
        res.version !== HELPER_PROTOCOL_VERSION &&
        typeof res.error === 'string' &&
        res.error.startsWith('helper: protocol version mismatch')
      ) {
        next.reject(
          new HelperVersionMismatchError(res.version, HELPER_PROTOCOL_VERSION),
        )
      } else {
        next.reject(
          new HelperRequestError(
            (res as { error?: string }).error ?? 'helper: request failed',
            res.type,
          ),
        )
      }
    }
  })

  socket.on('error', (err: Error) => {
    failAll(err)
    reportDisconnect(err)
  })
  socket.on('close', () => {
    failAll(fatal ?? new Error('helper: connection closed'))
    reportDisconnect(fatal)
  })

  function request(
    payload: Omit<HelperRequest, 'secret' | 'version'>,
  ): Promise<HelperResponse> {
    if (fatal) return Promise.reject(fatal)

    return new Promise<HelperResponse>((resolve, reject) => {
      const timer = setTimeout(() => {
        const err = new Error(
          `helper: request "${payload.type}" timed out after ${timeoutMs}ms`,
        )
        // A timed-out FIFO stream can no longer safely correlate later frames;
        // fail pending requests and close the socket to prevent desync.
        failAll(err)
        socket.destroy()
      }, timeoutMs)

      pending.push({ expectedType: payload.type, resolve, reject, timer })

      const frame = encodeMessage({
        ...payload,
        secret,
        version: HELPER_PROTOCOL_VERSION,
      } as HelperRequest)
      socket.write(frame)
    })
  }

  return {
    ping() {
      return request({ type: 'ping' })
    },
    async getVersion() {
      const res = await request({ type: 'getVersion' })
      if (res.version !== HELPER_PROTOCOL_VERSION) {
        throw new HelperVersionMismatchError(
          res.version,
          HELPER_PROTOCOL_VERSION,
        )
      }
      return res
    },
    async startKernel(startOpts: HelperKernelStartOptions) {
      const res = await request({ type: 'startKernel', ...startOpts })
      if (
        !res.ok ||
        res.type !== 'startKernel' ||
        typeof res.running !== 'boolean'
      ) {
        throw new Error('helper: invalid startKernel response')
      }
      return res as HelperStartKernelResponse
    },
    stopKernel() {
      return request({ type: 'stopKernel' })
    },
    async status(inspectListeners = false) {
      const res = await request({
        type: 'status',
        ...(inspectListeners ? { inspectListeners } : {}),
      })
      if (
        !res.ok ||
        res.type !== 'status' ||
        typeof res.running !== 'boolean'
      ) {
        throw new Error('helper: invalid status response')
      }
      return res as HelperStatusResponse
    },
    close() {
      closing = true
      return new Promise<void>((resolve) => {
        if (socket.destroyed) {
          resolve()
          return
        }
        let settled = false
        const done = (): void => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          resolve()
        }
        const timer = setTimeout(() => {
          socket.destroy()
          done()
        }, closeTimeoutMs)
        timer.unref?.()
        socket.once('close', done)
        socket.once('error', done)
        socket.end()
      })
    },
  }
}
