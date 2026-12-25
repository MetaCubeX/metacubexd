import type { Server, Socket } from 'node:net'
import type {
  HelperRequest,
  HelperResponse,
  StartKernelRequest,
} from './protocol'
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto'
import { chmod, lstat, unlink } from 'node:fs/promises'
import { connect, createServer } from 'node:net'
import {
  encodeMessage,
  HELPER_PROTOCOL_VERSION,
  parseMessages,
} from './protocol'

// Stable for this process, different after a service restart. This is not an
// authentication secret and is only returned after the request authenticates.
const PROCESS_INSTANCE_ID = randomUUID()

// Cap per-connection unread buffer size so an unprivileged local user on the
// world-writable socket cannot OOM the root helper with an unbounded frame.
const MAX_BUFFER_BYTES = 1024 * 1024

function safeEqual(given: unknown, expected: string): boolean {
  if (typeof given !== 'string') return false
  const digest = (value: string) => createHash('sha256').update(value).digest()
  return timingSafeEqual(digest(given), digest(expected))
}

/** Result of a privileged kernel start/status query, mirrored back over IPC. */
export interface HelperKernelResult {
  ok: true
  /** Whether the privileged mihomo is currently running. */
  running: boolean
  pid?: number
  loopbackPorts?: number[]
}

/** Options the privileged side passes to spawn mihomo. */
export interface HelperKernelStartOptions {
  /** Absolute path to the bundled mihomo binary. */
  binaryPath: string
  /** mihomo working/home directory (-d). */
  homeDir: string
  /** Absolute path to the resolved config file (-f). */
  configPath: string
}

/**
 * The privileged kernel manager the server dispatches to.
 */
export interface HelperKernel {
  /** Privileged-spawn mihomo with the given paths. */
  start: (opts: HelperKernelStartOptions) => Promise<HelperKernelResult>
  /** Terminate the privileged mihomo + tear down the TUN. */
  stop: () => Promise<void>
  /** Whether the privileged kernel is currently running. */
  status: (inspectListeners?: boolean) => HelperKernelResult
  /** Installed once by the server. Never fired by a requested stop. */
  onCrash?: (listener: () => void) => void
  /** The helper's protocol version (for stale-install detection). */
  version: () => string
}

export interface CreateHelperServerOptions {
  socketPath: string
  /** Per-install shared secret; requests with a mismatch are rejected. */
  secret: string
  /** Injected privileged kernel manager (real spawn lives behind this). */
  kernel: HelperKernel
}

export interface HelperServer {
  server: Server
  close: () => Promise<void>
}

/** Recover a socket left by a crashed process, without replacing a live helper. */
async function removeStaleSocket(socketPath: string): Promise<void> {
  const previous = await lstat(socketPath).catch(
    (err: NodeJS.ErrnoException) => {
      if (err.code === 'ENOENT') return undefined
      throw err
    },
  )
  if (!previous) return
  if (!previous.isSocket()) {
    throw new Error(
      `helper: refusing to replace a non-socket path: ${socketPath}`,
    )
  }

  await new Promise<void>((resolve, reject) => {
    const probe = connect(socketPath)
    probe.setTimeout(1000)
    probe.once('connect', () => {
      probe.destroy()
      reject(
        Object.assign(
          new Error(`helper: socket already in use: ${socketPath}`),
          {
            code: 'EADDRINUSE',
          },
        ),
      )
    })
    probe.once('timeout', () => {
      probe.destroy()
      reject(
        new Error(`helper: timed out checking existing socket: ${socketPath}`),
      )
    })
    probe.once('error', (err: NodeJS.ErrnoException) => {
      probe.destroy()
      if (err.code === 'ECONNREFUSED') resolve()
      else reject(err)
    })
  })

  const current = await lstat(socketPath)
  if (
    !current.isSocket() ||
    current.dev !== previous.dev ||
    current.ino !== previous.ino
  ) {
    throw new Error(`helper: socket changed while checking it: ${socketPath}`)
  }
  await unlink(socketPath)
}

