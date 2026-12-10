import type { App } from 'h3'
import type { Server, ServerResponse } from 'node:http'
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { createServer } from 'node:http'
import { extname, isAbsolute, join, relative, resolve } from 'node:path'
import { toNodeListener } from 'h3'

export interface ControlServer {
  server: Server
  port: number
}

const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
}

export function buildContentSecurityPolicy(): string {
  return [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline' 'unsafe-eval'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: http: https:",
    "font-src 'self' data:",
    "worker-src 'self' blob:",
    "connect-src 'self' http: https: ws: wss:",
    "object-src 'none'",
    "base-uri 'self'",
    "frame-ancestors 'none'",
  ].join('; ')
}

async function sendFile(
  path: string,
  res: ServerResponse,
  headOnly: boolean,
): Promise<boolean> {
  try {
    const s = await stat(path)
    if (!s.isFile()) return false
    const ext = extname(path).toLowerCase()
    res.statusCode = 200
    res.setHeader(
      'content-type',
      CONTENT_TYPES[ext] ?? 'application/octet-stream',
    )
    res.setHeader('content-length', String(s.size))
    if (ext === '.html') {
      res.setHeader('content-security-policy', buildContentSecurityPolicy())
    }
    res.setHeader('x-content-type-options', 'nosniff')
    if (headOnly) {
      res.end()
      return true
    }
    const stream = createReadStream(path)
    stream.on('error', () => {
      if (!res.headersSent) {
        res.statusCode = 500
        res.end('Internal Server Error')
      } else {
        res.destroy()
      }
    })
    res.on('close', () => {
      if (!stream.destroyed) stream.destroy()
    })
    stream.pipe(res)
    return true
  } catch {
    return false
  }
}

async function serveStatic(
  rendererDir: string,
  url: string,
  res: ServerResponse,
  headOnly: boolean,
): Promise<void> {
  let pathname: string
  try {
    pathname = decodeURIComponent(new URL(url, 'http://127.0.0.1').pathname)
  } catch {
    res.statusCode = 400
    res.end('Bad Request')
    return
  }
  const indexHtml = join(rendererDir, 'index.html')

  if (pathname === '/' || pathname.endsWith('/')) {
    if (await sendFile(indexHtml, res, headOnly)) return
  }
  const root = resolve(rendererDir)
  const candidate = resolve(root, `.${pathname}`)
  const pathFromRoot = relative(root, candidate)
  const isInsideRoot =
    pathFromRoot === '' ||
    (!pathFromRoot.startsWith('..') && !isAbsolute(pathFromRoot))
  if (isInsideRoot && (await sendFile(candidate, res, headOnly))) {
    return
  }
  // SPA fallback: unknown non-asset path -> app shell (hash routing).
  if (await sendFile(indexHtml, res, headOnly)) return
  res.statusCode = 404
  res.end('Not Found')
}

function isLoopbackOrigin(origin: string): boolean {
  try {
    const parsed = new URL(origin)
    return (
      parsed.origin === origin &&
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      (parsed.hostname === 'localhost' ||
        parsed.hostname === '127.0.0.1' ||
        parsed.hostname === '[::1]')
    )
  } catch {
    return false
  }
}

export function startControlServer(
  router: App,
  port: number,
  rendererDir: string,
  allowDevCors = false,
): Promise<ControlServer> {
  const agentListener = toNodeListener(router)
  const server = createServer((req, res) => {
    const url = req.url ?? '/'
    if (allowDevCors) {
      const origin = req.headers.origin
      if (origin && isLoopbackOrigin(origin)) {
        res.setHeader('access-control-allow-origin', origin)
        res.setHeader('vary', 'origin')
        res.setHeader(
          'access-control-allow-methods',
          'GET,POST,PUT,DELETE,PATCH,OPTIONS,HEAD',
        )
        res.setHeader(
          'access-control-allow-headers',
          'authorization,content-type',
        )
        if (req.method === 'OPTIONS') {
          res.statusCode = 204
          res.end()
          return
        }
      }
    }
    if (url.startsWith('/api/control')) {
      agentListener(req, res)
    } else if (req.method === 'GET' || req.method === 'HEAD') {
      void serveStatic(rendererDir, url, res, req.method === 'HEAD')
    } else {
      res.statusCode = 405
      res.end('Method Not Allowed')
    }
  })
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, '127.0.0.1', () => {
      server.removeListener('error', reject)
      const addr = server.address()
      const boundPort = typeof addr === 'object' && addr ? addr.port : port
      resolve({ server, port: boundPort })
    })
  })
}

export function stopControlServer(cs: ControlServer): Promise<void> {
  return new Promise((resolve) => {
    cs.server.close(() => resolve())
    cs.server.closeAllConnections()
  })
}
