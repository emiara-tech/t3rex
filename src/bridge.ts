// One process per app, one authenticated T3 connection, independent thread subscriptions.
// Only the native host may open/close a pane or choose the folder.
import { createInterface } from 'node:readline'
import { Connection, localOptions } from './t3/connection.ts'
import { T3 } from './t3/client.ts'
import { available, Directory, status, isWorking } from './t3/state.ts'
import type { Selection, Runtime, Interaction, Decision } from './t3/types.ts'

type Action = {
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
}
type Pane = {
  id: string
  folder: string
  thread?: string
  client?: T3
  timer?: NodeJS.Timeout
  busy?: boolean
}
const panes = new Map<string, Pane>()
let live: T3 | undefined,
  socket: Connection | undefined,
  connecting = false,
  closing = false
let retry: NodeJS.Timeout | undefined
function emit(p: Pane, payload: object) {
  if (panes.get(p.id) === p) process.stdout.write(JSON.stringify({ id: p.id, ...payload }) + '\n')
}
function context(d: Directory, p: Pane) {
  const current = p.thread ? d.threads.get(p.thread) : undefined
  const match = d.worktreeThread(p.folder)
  const base = d.findProject(p.folder)
  const worktree =
    match?.worktreePath && (!base || match.worktreePath.length >= base.workspaceRoot.length)
      ? match
      : undefined
  const project = current
    ? d.projects.get(current.projectId)
    : worktree
      ? d.projects.get(worktree.projectId)
      : base
  const path =
    current?.worktreePath ??
    (current ? project?.workspaceRoot : (worktree?.worktreePath ?? project?.workspaceRoot)) ??
    p.folder
  const draft = d.draft(project)
  // "Here" always means this checkout, even if the desktop defaults to a new worktree.
  draft.workspaceStrategy =
    worktree?.worktreePath || current?.worktreePath
      ? { type: 'existing_worktree', worktreePath: path }
      : { type: 'root' }
  return { current, project, path, draft }
}
function snapshot(p: Pane) {
  const c = p.client
  if (!c || !live) return
  const d = c.directory,
    v = c.timeline
  const { current: t, project, path, draft } = context(d, p)
  const history = project
    ? d
        .recent(project.id)
        .filter((x) => (x.worktreePath ?? project.workspaceRoot) === path)
        .slice(0, 100)
        .map((x) => ({
          id: x.id,
          title: x.title,
          status: status(x),
          model: x.modelSelection.model,
          updated: x.updatedAt,
        }))
    : []
  const providers = d
    .providers(draft.projectId)
    .map((x) => ({
      id: x.instanceId,
      name: x.displayName || x.instanceId,
      ready: available(x),
      modes: x.supportedRuntimeModes,
      models: x.models.map((m) => ({
        name: m.name,
        slug: m.slug,
        options: m.capabilities?.optionDescriptors,
      })),
    }))
  const rows = v?.rows
    .filter((r) => v.visible(r))
    .map((r) => {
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
        diffStr,
        description,
        toolName,
        childThreadId,
        targetThreadId,
        outputOmitted,
        attachments,
      } = r
      const format = (s: unknown) => (typeof s === 'string' ? s : JSON.stringify(s, null, 2))
      return {
        id,
        type,
        status,
        title,
        text,
        markdown,
        message,
        steps,
        fileName,
        diffStr: diffStr?.slice(0, 32000),
        description,
        toolName,
        childThreadId,
        targetThreadId,
        attachments: attachments?.map((a) => a.name),
        error: r.failure?.message,
        outputOmitted,
        input: format(r.input)?.slice(0, 8000),
        output: format(r.output)?.slice(0, 16000),
      }
    })
  const pending = v?.pending.map(({ request, row }) => {
    if (
      !row ||
      t?.pendingRuntimeRequest?.userOnly ||
      request.responseCapability.type === 'not_resumable' ||
      row.type !== 'approval_request'
    )
      return { type: 'private' }
    return {
      type: 'approval',
      request: request.id,
      prompt: row.prompt,
      reason: row.reason,
      hooks: row.pushHooks,
      options: row.options?.filter(
        (o) => o.scope !== 'project' && ['accept', 'decline', 'cancel'].includes(o.decision),
      ),
    }
  })
  emit(p, {
    kind: 'state',
    path,
    project: project?.title ?? null,
    title: t?.title ?? (p.thread ? 'Loading…' : 'New agent'),
    status: t ? status(t) : p.thread ? 'Loading' : 'Draft',
    thread: p.thread ?? null,
    working: isWorking(t),
    ready: !p.thread || !!(t && v?.loaded),
    providers,
    history,
    selection: t?.modelSelection ?? draft.modelSelection,
    runtime: t?.runtimeMode ?? draft.runtimeMode,
    interaction: t?.interactionMode ?? draft.interactionMode,
    rows,
    pending,
    older: !!(v?.cursor || v?.gap),
    queued: v?.queued.map((run) => v.queuedText(run)),
    tasks: [...(v?.tasks.values() ?? [])].map((x) => ({
      id: x.childThreadId,
      title: x.title || x.prompt,
      status: x.status,
    })),
    lastError: t?.lastError,
  })
}
function refresh(p: Pane) {
  if (!p.timer)
    p.timer = setTimeout(() => {
      p.timer = undefined
      snapshot(p)
    }, 70)
}
function attach(p: Pane) {
  if (!live || !socket) return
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
    emit(p, { kind: 'offline', message: error.message })
  }
  clearTimeout(retry)
  if (!closing && panes.size) retry = setTimeout(connect, 4500)
}
async function connect() {
  if (live || connecting || closing || !panes.size) return
  connecting = true
  clearTimeout(retry)
  try {
    const rpc = (socket = await Connection.connect(localOptions()))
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
  const { current: t, draft, project } = context(c.directory, p)
  if ((p.thread ?? null) !== (m.thread ?? null)) throw Error('The active conversation changed. Try again.')
  if (m.kind === 'register' && !p.thread && !project) {
    await c.addProject(p.folder)
    return
  }
  if (m.kind === 'send' || m.kind === 'steer' || m.kind === 'delegate') {
    if (!m.text.trim()) throw Error('Enter a message first.')
    if (!p.thread) {
      if (!project) throw Error('Add this folder to T3 first.')
      if (
        !c.directory
          .providers(project.id)
          .some(
            (x) =>
              x.instanceId === m.selection.instanceId &&
              available(x) &&
              x.models.some((o) => o.slug === m.selection.model),
          )
      )
        throw Error('Choose an available provider and model.')
      p.thread = await c.launch(
        { ...draft, modelSelection: m.selection, runtimeMode: m.runtime, interactionMode: m.interaction },
        m.text,
      )
      if (panes.get(p.id) === p) attach(p)
      return
    }
  }
  if (!t || !c.timeline?.loaded) throw Error('Waiting for this thread to load.')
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
    case 'approve': {
      const pending = c.timeline.pending.find((x) => x.request.id === m.request)
      const row = pending?.row
      if (
        !pending ||
        row?.type !== 'approval_request' ||
        t.pendingRuntimeRequest?.userOnly ||
        pending.request.responseCapability.type === 'not_resumable' ||
        !['accept', 'decline', 'cancel'].includes(m.decision) ||
        (m.decision === 'accept' && !row.prompt?.trim()) ||
        (row.options?.length &&
          !row.options.some((o) => o.decision === m.decision && o.scope !== 'project'))
      )
        throw Error('Review this request in T3 Code.')
      await c.answer(t.id, m.request, { decision: m.decision })
      break
    }
    default:
      throw Error('Unsupported action.')
  }
}
async function route(m: Action) {
  const last = panes.get(m.id)
  if (m.kind === 'open' || m.kind === 'close') {
    last?.client?.stop()
    clearTimeout(last?.timer)
    panes.delete(m.id)
    if (m.kind === 'open') {
      const p = { id: m.id, folder: m.folder, thread: m.thread || undefined }
      panes.set(p.id, p)
      if (live) attach(p)
      else void connect()
    }
    return
  }
  if (!last) return
  if (m.kind === 'retry') {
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
    emit(last, { kind: 'error', nonce: m.nonce, message: (e as Error).message })
  } finally {
    last.busy = false
  }
}
const lines = createInterface({ input: process.stdin })
lines.on('line', (line) => {
  try {
    void route(JSON.parse(line))
  } catch {
    /* ignore malformed input */
  }
})
async function shutdown() {
  closing = true
  clearTimeout(retry)
  live?.stop()
  for (const p of panes.values()) p.client?.stop()
  await socket?.close()
  process.exit(0)
}
lines.on('close', shutdown)
process.on('SIGTERM', shutdown)
