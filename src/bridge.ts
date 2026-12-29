// One process per app, one authenticated T3 connection, independent thread subscriptions.
// Only the native host may open/close a pane or choose the folder.
import { createInterface } from 'node:readline'
import { createHash, randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { desktopJson } from './desktop.ts'
import {
  CliMissing,
  Connection,
  localOptions,
  startServer,
  ServerMissing,
  RequestTimeout,
} from './t3/connection.ts'
import { T3 } from './t3/client.ts'
import { diagnose, type Check } from './t3/setup.ts'
import { inspectable, itemBody, preview } from './t3/detail.ts'
import { FrameEncoder, type DisplayRow } from './t3/frames.ts'
import { available, status, isWorking } from './t3/state.ts'
import type { Selection, Runtime, Interaction, Decision, Item } from './t3/types.ts'

import {
  bindFolder,
  checkFolder,
  conversationContext as context,
  type Checkout,
  type Folder,
} from './t3/checkout.ts'
import { approvalChoices, canAnswer, verifySelection } from './t3/policy.ts'
import {
  buildPendingUserInputAnswers,
  type PendingUserInputDraftAnswer,
} from '../vendor/t3/pendingUserInput.ts'

type Action = {
  answers: Record<string, PendingUserInputDraftAnswer>
  checkout?: string
  id: string
  kind: string
  folder: string
  thread?: string
  text: string
  request: string
  decision: Decision
  selection: Selection
  interaction: Interaction
  runtime: Runtime
  nonce: string
  item: string
  page?: number
  ticket?: string
  target?: string
  revision?: string
}
type Pane = {
  id: string
  folder: string
  thread?: string
  checkout?: Checkout
  source?: Folder
  target?: Folder
  displayPath?: string
  client?: T3
  timer?: NodeJS.Timeout
  busy?: boolean
  frames?: FrameEncoder
}
const panes = new Map<string, Pane>()
// A timeline replaces items by identity. History rows need projecting only
// once, even while a later reply changes on every update.
const projected = new WeakMap<Item, DisplayRow>()
const revision = (text?: string) =>
  createHash('sha256')
    .update(text ?? '')
    .digest('hex')
let live: T3 | undefined,
  socket: Connection | undefined,
  connecting = false,
  closing = false
let retry: NodeJS.Timeout | undefined
// Closing the last pane can race an in-progress CLI grant. Let pending
// connections complete and release their grants before exiting the adapter.
const opening = new Set<Promise<Connection>>()
async function openConnection(readOnly = false) {
  const task = Connection.connect({ ...localOptions(), readOnly })
  opening.add(task)
  try {
    const rpc = await task
    if (closing) {
      await rpc.close()
      throw Error('Workspace closed.')
    }
    return rpc
  } finally {
    opening.delete(task)
  }
}
let browsing: Connection | undefined
function emit(p: Pane, payload: object) {
  if (panes.get(p.id) === p) process.stdout.write(desktopJson({ id: p.id, ...payload }) + '\n')
}
function snapshot(p: Pane) {
  const c = p.client
  if (!c || !live) return
  const d = c.directory,
    v = c.timeline
  const { current: t, project, path, draft } = context(d, p)
  if (p.displayPath !== path) {
    p.displayPath = path
    p.target = p.source?.path === path ? p.source : bindFolder(path)
  }
  const { history, total } = d.historyPage(project, path, p.thread)
  const providers = d.providers(draft.projectId, path).map((x) => ({
    id: x.instanceId,
    name: x.displayName || x.instanceId,
    ready: available(x),
    driver: x.driver,
    detail: x.unavailableReason || x.message,
    interaction: x.showInteractionModeToggle !== false,
    modes: x.supportedRuntimeModes,
    models: x.models.map((m) => ({
      name: m.name,
      slug: m.slug,
      options: m.capabilities?.optionDescriptors,
    })),
  }))
  const rows =
    v?.rows
      .filter((r) => v.visible(r))
      .map((r) => {
        const cached = projected.get(r)
        if (cached) return cached
        const {
          id,
          type,
          status,
          title,
          text,
          markdown,
          message,
          steps,
          fileName,
          description,
          toolName,
          childThreadId,
          targetThreadId,
          attachments,
          exitCode,
          additions,
          deletions,
          streaming,
          phase,
          progress,
        } = r
        const row = {
          id,
          type,
          status,
          title,
          text,
          markdown,
          message,
          steps,
          fileName,
          description,
          toolName,
          childThreadId,
          targetThreadId,
          attachments: attachments?.map((a) => a.name),
          error: r.failure?.message,
          exitCode,
          additions,
          deletions,
          streaming,
          phase,
          progress,
          ...preview(r),
        }
        projected.set(r, row)
        return row
      }) ?? []
  const content = { rows, providers, history }
  const pending = v?.pending.map(({ request, row }) => {
    if (!row || !canAnswer(t, request, row))
      return { type: 'private', reason: request.responseCapability.reason }
    if (row.type === 'user_input_request' && row.questions?.length)
      return {
        type: 'question',
        request: request.id,
        questions: row.questions,
      }
    if (row.type !== 'approval_request') return { type: 'private' }
    return {
      type: 'approval',
      request: request.id,
      prompt: row.prompt,
      reason: row.reason,
      override: row.fullAccessOverride,
      app: row.appName,
      requestKind: row.requestKind,
      hooks: row.pushHooks,
      options: approvalChoices(row),
      settingsRequired: row.options?.some((o) => o.scope === 'project'),
    }
  })
  const active = v?.activeRun
  emit(p, {
    kind: 'state',
    path,
    media:
      t && v?.loaded && p.target
        ? { path, canonical: p.target.canonical, identity: p.target.identity }
        : null,
    unavailable: !p.target || (!p.thread && !p.source),
    project: project?.title ?? null,
    title: t?.title ?? (p.thread ? 'Loading…' : 'New agent'),
    status: t ? status(t) : p.thread ? 'Loading' : 'Draft',
    thread: p.thread ?? null,
    working: isWorking(t),
    active: active && active.id === t?.activeRunId ? active.id : undefined,
    canStartQueued: !!t && !active && !t.activeRunId && !!v?.loaded,
    background: !!(t?.runningSubagentCount || t?.pendingBackgroundTasks?.length),
    historyTotal: total,
    ready: !p.thread || !!(t && v?.loaded),
    ...(p.frames ? p.frames.encode(randomUUID(), content) : { ...content, framesAvailable: 1 }),
    selection: t?.modelSelection ?? draft.modelSelection,
    runtime: t?.runtimeMode ?? draft.runtimeMode,
    interaction: t?.interactionMode ?? draft.interactionMode,
    pending,
    older: !!(v?.cursor || v?.gap),
    version: socket?.server.version,
    changes: v?.turnCount ?? 0,
    queued: v?.queued.map((run) => ({
      id: run.id,
      text: v.queuedText(run),
      revision: revision(v.queuedText(run)),
      manual: v.queuedUserMessage(run),
      held: run.queueHeld,
      steering: !!run.steerWhenReadyRunId,
      canSteer: !run.freshContext && run.outputSchema === undefined && !run.steerWhenReadyRunId,
      model: run.modelSelection.model,
    })),
    tasks: [...(v?.tasks.values() ?? [])].map((x) => ({
      id: x.childThreadId,
      title: x.title || x.prompt,
      status: x.parked && x.status === 'idle' ? 'waiting' : x.status,
      progress: x.progress,
      result: x.result?.slice(0, 2000).toWellFormed(),
    })),
    lastError: t?.lastError,
  })
}
function refresh(p: Pane) {
  if (!p.timer)
    p.timer = setTimeout(() => {
      p.timer = undefined
      if (process.stdout.writableNeedDrain && panes.get(p.id) === p) refresh(p)
      else snapshot(p)
    }, 70)
}
function attach(p: Pane) {
  if (!live || !socket) return
  if (p.frames) p.frames = new FrameEncoder()
  p.client?.stop()
  const c = (p.client = new T3(socket, live.directory))
  c.onChange = () => refresh(p)
  c.onError = (e) => emit(p, { kind: 'error', message: e.message })
  if (p.thread) c.open(p.thread)
  refresh(p)
}
function offline(error: Error) {
  live?.stop()
  live = undefined
  if (socket) {
    socket.onDisconnect = undefined
    void socket.close()
    socket = undefined
  }
  for (const p of panes.values()) {
    p.client?.stop()
    p.client = undefined
    emit(p, { kind: 'offline', message: error.message, canStart: error instanceof ServerMissing })
  }
  clearTimeout(retry)
  if (!closing && panes.size) retry = setTimeout(connect, 4500)
}
async function connect() {
  if (live || connecting || closing || !panes.size) return
  connecting = true
  clearTimeout(retry)
  try {
    const rpc = (socket = await openConnection())
    const master = new T3(rpc)
    await master.start()
    if (closing) {
      await rpc.close()
      return
    }
    live = master
    master.onChange = () => {
      for (const p of panes.values()) refresh(p)
    }
    master.onError = offline
    rpc.onDisconnect = offline
    for (const p of panes.values()) attach(p)
  } catch (e) {
    offline(e as Error)
  } finally {
    connecting = false
  }
}
async function action(p: Pane, m: Action) {
  const c = p.client
  if (!c) throw Error('Waiting for T3 Code. Your draft has been kept.')
  const { current: t, draft, project, path } = context(c.directory, p)
  if ((p.thread ?? null) !== (m.thread ?? null))
    throw Error('The active conversation changed. Try again.')
  const accepting = m.kind === 'approve' && m.decision?.startsWith('accept')
  const delivering = ['send', 'steer', 'delegate'].includes(m.kind)
  const releasing = ['promoteQueued', 'startQueued'].includes(m.kind)
  const configuring = ['model', 'mode', 'runtime'].includes(m.kind)
  if (
    accepting ||
    delivering ||
    releasing ||
    configuring ||
    ['register', 'catalog', 'fork', 'editQueued', 'answer'].includes(m.kind)
  ) {
    if (path !== m.checkout) throw Error('The checkout changed. Review the destination first.')
    const target = checkFolder(p.target, path)
    if (!p.thread) {
      const source = path === p.folder ? target : checkFolder(p.source, p.folder)
      const verified = context(c.directory, { ...p, checkout: source.git })
      if (verified.path !== path || verified.project?.id !== project?.id)
        throw Error('The checkout changed. Reconnect before submitting.')
    }
  }
  if (m.kind === 'register' && !p.thread && !project) {
    await c.addProject(p.folder)
    return
  }
  if (m.kind === 'catalog' || configuring || delivering || releasing) {
    if (!project) throw Error('Add this folder to T3 first.')
    const provider = c.directory
      .providers(project.id, path)
      .find((x) => x.instanceId === m.selection.instanceId)
    if (!provider) throw Error('Choose a provider enabled for this project.')
    if (m.kind === 'catalog') return c.refreshCatalog(provider.instanceId, path)
    if (!available(provider)) throw Error('Choose an available provider and model.')
    if (
      t &&
      (delivering || releasing) &&
      (t.runtimeMode !== m.runtime ||
        t.interactionMode !== m.interaction ||
        t.modelSelection.instanceId !== m.selection.instanceId ||
        t.modelSelection.model !== m.selection.model ||
        !isDeepStrictEqual(t.modelSelection.options ?? [], m.selection.options ?? []))
    )
      throw Error('The model or permissions changed. Review the new settings before sending.')
    if (!t || configuring || m.kind === 'delegate')
      verifySelection(provider, m.selection, m.runtime, m.interaction)
  }
  if (delivering) {
    if (!m.text.trim()) throw Error('Enter a message first.')
    if (!p.thread) {
      if (m.kind !== 'send') throw Error('Open a running conversation first.')
      p.thread = await c.launch(
        {
          ...draft,
          modelSelection: m.selection,
          runtimeMode: m.runtime,
          interactionMode: m.interaction,
        },
        m.text,
      )
      if (panes.get(p.id) === p) attach(p)
      return
    }
  }
  if (!t || !c.timeline?.loaded) throw Error('Waiting for this thread to load.')
  if (['steer', 'delegate', 'stop', 'promoteQueued', 'startQueued'].includes(m.kind)) {
    const active = c.timeline.activeRun?.id
    if (active !== m.target || (t.activeRunId ?? undefined) !== m.target)
      throw Error('The active turn changed. Review it before trying again.')
    if (m.kind === 'startQueued' ? !!active : !active && m.kind !== 'stop')
      throw Error('This action is unavailable for the current turn.')
  }
  switch (m.kind) {
    case 'send':
    case 'steer':
      await c.send(t, m.text, m.kind)
      break
    case 'stop':
      await c.stopThread(t.id)
      break
    case 'older':
      await c.older()
      break
    case 'model':
      await c.configure(t.id, { modelSelection: m.selection })
      break
    case 'mode':
      await c.configure(t.id, { interactionMode: m.interaction })
      break
    case 'runtime':
      await c.configure(t.id, { runtimeMode: m.runtime })
      break
    case 'fork':
      emit(p, { kind: 'open', thread: await c.fork(t.id) })
      break
    case 'delegate': {
      const run = c.timeline.activeRun
      if (!run) throw Error('Delegate during an active turn.')
      await c.delegate(t, run, m.text, m.selection)
      break
    }
    case 'item': {
      const timeline = c.timeline
      const original = timeline.rows.find((r) => r.id === m.item)
      if (!original || !timeline.visible(original) || !inspectable(original))
        throw Error('This result is no longer available here.')
      const full = await c.item(t.id, original.id)
      if (
        !full ||
        full.id !== original.id ||
        full.type !== original.type ||
        full.threadId !== original.threadId ||
        c.timeline !== timeline ||
        !timeline.rows.some((r) => r.id === original.id && timeline.visible(r))
      )
        throw Error('The history changed. Open the result again.')
      emit(p, { kind: 'item', nonce: m.nonce, ...itemBody(full) })
      break
    }
    case 'diff': {
      if (!c.timeline.turnCount) throw Error('No checkpoint is available yet.')
      const diff = await c.diff(t.id, c.timeline.turnCount)
      emit(p, {
        kind: 'diff',
        nonce: m.nonce,
        text: diff.slice(0, 1024 * 1024).toWellFormed(),
        truncated: diff.length > 1024 * 1024,
      })
      break
    }
    case 'editQueued':
    case 'promoteQueued':
    case 'startQueued':
    case 'removeQueued': {
      const run = c.timeline.queued.find((x) => x.id === m.item)
      if (!run || !c.timeline.queuedUserMessage(run))
        throw Error('That message is no longer available to manage.')
      if (revision(c.timeline.queuedText(run)) !== m.revision)
        throw Error('That queued message changed. Review it before trying again.')
      if (m.kind === 'removeQueued') await c.cancelQueue(t.id, run.id)
      else if (m.kind === 'editQueued') await c.editQueue(t.id, run.id, m.text)
      else if (m.kind === 'promoteQueued') await c.promoteQueue(t.id, run.id, m.target!)
      else await c.startQueue(t.id, run.id)
      break
    }
    case 'answer': {
      const entry = c.timeline.pending.find((x) => x.request.id === m.request)
      if (
        !entry ||
        entry.row?.type !== 'user_input_request' ||
        !entry.row.questions?.length ||
        !canAnswer(t, entry.request, entry.row)
      )
        throw Error('This request cannot be answered here.')
      const answers = buildPendingUserInputAnswers(entry.row.questions, m.answers)
      if (!answers) throw Error('Answer the required questions first.')
      await c.answer(t.id, m.request, { answers })
      break
    }
    case 'approve': {
      const pending = c.timeline.pending.find((x) => x.request.id === m.request)
      const row = pending?.row
      if (
        !pending ||
        row?.type !== 'approval_request' ||
        !canAnswer(t, pending.request, row) ||
        !approvalChoices(row).some((option) => option.decision === m.decision)
      )
        throw Error('Review this request in T3 Code.')
      await c.answer(t.id, m.request, { decision: m.decision })
      break
    }
    default:
      throw Error('Unsupported action.')
  }
}
async function projectLocations() {
  if (live) return live.directory.locations()
  // A shell-only workspace has no persistent T3 connection. Never start
  // a server or acquire operate permissions just to browse existing roots.
  const rpc = (browsing = await openConnection(true))
  const reader = new T3(rpc, undefined, true)
  const timeout = setTimeout(() => void rpc.close(), 12_000)
  try {
    await reader.start()
    return reader.directory.locations()
  } finally {
    clearTimeout(timeout)
    reader.stop()
    await rpc.close()
    if (browsing === rpc) browsing = undefined
  }
}

async function route(m: Action) {
  if (m.kind === 'projects') {
    const result = { kind: 'projects', ticket: m.ticket }
    try {
      const locations = await projectLocations()
      process.stdout.write(desktopJson({ ...result, locations }) + '\n')
    } catch (err) {
      const message =
        err instanceof CliMissing
          ? err.message
          : err instanceof ServerMissing
            ? 'T3 Code is offline. Open Commands → Set up T3Rex to start the server.'
            : 'Could not read T3 projects. Check the connection and try again.'
      process.stdout.write(desktopJson({ ...result, message }) + '\n')
    }
    return
  }
  if (m.kind === 'sync') {
    for (const p of panes.values()) {
      if (p.frames) p.frames = new FrameEncoder()
      snapshot(p)
    }
    if (!live) void connect()
    return
  }
  const last = panes.get(m.id)
  if (m.kind === 'open' || m.kind === 'close') {
    last?.client?.stop()
    clearTimeout(last?.timer)
    panes.delete(m.id)
    if (m.kind === 'open') {
      const source = bindFolder(m.folder)
      const p = {
        id: m.id,
        folder: m.folder,
        source,
        checkout: source?.git,
        thread: m.thread || undefined,
      }
      panes.set(p.id, p)
      if (live) attach(p)
      else void connect()
    }
    return
  }
  if (!last) return
  if (m.kind === 'stream') {
    last.frames = new FrameEncoder()
    snapshot(last)
    return
  }
  if (m.kind === 'historyPage') {
    // This reads our current directory snapshot. A lookup can run while a
    // submission is in flight and must never complete that submission.
    const directory = last.client?.directory
    const destination = directory && context(directory, last)
    if (
      !live ||
      !directory ||
      !destination ||
      destination.path !== m.checkout ||
      (m.thread ?? undefined) !== last.thread ||
      typeof m.text !== 'string' ||
      m.text.length > 256 ||
      !Number.isSafeInteger(m.page)
    ) {
      emit(last, { kind: 'historyResult', nonce: m.nonce, stale: true })
    } else {
      emit(last, {
        kind: 'historyResult',
        nonce: m.nonce,
        ...directory.historyPage(destination.project, destination.path, last.thread, m.text, m.page),
      })
    }
    return
  }
  if (m.kind === 'startServer' && !live) {
    try {
      await startServer(localOptions(), last.folder)
      await connect()
    } catch (e) {
      emit(last, {
        kind: 'offline',
        message: (e as Error).message,
        canStart: !(e instanceof CliMissing),
      })
    }
    return
  }
  if (m.kind === 'retry') {
    last.source = bindFolder(last.folder)
    last.checkout = last.source?.git
    last.displayPath = undefined
    if (live) attach(last)
    else void connect()
    return
  }
  if (last.busy) {
    emit(last, { kind: 'error', nonce: m.nonce, message: 'A request is still in progress.' })
    return
  }
  last.busy = true
  try {
    await action(last, m)
    snapshot(last)
    emit(last, { kind: 'ok', nonce: m.nonce })
  } catch (e) {
    emit(last, {
      kind: 'error',
      nonce: m.nonce,
      message: (e as Error).message,
      uncertain: e instanceof RequestTimeout,
    })
  } finally {
    last.busy = false
  }
}
if (process.argv[2] === '--setup') {
  // A short-lived, independent reader can run before a workspace exists.
  // Closing this process never changes a live pane's connection or draft.
  void diagnose(process.argv[3] as Check, process.argv[4]).then(
    (result) => process.stdout.write(desktopJson(result) + '\n'),
    () => {
      process.exitCode = 1
    },
  )
} else {
  const lines = createInterface({ input: process.stdin })
  lines.on('line', (line) => {
    try {
      void route(JSON.parse(line)).catch(() =>
        offline(new Error('T3 adapter received an unexpected response. Reconnecting…')),
      )
    } catch {
      /* ignore malformed input */
    }
  })
  lines.on('close', shutdown)
  process.on('SIGTERM', shutdown)
}
async function shutdown() {
  if (closing) return
  closing = true
  clearTimeout(retry)
  live?.stop()
  for (const p of panes.values()) p.client?.stop()
  await Promise.allSettled([
    socket?.close(),
    browsing?.close(),
    ...[...opening].map(async (p) => (await p).close()),
  ])
  process.exit(0)
}
