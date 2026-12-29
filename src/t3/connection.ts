import { execFile, spawn } from 'node:child_process'
import { accessSync, constants, statSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { delimiter, isAbsolute, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'
import WebSocket from 'ws'

const exec = promisify(execFile)
// See upstream/versions.env. Upgrade both the stream and history endpoint together.
export const ORCHESTRATION_PROTOCOL = '2'
export interface LocalOptions {
  home: string
  cli: string
  readOnly?: boolean
}

export function usableCli(path: string) {
  if (!isAbsolute(path)) return false
  try {
    accessSync(path, constants.X_OK)
    return statSync(path).isFile()
  } catch {
    return false
  }
}

// The app can be launched from a desktop menu with a much shorter PATH than
// the user's shell. Never search the project or treat a directory as a CLI.
export function findCli(home: string, user: string, path: string) {
  return [
    join(home, 'bin/t3'),
    join(user, '.local/bin/t3'),
    join(user, '.t3/bin/t3'),
    ...path
      .split(delimiter)
      .filter(isAbsolute)
      .map((dir) => join(dir, 't3')),
  ].find(usableCli)
}

export function localOptions(): LocalOptions {
  const home = resolve(process.env.T3CODE_HOME || join(homedir(), '.t3'))
  const cli =
    process.env.T3REX_CLI || findCli(home, homedir(), process.env.PATH ?? '') || join(home, 'bin/t3')
  return { home, cli }
}

export function cliEnvironment(home: string) {
  const env = { ...process.env }
  delete env.OSC7577_TOKEN
  delete env.T3CODE_LAN
  delete env.T3CODE_TAILSCALE_SERVE
  delete env.T3CODE_HOST
  delete env.VITE_DEV_SERVER_URL
  return { ...env, T3CODE_HOME: home }
}

export class CliMissing extends Error {
  constructor() {
    super('T3 command missing. Open Commands → Set up T3Rex.')
  }
}

export class ServerMissing extends Error {
  constructor() {
    super('No T3 Code server is running.')
  }
}

interface LocalServer {
  origin: string
  version: string
  pid: number
}

export function parseRuntime(data: string): LocalServer {
  const { origin, pid, port, serverVersion } = JSON.parse(data)
  const url = new URL(origin)
  // Never forward a local client session to a remote origin or a user-supplied web link.
  if (
    url.protocol !== 'http:' ||
    !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) ||
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    url.hash ||
    url.search ||
    !Number.isInteger(port) ||
    Number(url.port) !== port ||
    port < 1 ||
    !Number.isInteger(pid) ||
    pid < 1
  ) {
    throw new Error('Expected a local T3 Code runtime on a loopback address.')
  }
  if (url.hostname === 'localhost') url.hostname = '127.0.0.1'
  const version =
    typeof serverVersion === 'string' && /^[\w.+-]{1,80}$/.test(serverVersion) ? serverVersion : ''
  return { origin: url.origin, version, pid }
}

export async function runtime(options: LocalOptions): Promise<LocalServer> {
  try {
    const server = parseRuntime(
      await readFile(join(options.home, 'userdata', 'server-runtime.json'), 'utf8'),
    )
    process.kill(server.pid, 0)
    return server
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'ESRCH') throw new ServerMissing()
    throw error
  }
}

// An explicit action when starting without T3 Desktop. A headless server can keep
// work running after the last pane closes. T3's ownership lock guards concurrent starts.
export async function startServer(options: LocalOptions, cwd: string) {
  if (!usableCli(options.cli)) throw new CliMissing()
  try {
    return await runtime(options)
  } catch (error) {
    if (!(error instanceof ServerMissing)) throw error
  }
  const child = spawn(
    options.cli,
    ['serve', '--base-dir', options.home, '--host', '127.0.0.1', '--no-browser', cwd],
    {
      cwd,
      env: { ...cliEnvironment(options.home), T3CODE_AUTO_BOOTSTRAP_PROJECT_FROM_CWD: 'false' },
      detached: true,
      stdio: 'ignore',
    },
  )
  let failed = false
  child.once('error', () => {
    failed = true
  })
  child.unref()
  for (let i = 0; i < 80; ++i) {
    await delay(250)
    try {
      return await runtime(options)
    } catch (error) {
      if (!(error instanceof ServerMissing) && !(error instanceof SyntaxError)) throw error
    }
    if (failed || child.exitCode !== null) break
  }
  throw new Error('Could not start the server. Check t3 serve --host 127.0.0.1 in a shell.')
}