export async function createHelperServer(
  opts: CreateHelperServerOptions,
): Promise<HelperServer> {
  const { socketPath, secret, kernel } = opts
  let kernelOwner: Socket | undefined
  let launch: HelperKernelStartOptions | undefined
  let retry: ReturnType<typeof setTimeout> | undefined
  let lastCrash = -Infinity
  let closing = false
  function cancelRetry() {
    if (retry) clearTimeout(retry)
    retry = undefined
    launch = undefined
  }

  // Serialize kernel lifecycle mutations (startKernel / stopKernel / disconnect
  // teardown) so overlapping requests cannot double-spawn and orphan a root kernel.
  let kernelQueue: Promise<unknown> = Promise.resolve()
  function runKernelOp<T>(fn: () => Promise<T>): Promise<T> {
    const next = kernelQueue.then(fn, fn)
    kernelQueue = next.catch(() => {})
    return next
  }

  // Reuse the authenticated owner's launch and the same serialized lifecycle
  // as stop/replacement. Never retry a stale launch, including on the same socket.
  kernel.onCrash?.(() => {
    const owner = kernelOwner
    const request = launch
    if (!owner || owner.destroyed || !request || closing) return
    const now = performance.now()
    const repeated = now - lastCrash < 30_000
    lastCrash = now
    if (repeated) {
      console.error(
        'helper: kernel exited repeatedly, automatic restart paused',
      )
      return
    }
    retry = setTimeout(() => {
      retry = undefined
      void runKernelOp(async () => {
        if (
          closing ||
          owner.destroyed ||
          kernelOwner !== owner ||
          launch !== request ||
          kernel.status().running
        )
          return
        const result = await kernel.start(request)
        if (!result.running) throw new Error('helper: automatic restart failed')
        if (owner.destroyed || closing) await kernel.stop()
      }).catch((err) => console.error(err))
    }, 300)
  })

  function buildResponse(
    req: HelperRequest,
    socket: Socket,
  ): Promise<HelperResponse> {
    const version = kernel.version()

    // Auth first (constant-time): a bad secret must not reach any dispatch path.
    if (!safeEqual(req.secret, secret)) {
      return Promise.resolve({
        type: req.type,
        ok: false,
        version,
        error: 'helper: shared secret mismatch',
      })
    }

    // Version handshake: reject incompatible wire versions, but still echo the
    // helper's own version so the client can detect a stale install (B-3).
    if (req.type !== 'getVersion' && req.version !== HELPER_PROTOCOL_VERSION) {
      return Promise.resolve({
        type: req.type,
        ok: false,
        version,
        error: `helper: protocol version mismatch (helper ${version}, client ${req.version})`,
      })
    }

    return dispatch(req, version, socket)
  }

  async function dispatch(
    req: HelperRequest,
    version: string,
    socket: Socket,
  ): Promise<HelperResponse> {
    try {
      switch (req.type) {
        case 'ping':
          return { type: req.type, ok: true, version }
        case 'getVersion':
          return {
            type: req.type,
            ok: true,
            version,
            instanceId: PROCESS_INSTANCE_ID,
          }
        case 'startKernel': {
          const { binaryPath, homeDir, configPath } = req as StartKernelRequest
          return await runKernelOp(async () => {
            const request = { binaryPath, homeDir, configPath }
            const result = await kernel.start(request)
            cancelRetry()
            lastCrash = -Infinity
            if (result.running) launch = request
            kernelOwner = result.running ? socket : undefined
            if (socket.destroyed && kernelOwner === socket) {
              kernelOwner = undefined
              await kernel.stop()
            }
            return {
              type: req.type,
              ok: true,
              version,
              running: result.running,
            }
          })
        }
        case 'stopKernel':
          return await runKernelOp(async () => {
            cancelRetry()
            await kernel.stop()
            kernelOwner = undefined
            return { type: req.type, ok: true, version }
          })
        case 'status': {
          const result = kernel.status(
            socket === kernelOwner && req.inspectListeners === true,
          )
          return {
            type: req.type,
            ok: true,
            version,
            running: result.running,
            ...(result.pid ? { pid: result.pid } : {}),
            ...(result.loopbackPorts
              ? { loopbackPorts: result.loopbackPorts }
              : {}),
          }
        }
        default:
          return {
            type: String(
              (req as { type?: unknown }).type,
            ) as HelperRequest['type'],
            ok: false,
            version,
            error: `helper: unknown request type`,
          }
      }
    } catch (err) {
      // Surface (never swallow) any privileged-side failure to the client.
      return {
        type: req.type,
        ok: false,
        version,
        error: err instanceof Error ? err.message : String(err),
      }
    }
  }

  function onConnection(socket: Socket): void {
    let buffer = ''
    socket.setEncoding('utf8')

    socket.on('data', (chunk: string) => {
      if (buffer.length + chunk.length > MAX_BUFFER_BYTES) {
        socket.destroy()
        return
      }
      buffer += chunk
      let parsed: ReturnType<typeof parseMessages<HelperRequest>>
      try {
        parsed = parseMessages<HelperRequest>(buffer)
      } catch {
        socket.destroy()
        return
      }
      const { messages, rest } = parsed
      buffer = rest
      for (const req of messages) {
        if (!req || typeof req !== 'object' || typeof req.type !== 'string') {
          socket.destroy()
          return
        }
        void buildResponse(req, socket).then((res) => {
          if (!socket.destroyed) socket.write(encodeMessage(res))
        })
      }
    })

    // Anti-residual: a dropped client (e.g. app crash) must not leave a
    // privileged mihomo running — tear it down on disconnect.
    socket.on('close', () => {
      if (kernelOwner === socket) {
        cancelRetry()
        kernelOwner = undefined
        void runKernelOp(() => kernel.stop()).catch((err) => console.error(err))
      }
    })
    socket.on('error', () => {})
  }

  const server = createServer(onConnection)

  if (process.platform !== 'win32') await removeStaleSocket(socketPath)

  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(
      { path: socketPath, readableAll: true, writableAll: true },
      async () => {
        try {
          if (process.platform !== 'win32') await chmod(socketPath, 0o666)
        } catch (err) {
          server.close()
          reject(err)
          return
        }
        server.removeListener('error', reject)
        resolve({
          server,
          close() {
            closing = true
            cancelRetry()
            return new Promise<void>((resolveClose, rejectClose) => {
              server.close(() => {
                void runKernelOp(() => kernel.stop()).then(
                  resolveClose,
                  rejectClose,
                )
              })
            })
          },
        })
      },
    )
  })
}
