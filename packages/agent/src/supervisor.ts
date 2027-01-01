import type { Buffer } from 'node:buffer'
import type { ChildProcess } from 'node:child_process'
import type {
  KernelLogLine,
  KernelState,
  MihomoSupervisor,
  SupervisorOptions,
} from './types'
import { spawn as nodeSpawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { StringDecoder } from 'node:string_decoder'
import treeKillDefault from 'tree-kill'
import { parse } from 'yaml'
import { ProfileValidationError } from './validate-candidate'

export interface SupervisorDeps {
  spawn?: (cmd: string, args: string[], opts?: object) => ChildProcess
  fetch?: typeof fetch
  treeKill?: (pid: number, signal: string, cb?: (err?: Error) => void) => void
  now?: () => number
  platform?: NodeJS.Platform
  // Injectable backoff timer for the crash watchdog (tests drive it deterministically).
  setTimer?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>
  clearTimer?: (handle: ReturnType<typeof setTimeout>) => void
}

export type CreateSupervisorOptions = SupervisorOptions & {
  externalController?: string
  secret?: string
  mixedPort?: number // optional: injected as `mixed-port:` into the active YAML before spawn
}

// Tiny async mutex: serializes lifecycle ops so two tabs can't double-spawn.
function createMutex() {
  let tail: Promise<unknown> = Promise.resolve()
  return function run<T>(fn: () => Promise<T>): Promise<T> {
    const result = tail.then(fn, fn)
    tail = result.catch(() => {})
    return result
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

// Once validation times out, give the killed child a short bounded window to
// emit exit before returning to callers that may delete its config file or
// start another validator against the same homeDir.
const VALIDATE_KILL_GRACE_MS = 5_000

export function createSupervisor(
  opts: CreateSupervisorOptions,
  deps: SupervisorDeps = {},
): MihomoSupervisor {
  const spawn =
    deps.spawn ?? (nodeSpawn as unknown as NonNullable<SupervisorDeps['spawn']>)
  const doFetch = deps.fetch ?? fetch
  const treeKill =
    deps.treeKill ??
    (treeKillDefault as unknown as NonNullable<SupervisorDeps['treeKill']>)
  const now = deps.now ?? Date.now
  const platform = deps.platform ?? process.platform
  const setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms))
  const clearTimer = deps.clearTimer ?? ((h) => clearTimeout(h))

  const startTimeoutMs = opts.startTimeoutMs ?? 10_000
  const stopTimeoutMs = opts.stopTimeoutMs ?? 5_000
  // `mihomo -t` may synchronously download missing GEO data on a fresh homeDir.
  // Mihomo gives each download up to 90s and may initialize multiple GEO assets
  // sequentially, so the old 3s watchdog killed every first validation that
  // referenced GEOIP/fallback-filter before the kernel could finish (#2118,
  // #2121). Five minutes stays bounded without racing Mihomo's own downloads.
  const validateTimeoutMs = opts.validateTimeoutMs ?? 300_000
  const mixedPort = opts.mixedPort
  const autoRestart = opts.autoRestart ?? true
  const maxRestarts = opts.maxRestarts ?? 3
  const restartBackoffMs = opts.restartBackoffMs ?? 1_000
  const stableRestartMs = opts.stableRestartMs ?? 30_000

  const state: KernelState = {
    status: 'stopped',
    externalController: opts.externalController ?? '127.0.0.1:9090',
    secret: opts.secret ?? randomBytes(16).toString('hex'),
  }

  const logCbs = new Set<(l: KernelLogLine) => void>()
  const stateCbs = new Set<(s: KernelState) => void>()
  let child: ChildProcess | undefined
  // Mutable so the kernel binary can be swapped at runtime (takes effect on the
  // next start/validate spawn — the live process keeps the path it was started with).
  let binaryPath = opts.binaryPath
  const run = createMutex()

  // Crash watchdog: a user-initiated stop sets intentionalStop so proc 'exit'
  // is not misread as a crash. restartCount counts consecutive auto-restarts and
  // resets once a restart reaches 'running'. restartTimer holds the pending backoff.
  let intentionalStop = false
  let restartCount = 0
  let restartTimer: ReturnType<typeof setTimeout> | undefined
  let stableTimer: ReturnType<typeof setTimeout> | undefined

  function setState(patch: Partial<KernelState>): void {
    Object.assign(state, patch)
    const snapshot = { ...state }
    for (const cb of stateCbs) {
      try {
        cb(snapshot)
      } catch {
        // Isolate listener exceptions so one subscriber cannot corrupt kernel state.
      }
    }
  }

  function emitLogLine(stream: 'stdout' | 'stderr', line: string): void {
    if (line.length === 0) return
    const entry: KernelLogLine = { stream, line, ts: now() }
    for (const cb of logCbs) {
      try {
        cb(entry)
      } catch {
        // Isolate subscriber failures so other log listeners still receive output.
      }
    }
  }

  function createLineEmitter(stream: 'stdout' | 'stderr') {
    const decoder = new StringDecoder('utf8')
    let remainder = ''
    return {
      push(chunk: Buffer) {
        const text = remainder + decoder.write(chunk)
        const lines = text.split('\n')
        remainder = lines.pop() ?? ''
        for (const raw of lines) {
          emitLogLine(stream, raw.endsWith('\r') ? raw.slice(0, -1) : raw)
        }
      },
      flush() {
        const tail = remainder + decoder.end()
        remainder = ''
        for (const raw of tail.split('\n')) {
          emitLogLine(stream, raw.endsWith('\r') ? raw.slice(0, -1) : raw)
        }
      },
    }
  }

  // The readiness poll opens a *client* socket, so it must target loopback, not
  // the wildcard bind host. The server binds external-controller on 0.0.0.0 so
  // the published container port is reachable, but connecting a client to
  // 0.0.0.0 (or ::) isn't routable on every host — on some NAS/Docker network
  // stacks it fails, so every poll misses, the start timeout elapses, and the
  // supervisor SIGKILLs an otherwise-healthy kernel: "errored (pid N)" with a
  // dashboard that can't reach the kernel (#2098). Rewrite a wildcard host to
  // 127.0.0.1 for controller requests; the injected bind address is untouched.
  function controllerUrl(path: string): string {
    const addr = state.externalController
    const withScheme = addr.startsWith('http') ? addr : `http://${addr}`
    try {
      const u = new URL(withScheme)
      // hostname is bracketless '::' on some Node versions, '[::]' on others.
      const WILDCARD = new Set(['0.0.0.0', '::', '[::]', ''])
      if (WILDCARD.has(u.hostname)) u.hostname = '127.0.0.1'
      return `${u.origin}/${path}`
    } catch {
      return `${withScheme}/${path}`
    }
  }

  async function loadConfig(payload: string): Promise<void> {
    const response = await doFetch(controllerUrl('configs?force=true'), {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        ...(state.secret ? { Authorization: `Bearer ${state.secret}` } : {}),
      },
      body: JSON.stringify({ payload }),
      signal: AbortSignal.timeout(startTimeoutMs),
    })
    if (response.status === 204) return
    await response.body?.cancel()
    if (response.status === 400) {
      throw new ProfileValidationError('Mihomo rejected the refreshed config')
    }
    throw new Error(`Mihomo reload failed: HTTP ${response.status}`)
  }

  async function pollReady(
    proc: ChildProcess,
    deadline: number,
  ): Promise<boolean> {
    const isStoppedOrErrored = () =>
      child !== proc || state.status === 'errored'
    while (now() < deadline) {
      if (isStoppedOrErrored()) return false
      try {
        const res = await doFetch(controllerUrl('version'), {
          headers: state.secret
            ? { Authorization: `Bearer ${state.secret}` }
            : undefined,
        })
        if (isStoppedOrErrored()) return false
        if (res.ok) {
          const body = (await res.json().catch(() => ({}))) as {
            version?: string
          }
          setState({ status: 'running', version: body.version })
          // The kernel reached running: arm a stability window. Only if it stays
          // running for stableRestartMs do we treat it as recovered and clear the
          // consecutive-crash counter. A kernel that reaches running and then dies
          // again immediately still counts toward maxRestarts (no reset), so a
          // crash loop cannot restart forever.
          armStabilityReset()
          return true
        }
      } catch {
        // not up yet
      }
      await sleep(200)
    }
    return false
  }

  function killProcOf(proc: ChildProcess, signal: 'SIGTERM' | 'SIGKILL'): void {
    if (!proc.pid) return
    if (platform === 'win32') treeKill(proc.pid, signal)
    else proc.kill(signal)
  }

  function waitForExit(
    proc: ChildProcess,
    timeoutMs: number,
    onKill?: () => void,
  ): Promise<'exited' | 'timeout'> {
    if (proc.exitCode !== null && proc.exitCode !== undefined) {
      return Promise.resolve('exited')
    }
    if (proc.signalCode !== null && proc.signalCode !== undefined) {
      return Promise.resolve('exited')
    }
    return new Promise((resolve) => {
      let settled = false
      let timer: ReturnType<typeof setTimeout> | undefined
      const finish = (outcome: 'exited' | 'timeout') => {
        if (settled) return
        settled = true
        if (timer !== undefined) clearTimeout(timer)
        proc.off('exit', onExit)
        proc.off('error', onError)
        resolve(outcome)
      }
      const onExit = () => finish('exited')
      const onError = () => finish('exited')
      proc.once('exit', onExit)
      proc.once('error', onError)
      timer = setTimeout(finish, timeoutMs, 'timeout')
      onKill?.()
    })
  }

  // Spawn and reload must inject identical settings. Strip top-level external-controller/
  // secret/mixed-port lines the profile carried, then prepend our managed values
  // so state.externalController/secret (and the optional mixedPort) are authoritative.
  // A managed mixed port must also be the sole listener on that number: mihomo
  // otherwise keeps the earlier port/socks-port listener and silently reports
  // mixed-port=0 at runtime even though active.yaml still says 7890 (#2136).
  function runtimeConfig(existing: string): string {
    const managedKeys = new Set(['external-controller', 'secret', 'mixed-port'])
    const listenerPortKeys = new Set([
      'port',
      'socks-port',
      'redir-port',
      'tproxy-port',
    ])
    const shouldStripTopLevelKey = (line: string): boolean => {
      const separator = line.indexOf(':')
      if (separator === -1) return false
      // trimEnd deliberately preserves leading indentation: nested keys with
      // these names belong to their own mapping and must remain untouched.
      const key = line.slice(0, separator).trimEnd()
      if (managedKeys.has(key)) return true
      if (mixedPort == null || !listenerPortKeys.has(key)) return false
      try {
        return parse(line.slice(separator + 1)) === mixedPort
      } catch {
        // Leave malformed/user-authored YAML for mihomo's validator to report.
        return false
      }
    }
    const kept = existing
      .split('\n')
      .filter((line) => !shouldStripTopLevelKey(line))
      .join('\n')
    const header = [
      `external-controller: ${state.externalController}`,
      `secret: ${state.secret}`,
      ...(mixedPort != null ? [`mixed-port: ${mixedPort}`] : []),
      '',
    ].join('\n')
    return header + kept
  }

  function cancelStabilityReset(): void {
    if (stableTimer !== undefined) {
      clearTimer(stableTimer)
      stableTimer = undefined
    }
  }

  // Once the kernel reaches running, wait stableRestartMs before declaring it
  // recovered; only then reset the consecutive-crash counter. If it crashes
  // before that, the counter stands so maxRestarts still bounds a crash loop.
  function armStabilityReset(): void {
    if (!autoRestart) return
    cancelStabilityReset()
    stableTimer = setTimer(() => {
      stableTimer = undefined
      if (state.status === 'running') restartCount = 0
    }, stableRestartMs)
  }

  // Arm the backoff timer, then (re)spawn through the same mutex as start/stop
  // so a respawn can't race a concurrent user lifecycle op.
  function scheduleRestart(): void {
    if (restartTimer !== undefined) clearTimer(restartTimer)
    restartTimer = setTimer(() => {
      restartTimer = undefined
      void run(doStart).catch(() => {})
    }, restartBackoffMs)
  }

  async function doStart(): Promise<KernelState> {
    if (state.status === 'running' || state.status === 'starting')
      return { ...state }
    // A (re)start clears the intentional-stop flag so a later crash is detectable.
    intentionalStop = false
    setState({
      status: 'starting',
      pid: undefined,
      version: undefined,
      lastError: undefined,
      lastExitCode: undefined,
    })

    try {
      const existing = existsSync(opts.activeConfigPath)
        ? await readFile(opts.activeConfigPath, 'utf8')
        : ''
      await writeFile(opts.activeConfigPath, runtimeConfig(existing))
    } catch (err) {
      setState({
        status: 'errored',
        lastError: err instanceof Error ? err.message : String(err),
      })
      throw err
    }

    const proc = spawn(binaryPath, [
      '-d',
      opts.homeDir,
      '-f',
      opts.activeConfigPath,
    ])
    child = proc
    setState({ pid: proc.pid ?? undefined, startedAt: now() })

    const stdoutEmitter = createLineEmitter('stdout')
    const stderrEmitter = createLineEmitter('stderr')
    proc.stdout?.on('data', (c: Buffer) => stdoutEmitter.push(c))
    proc.stderr?.on('data', (c: Buffer) => stderrEmitter.push(c))
    proc.on('exit', (code: number | null) => {
      stdoutEmitter.flush()
      stderrEmitter.flush()
      // Ignore late exit events from a process we already replaced or timed out.
      if (child !== proc) return
      child = undefined
      // This run is over; a stability reset armed for it must not fire later.
      cancelStabilityReset()
      const wasActive =
        state.status === 'starting' || state.status === 'running'
      if (wasActive) {
        setState({
          status: 'errored',
          lastExitCode: code,
          pid: undefined,
        })
        // Unexpected crash (not a user stop/restart): auto-restart with backoff
        // until maxRestarts is exhausted, then stay errored.
        if (!intentionalStop && autoRestart && restartCount < maxRestarts) {
          restartCount++
          scheduleRestart()
        }
      } else {
        setState({ status: 'stopped', lastExitCode: code, pid: undefined })
      }
    })
    proc.on('error', (err: Error) => {
      if (child !== proc) return
      // Spawn errors (e.g. ENOENT/EACCES) never emit 'exit'; clear `child`
      // immediately so a subsequent stop()/restart() cannot deadlock waiting on
      // an exit event that will never arrive.
      child = undefined
      cancelStabilityReset()
      setState({
        status: 'errored',
        lastError: err.message,
        pid: undefined,
      })
    })

    const ready = await pollReady(proc, now() + startTimeoutMs)
    if (!ready && child === proc && state.status !== 'errored') {
      // Detach `child` before killing so the killed process's late 'exit' event
      // cannot overwrite 'errored' with 'stopped' or trigger a crash restart.
      child = undefined
      cancelStabilityReset()
      setState({
        status: 'errored',
        lastError: 'ready timeout',
        pid: undefined,
      })
      if (proc.pid) {
        await waitForExit(proc, stopTimeoutMs, () =>
          killProcOf(proc, 'SIGKILL'),
        )
      }
    }
    return { ...state }
  }

  async function doStop(): Promise<KernelState> {
    // Mark this as user-initiated so the proc 'exit' handler does not auto-restart,
    // and cancel any pending backoff restart that a prior crash may have armed.
    intentionalStop = true
    restartCount = 0
    if (restartTimer !== undefined) {
      clearTimer(restartTimer)
      restartTimer = undefined
    }
    cancelStabilityReset()
    if (!child || !child.pid || state.status === 'stopped') {
      child = undefined
      setState({ status: 'stopped', pid: undefined })
      return { ...state }
    }
    setState({ status: 'stopping' })
    const proc = child
    const outcome = await waitForExit(proc, stopTimeoutMs, () =>
      killProcOf(proc, 'SIGTERM'),
    )
    if (outcome === 'timeout') {
      await waitForExit(proc, stopTimeoutMs, () => killProcOf(proc, 'SIGKILL'))
    }
    if (child === proc) child = undefined
    setState({ status: 'stopped', pid: undefined })
    return { ...state }
  }

  const supervisor: MihomoSupervisor = {
    getState() {
      return { ...state }
    },
    start() {
      return run(doStart)
    },
    stop() {
      return run(doStop)
    },
    restart() {
      return run(async () => {
        await doStop()
        return doStart()
      })
    },
    async prepareReload(content) {
      const proc = child
      const previous = await readFile(opts.activeConfigPath, 'utf8')
      // decision: compare managed YAML; not source bytes because overlays and managed settings can change the result.
      const candidate = runtimeConfig(content)
      const payload = candidate === previous ? undefined : candidate
      return {
        payload,
        apply: (publish) =>
          run(async () => {
            if (state.status !== 'running' || child !== proc) {
              throw new Error('Mihomo changed during refresh')
            }
            if ((await readFile(opts.activeConfigPath, 'utf8')) !== previous) {
              throw new Error('Active config changed during refresh')
            }
            if (payload === undefined) return
            await loadConfig(payload)
            try {
              await publish(payload)
            } catch (error) {
              // The file still describes the last working runtime. Restore it
              // through the controller rather than restarting the process.
              await loadConfig(previous)
              throw error
            }
          }),
      }
    },
    setBinaryPath(path: string) {
      binaryPath = path
    },
    async validate(configPath) {
      return new Promise((resolve) => {
        const proc = spawn(binaryPath, [
          '-t',
          '-d',
          opts.homeDir,
          '-f',
          configPath,
        ])
        let out = ''
        proc.stdout?.on('data', (c: Buffer) => (out += c.toString()))
        proc.stderr?.on('data', (c: Buffer) => (out += c.toString()))

        let settled = false
        let timeoutHandle: ReturnType<typeof setTimeout> | undefined
        let killGraceHandle: ReturnType<typeof setTimeout> | undefined
        let timedOut = false
        const timeoutResult = () => {
          const detail = out.trim()
          return {
            valid: false,
            message: `validate timeout after ${validateTimeoutMs}ms${detail ? `\n${detail}` : ''}`,
          }
        }
        const finish = (result: { valid: boolean; message: string }) => {
          if (settled) return false
          settled = true
          if (timeoutHandle !== undefined) clearTimer(timeoutHandle)
          if (killGraceHandle !== undefined) clearTimer(killGraceHandle)
          resolve(result)
          return true
        }

        timeoutHandle = setTimer(() => {
          if (settled) return
          // Set this BEFORE kill: a platform wrapper or test double may emit
          // exit synchronously, and that exit must still report timeout rather
          // than turn SIGKILL's exit code into a validation verdict.
          timedOut = true
          if (!proc.pid) {
            finish(timeoutResult())
            return
          }
          try {
            killProcOf(proc, 'SIGKILL')
          } catch (err) {
            out += `\n${err instanceof Error ? err.message : String(err)}`
            finish(timeoutResult())
            return
          }
          // Usually exit settles the promise. If the OS/helper never reports
          // it, release the caller after a bounded grace period rather than
          // hanging forever.
          if (!settled) {
            killGraceHandle = setTimer(
              () => finish(timeoutResult()),
              VALIDATE_KILL_GRACE_MS,
            )
          }
        }, validateTimeoutMs)
        proc.on('exit', (code: number | null) => {
          finish(
            timedOut
              ? timeoutResult()
              : { valid: code === 0, message: out.trim() },
          )
        })
        proc.on('error', (err: Error) => {
          finish(
            timedOut ? timeoutResult() : { valid: false, message: err.message },
          )
        })
      })
    },
    on(event: 'log' | 'state', cb: (arg: never) => void) {
      if (event === 'log') logCbs.add(cb as (l: KernelLogLine) => void)
      else stateCbs.add(cb as (s: KernelState) => void)
    },
    off(event: 'log' | 'state', cb: (arg: never) => void) {
      if (event === 'log') logCbs.delete(cb as (l: KernelLogLine) => void)
      else stateCbs.delete(cb as (s: KernelState) => void)
    },
    async dispose() {
      logCbs.clear()
      stateCbs.clear()
      // Tear down the watchdog so a pending backoff can't respawn after dispose.
      intentionalStop = true
      if (restartTimer !== undefined) {
        clearTimer(restartTimer)
        restartTimer = undefined
      }
      cancelStabilityReset()
      if (child) {
        try {
          await run(doStop)
        } catch {
          // best effort
        }
      }
    },
  }

  return supervisor
}