interface Session {
  sessionId: string
  token: string
  expiresAt: string
}
async function issue(options: LocalOptions): Promise<Session> {
  const scopes = ['--scope', 'orchestration:read']
  if (!options.readOnly) scopes.push('--scope', 'orchestration:operate')
  try {
    const { stdout } = await exec(
      options.cli,
      [
        'auth',
        'session',
        'issue',
        '--base-dir',
        options.home,
        '--ttl',
        '30m',
        '--label',
        'T3Rex · agent panes',
        ...scopes,
        '--json',
      ],
      { timeout: 12000, env: cliEnvironment(options.home) },
    )
    const session = JSON.parse(stdout)
    if (!session.token || !session.sessionId || !Number.isFinite(Date.parse(session.expiresAt)))
      throw Error()
    return session
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new CliMissing()
    // The response may contain a bearer token. Never include it in diagnostics.
    throw new Error('T3 could not issue a temporary session. Check t3 auth session issue --help.')
  }
}

async function revoke(options: LocalOptions, sessionId: string) {
  try {
    await exec(options.cli, ['auth', 'session', 'revoke', '--base-dir', options.home, sessionId], {
      timeout: 5000,
      env: cliEnvironment(options.home),
    })
  } catch {
    // Finite server lifetime also bounds sessions after a crash or an offline exit.
  }
}

export interface Rpc {
  call<T>(method: string, payload: object): Promise<T>
  subscribe<T>(
    method: string,
    payload: object,
    item: (value: T) => void,
    error: (error: Error) => void,
  ): () => void
  history<T>(threadId: string, cursor: string): Promise<T>
}

interface Failure {
  error?: { message?: string; detail?: string; _tag?: string }
  defect?: { message?: string } | string
}
type WireFrame =
  | { _tag: 'Pong' }
  | { _tag: 'Chunk'; requestId: string | number; values: unknown[] }
  | {
      _tag: 'Exit'
      requestId: string | number
      exit: { _tag: 'Success'; value: unknown } | { _tag: 'Failure'; cause?: Failure[] }
    }
  | { _tag: 'Defect' | 'ClientProtocolError' }

type Pending = {
  resolve?: (result: unknown) => void
  reject: (reason: Error) => void
  item?: (item: unknown) => void
  timer?: NodeJS.Timeout
}

function rpcError(cause: Failure | undefined, fallback: string) {
  const defect = typeof cause?.defect === 'string' ? cause.defect : cause?.defect?.message
  return new Error(
    cause?.error?.message || cause?.error?.detail || cause?.error?._tag || defect || fallback,
  )
}

export class RequestTimeout extends Error {}

// Effect RPC v2, as used by T3's /ws route. Request ids are per connection.
// Reconnection re-subscribes to snapshots, never replays an outstanding write.
export class Connection implements Rpc {
  readonly server: LocalServer
  readonly #options: LocalOptions
  readonly #session: Session
  readonly #socket: WebSocket
  #counter = 0
  #requests = new Map<string, Pending>()
  #lastFrame = Date.now()
  #pulse?: NodeJS.Timeout
  #closed?: Promise<void>
  #ended = false
  #abort = new AbortController()
  onDisconnect?: (error: Error) => void

