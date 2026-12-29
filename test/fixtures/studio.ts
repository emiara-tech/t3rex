import { join, resolve } from 'node:path'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { until } from './connect.ts'
import type { Frame } from '../../src/t3/frames.ts'

const macApp = !process.env.T3REX_TEST_TOOLS && process.platform === 'darwin'
export const tools =
  process.env.T3REX_TEST_TOOLS ??
  resolve('dist', macApp ? 'T3RexExperimental.app/Contents/Helpers' : 'T3RexExperimental/bin')
export const adapter = join(tools, macApp ? '../Resources/Studio/bridge.cjs' : 'bridge.cjs')

export type Pane = {
  id: string
  kind: 'agent' | 'shell'
  folder: string
  draft: string
  unconfirmed: boolean
  thread: string | null
}

export type Book = {
  panes: Record<string, Pane>
  sessions: { id: string; tabs: { id: string; focus: string }[] }[]
  closed: { pane: string }[]
}

type AgentEvent = Partial<Omit<Frame, 'rows' | 'providers'>> & {
  kind: string
  text?: string
  status?: string
  lastError?: string
  ready?: boolean
  working?: boolean
  changes?: number
  project?: string
  path: string
  thread: string | null
  nonce?: string
  selection: { instanceId: string; model: string }
  providers: { id: string; driver: string; name: string; ready: boolean; models: { slug: string }[] }[]
  runtime: string
  interaction: string
  message: string
  rows?: { id: string; type: string; text?: string }[]
  pending?: { type: string; request: string }[]
}

export type Event = {
  op: string
  ticket?: string
  report?: {
    state: string
    providers?: { id: string; status: string }[]
  }
  url?: string | null
  remote?: string
  platform?: string
  locations?: { path: string; title: string; count: number; worktree: boolean }[]
  id: string
  message: string
  book: Book
  data: AgentEvent
  event: { type: string; pid: number; data: string; status: string }
  merged?: string
  stored?: string
}

export function studio(executable: string, env: NodeJS.ProcessEnv, args = ['studio']) {
  const child = spawn(executable, args, { env, cwd: env.HOME, stdio: ['pipe', 'pipe', 'pipe'] })
  const events: Event[] = []
  const output = new Map<string, string>()
  let failure: Error | undefined
  let errorText = ''
  child.stderr.on('data', (data) => {
    errorText = (errorText + String(data)).slice(-500)
  })
  child.on('error', (e) => {
    failure = e
  })
  child.stdin.on('error', (e) => {
    failure = e
  })
  createInterface({ input: child.stdout }).on('line', (line) => {
    const e: Event = JSON.parse(line)
    events.push(e)
    if (e.op === 'terminal' && e.event.type === 'output')
      output.set(e.id, (output.get(e.id) || '') + Buffer.from(e.event.data, 'base64').toString())
  })
  async function wait(label: string, match: (event: Event) => boolean, start = 0, timeout = 20_000) {
    let found: Event | undefined
    try {
      await until(
        label,
        () => {
          if (failure) throw failure
          found = events.slice(start).find(match)
          if (!found && child.exitCode !== null) throw Error('Studio exited while waiting for ' + label)
          return !!found
        },
        timeout,
      )
    } catch (error) {
      // Report event types only. Never include the socket grant or prompts.
      const last = events
        .slice(-12)
        .map((e) => [e.op, e.data?.kind || e.event?.type].filter(Boolean).join('/'))
      throw Error(String(error) + ' (' + last.join(', ') + ') ' + errorText)
    }
    return found!
  }
  const send = (message: object) => {
    const start = events.length
    child.stdin.write(JSON.stringify(message) + '\n')
    return start
  }
  const agent = (id: string, check: (e: AgentEvent) => boolean, start = 0) =>
    wait('agent event', (e) => e.op === 'agent' && e.id === id && check(e.data), start).then(
      (e) => e.data,
    )
  const book = (check: (b: Book) => boolean = () => true, start = 0) =>
    wait('workspace state', (e) => e.op === 'book' && check(e.book), start).then((e) => e.book)
  async function stop(signal?: NodeJS.Signals) {
    if (child.exitCode !== null || child.signalCode) return
    const done = once(child, 'exit')
    if (signal) child.kill(signal)
    else child.stdin.end()
    const timer = setTimeout(() => child.kill('SIGKILL'), 3000)
    await done
    clearTimeout(timer)
  }
  return { send, wait, book, agent, output, stop, events }
}