  private constructor(options: LocalOptions, server: LocalServer, session: Session) {
    this.#options = options
    this.#session = session
    this.server = server
    this.#socket = new WebSocket(
      server.origin.replace(/^http:/, 'ws:') + '/ws?orchestrationProtocol=' + ORCHESTRATION_PROTOCOL,
      {
        headers: { authorization: 'Bearer ' + session.token, 'user-agent': 't3rex/0.3' },
        handshakeTimeout: 9000,
        followRedirects: false,
        perMessageDeflate: false,
        maxPayload: 100 * 1024 * 1024,
      },
    )
  }

  static async connect(options: LocalOptions): Promise<Connection> {
    // A missing runtime only warrants a Start button when we can launch it.
    if (!usableCli(options.cli)) throw new CliMissing()
    const server = await runtime(options)
    const session = await issue(options)
    let conn: Connection | undefined
    try {
      const current = await runtime(options)
      if (current.pid !== server.pid || current.origin !== server.origin)
        throw new Error('T3 Code restarted. Reconnecting…')
      conn = new Connection(options, server, session)
      await conn.#open()
      return conn
    } catch (error) {
      if (conn) await conn.close()
      else await revoke(options, session.sessionId)
      throw error
    }
  }

  #open(): Promise<void> {
    return new Promise((resolve, reject) => {
      const ws = this.#socket
      const end = (err: Error) => {
        reject(err)
        this.#finish(err)
      }
      ws.on('error', (e) => end(new Error('T3 connection failed. ' + e.message)))
      ws.on('close', () => end(new Error('The T3 connection closed.')))
      ws.on('message', (data) => {
        this.#lastFrame = Date.now()
        try {
          const frames = JSON.parse(data.toString())
          for (const frame of Array.isArray(frames) ? frames : [frames]) this.#receive(frame)
        } catch {
          end(new Error('Unexpected T3 RPC response. Check the server version.'))
        }
      })
      ws.once('open', () => {
        this.#pulse = setInterval(() => {
          if (Date.now() - this.#lastFrame > 45000) return end(new Error('The T3 connection timed out.'))
          if (Date.now() + 30000 >= Date.parse(this.#session.expiresAt))
            return end(new Error('Renewing the T3 session…'))
          this.#send({ _tag: 'Ping' })
        }, 15000)
        resolve()
      })
    })
  }

  #receive(frame: WireFrame) {
    if (this.#ended || frame._tag === 'Pong') return
    if (!('requestId' in frame)) return this.#finish(new Error('T3 reported a protocol error.'))
    const id = String(frame.requestId)
    const pending = this.#requests.get(id)
    if (frame._tag === 'Chunk') {
      this.#send({ _tag: 'Ack', requestId: frame.requestId })
      if (!pending) return
      clearTimeout(pending.timer)
      for (const value of frame.values) {
        if (!this.#requests.has(id)) break
        pending.item?.(value)
      }
      return
    }
    if (!pending) return
    this.#requests.delete(id)
    clearTimeout(pending.timer)
    if (frame.exit._tag === 'Failure')
      pending.reject(rpcError(frame.exit.cause?.[0], 'T3 rejected this request.'))
    else if (pending.resolve) pending.resolve(frame.exit.value)
    else pending.reject(new Error('T3 ended the subscription.'))
  }

  #send(payload: object) {
    if (this.#socket.readyState !== WebSocket.OPEN) return false
    this.#socket.send(JSON.stringify(payload))
    return true
  }

  #request(tag: string, payload: object, pending: Pending) {
    const id = String(++this.#counter)
    const cancel = () => {
      clearTimeout(pending.timer)
      if (this.#requests.delete(id)) this.#send({ _tag: 'Interrupt', requestId: id })
    }
    if (this.#ended || !this.#send({ _tag: 'Request', id, tag, payload, headers: [] })) {
      pending.reject(new Error('T3 is disconnected.'))
      return cancel
    }
    this.#requests.set(id, pending)
    pending.timer = setTimeout(() => {
      cancel()
      pending.reject(new RequestTimeout(tag + ' timed out. Check the thread before retrying.'))
    }, 45000)
    return cancel
  }

  call<T>(method: string, payload: object): Promise<T> {
    return new Promise((resolve, reject) => {
      this.#request(method, payload, { resolve: (value) => resolve(value as T), reject })
    })
  }

  subscribe<T>(
    method: string,
    payload: object,
    item: (value: T) => void,
    error: (error: Error) => void,
  ) {
    return this.#request(method, payload, { item: (value) => item(value as T), reject: error })
  }

  async history<T>(threadId: string, cursor: string): Promise<T> {
    const url = new URL(
      '/api/orchestration/threads/' + encodeURIComponent(threadId) + '/history',
      this.server.origin,
    )
    url.searchParams.set('cursor', cursor)
    const response = await fetch(url, {
      headers: {
        authorization: 'Bearer ' + this.#session.token,
        'x-t3-orchestration-protocol': ORCHESTRATION_PROTOCOL,
      },
      redirect: 'error',
      signal: AbortSignal.any([this.#abort.signal, AbortSignal.timeout(30000)]),
    })
    if (!response.ok) throw new Error('Could not read older history (' + response.status + ').')
    return (await response.json()) as T
  }

  #finish(error: Error) {
    if (this.#ended) return
    this.#ended = true
    clearInterval(this.#pulse)
    this.#abort.abort()
    this.#socket.terminate()
    this.onDisconnect?.(error)
    for (const req of this.#requests.values()) {
      clearTimeout(req.timer)
      req.reject(error)
    }
    this.#requests.clear()
    this.#closed ??= revoke(this.#options, this.#session.sessionId)
  }

  async close() {
    this.onDisconnect = undefined
    this.#finish(new Error('T3 client closed.'))
    await this.#closed
  }
}
