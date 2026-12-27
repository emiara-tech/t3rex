import { resolve, relative, isAbsolute, sep } from 'node:path'
import { initialMode, modelsForFolder } from './policy.ts'
import type {
  Config,
  Draft,
  Thread,
  Project,
  Provider,
  ShellEvent,
  Selection,
  Model,
  DetailEvent,
  Item,
  Run,
  Page,
  Request,
  Message,
  Task,
  Checkpoint,
} from './types.ts'

export const activeStatuses = new Set(['starting', 'running', 'waiting', 'preparing'])
export const isActive = (t?: Thread) =>
  Boolean(t && (t.activeRunId || t.activityRunStatus || activeStatuses.has(t.status)))
export const isWorking = (t?: Thread) =>
  Boolean(
    t &&
    (isActive(t) || t.status === 'queued' || t.runningSubagentCount || t.pendingBackgroundTasks?.length),
  )
export function status(t: Thread): string {
  if (t.pendingRuntimeRequest)
    return t.pendingRuntimeRequest.kind === 'user_input' ? 'Question' : 'Review'
  if (t.latestRunStopRequested && isActive(t)) return 'Stopping'
  if (t.status === 'failed' && !isActive(t)) return 'Failed'
  if (t.activityRunStatus === 'waiting' || t.status === 'waiting') return 'Waiting'
  if (t.activityRunStatus === 'preparing' || t.status === 'preparing') return 'Preparing'
  if (isActive(t)) return 'Working'
  if (t.status === 'queued') return 'Queued'
  if (t.runningSubagentCount || t.pendingBackgroundTasks?.length) return 'Background'
  if (t.status === 'completed') return 'Done'
  if (t.status === 'cancelled' || t.status === 'interrupted') return 'Stopped'
  return 'Idle'
}
export function containsPath(root: string, cwd: string) {
  if (!root || !isAbsolute(root)) return false
  const path = relative(root, cwd)
  return path !== '..' && !path.startsWith('..' + sep) && !isAbsolute(path)
}
export function providerName(config: Config, selection: Selection | string) {
  const id = typeof selection === 'string' ? selection : selection.instanceId
  return config.providers.find((p) => p.instanceId === id)?.displayName || id
}
export function modelLabel(model: Model | undefined, selection: Selection) {
  return model?.shortName || model?.name || selection.model
}
export function effort(model: Model | undefined, selection: Selection) {
  const option = model?.capabilities?.optionDescriptors?.find(
    (d) => d.role === 'reasoning' || /^(reasoningEffort|effort|thinking|thought_level)$/.test(d.id),
  )
  const value =
    selection.options?.find((o) => o.id === option?.id)?.value ??
    option?.currentValue ??
    option?.options?.find((o) => o.isDefault)?.id
  return typeof value === 'string' ? value : undefined
}

export function available(p: Provider): boolean {
  return (
    p.enabled &&
    p.status !== 'disabled' &&
    p.installed !== false &&
    p.models.length > 0 &&
    p.availability !== 'unavailable' &&
    p.status !== 'error' &&
    p.auth?.status !== 'unauthenticated'
  )
}

const byTime = (a: Thread, b: Thread) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)
const byRecent = (a: Thread, b: Thread) => Number(!!b.pinnedAt) - Number(!!a.pinnedAt) || byTime(a, b)
export class Directory {
  projects = new Map<string, Project>()
  threads = new Map<string, Thread>()
  config: Config = { settings: {}, providers: [] }

  apply(event: ShellEvent) {
    switch (event.kind) {
      case 'snapshot':
        // A second "snapshot" can carry only repository identity enrichment.
        // T3's environmentShells reducer keeps the authoritative shell in that case.
        if (event.resolvedRepositoryIdentityRoots !== undefined) break
        this.projects = new Map(
          event.snapshot.projects.filter((p) => !p.archivedAt).map((p) => [p.id, p]),
        )
        this.threads = new Map(
          event.snapshot.threads.filter((t) => !t.archivedAt && !t.deletedAt).map((t) => [t.id, t]),
        )
        break
      case 'project.updated':
        if (event.project.archivedAt) this.projects.delete(event.project.id)
        else this.projects.set(event.project.id, event.project)
        break
      case 'project.removed':
        this.projects.delete(event.projectId)
        break
      case 'thread.updated':
        if (event.location === 'archive' || event.thread.deletedAt || event.thread.archivedAt)
          this.threads.delete(event.thread.id)
        else this.threads.set(event.thread.id, event.thread)
        break
      case 'thread.patched': {
        const prev = this.threads.get(event.threadId)
        if (prev)
          this.apply({
            kind: 'thread.updated',
            location: event.location,
            thread: { ...prev, ...event.patch },
          })
        break
      }
      case 'thread.removed':
        if (event.location !== 'archive') this.threads.delete(event.threadId)
        break
    }
  }

  isScratch(project?: Project) {
    return !!project && project.workspaceRoot === this.config.scratchWorkspaceRoot
  }
  projectLabel(project: Project) {
    return this.isScratch(project) ? 'Scratch' : project.title
  }
  // The workspace picker needs locations, never prompts or provider data.
  locations() {
    type Checkout = { path: string; branch?: string; count: number }
    const projects = new Map<string, Map<string, Checkout>>()
    for (const project of this.projects.values()) {
      if (!isAbsolute(project.workspaceRoot)) continue
      const path = project.workspaceRoot
      projects.set(project.id, new Map([[path, { path, count: 0 }]]))
    }
    for (const thread of [...this.threads.values()].sort(byTime)) {
      const folders = projects.get(thread.projectId)
      const path = thread.worktreePath ?? this.projects.get(thread.projectId)?.workspaceRoot
      if (!folders || !path || !isAbsolute(path)) continue
      let location = folders.get(path)
      if (!location) {
        location = { path, count: 0 }
        folders.set(path, location)
      }
      location.count++
      if (!location.branch && thread.branch) location.branch = thread.branch
    }
    return [...this.projects.values()]
      .filter((p) => projects.has(p.id))
      .sort((a, b) => Number(!!b.pinnedAt) - Number(!!a.pinnedAt) || a.title.localeCompare(b.title))
      .flatMap((p) =>
        [...projects.get(p.id)!.values()].map((v) => ({
          ...v,
          title: this.projectLabel(p),
          worktree: v.path !== p.workspaceRoot,
        })),
      )
  }
  latest(project: Project) {
    return [...this.threads.values()]
      .filter((t) => t.projectId === project.id && t.lineage?.relationshipToParent !== 'subagent')
      .sort(byTime)[0]
  }
  findProject(cwd: string) {
    let best: Project | undefined,
      length = -1
    for (const project of this.projects.values()) {
      for (const root of [
        project.workspaceRoot,
        ...(project.trackedFolders ?? []).map((f) => resolve(project.workspaceRoot, f.path)),
      ]) {
        if (root.length > length && containsPath(root, cwd)) {
          best = project
          length = root.length
        }
      }
    }
    return best
  }
  worktreeThread(cwd: string) {
    return [...this.threads.values()]
      .filter((t) => t.worktreePath && containsPath(t.worktreePath, cwd))
      .sort(
        (a, b) =>
          (b.worktreePath?.length || 0) - (a.worktreePath?.length || 0) ||
          Number(a.lineage?.relationshipToParent === 'subagent') -
            Number(b.lineage?.relationshipToParent === 'subagent') ||
          byTime(a, b),
      )[0]
  }
  recent(projectId?: string): Thread[] {
    return [...this.threads.values()]
      .filter((t) => !projectId || t.projectId === projectId)
      .sort(byRecent)
  }
  historyPage(project: Project | undefined, path: string, current?: string, query = '', page = 0) {
    const terms = query.toLowerCase().trim().split(/\s+/).filter(Boolean)
    const matches = project
      ? [...this.threads.values()]
          .filter((t) => {
            if (
              t.id === current ||
              t.projectId !== project.id ||
              (t.worktreePath ?? project.workspaceRoot) !== path
            )
              return false
            if (!terms.length) return true
            const text = (t.title + ' ' + t.modelSelection.model).toLowerCase()
            return terms.every((term) => text.includes(term))
          })
          .sort(byRecent)
      : []
    const size = 40
    const index = Math.max(0, Math.min(page, Math.ceil(matches.length / size) - 1))
    const history = matches.slice(index * size, (index + 1) * size).map((t) => ({
      id: t.id,
      title: t.title,
      status: status(t),
      model: t.modelSelection.model,
      updated: t.updatedAt,
      pinned: !!t.pinnedAt,
    }))
    return { history, page: index, size, total: matches.length }
  }
  provider(selection: Selection) {
    return this.config.providers.find((p) => p.instanceId === selection.instanceId)
  }
  model(selection: Selection) {
    return this.provider(selection)?.models.find((m) => m.slug === selection.model)
  }
  providers(projectId: string, path?: string) {
    const overrides = this.config.settings.projectSettingsOverrides?.[projectId]?.providerInstances
    return this.config.providers
      .filter(
        (p) =>
          p.enabled &&
          (overrides?.[p.instanceId]?.enabled ??
            this.config.settings.providerInstances?.[p.instanceId]?.enabled) !== false,
      )
      .map((p) => (path ? { ...p, models: modelsForFolder(p, path) } : p))
  }
  draft(project?: Project, worktreePath?: string | null): Draft {
    const projectId = project?.id ?? ''
    const settings = this.config.settings
    const local = settings.projectSettingsOverrides?.[projectId]
    const providers = this.providers(projectId, worktreePath ?? project?.workspaceRoot).filter(available)
    const known = [
      local?.defaultModelSelection,
      project?.defaultModelSelection,
      settings.defaultModelSelection,
    ].find(
      (s) =>
        s &&
        providers.some((p) => p.instanceId === s.instanceId && p.models.some((m) => m.slug === s.model)),
    )
    const provider =
      providers.find((p) => p.instanceId === known?.instanceId) ||
      providers.find((p) => p.status === 'ready') ||
      providers[0]
    const model =
      provider?.models.find((m) => m.isDefault) ??
      provider?.models.find((m) => !m.isLegacy) ??
      provider?.models[0]
    const runtime = local?.defaultRuntimeMode ?? settings.defaultRuntimeMode ?? 'approval-required'
    const modes = provider?.supportedRuntimeModes
    const envMode =
      local?.defaultThreadEnvMode ?? project?.defaultThreadEnvMode ?? settings.defaultThreadEnvMode
    return {
      projectId,
      modelSelection: known ?? { instanceId: provider?.instanceId ?? '', model: model?.slug ?? '' },
      runtimeMode: initialMode(runtime, modes),
      interactionMode: 'default',
      workspaceStrategy: this.isScratch(project)
        ? { type: 'root' }
        : worktreePath
          ? { type: 'existing_worktree', worktreePath }
          : envMode === 'worktree'
            ? { type: 'worktree' }
            : { type: 'root' },
    }
  }
}

// T3 projects a visible timeline, which also includes inherited rows on forks.
// Keep its order, and replace live items by id so streaming never duplicates a row.
export class Timeline {
  id: string
  sequence = -1
  loaded = false
  cursor: string | null = null
  gap: string | null = null
  rows: Item[] = []
  runs = new Map<string, Run>()
  tasks = new Map<string, Task>()
  requests = new Map<string, Request>()
  checkpoints = new Map<string, Checkpoint>()
  version = 0
  #positions = new Map<string, number>()
  #messageRow = new Map<string, number>()
  #oldestOrdinal = Infinity
  #latestOrdinal = -1
  #userMessages = new Map<string, Message>()
  constructor(id: string) {
    this.id = id
  }
  #index() {
    this.#positions.clear()
    this.#messageRow.clear()
    this.#oldestOrdinal = Infinity
    this.#latestOrdinal = -1
    this.rows.forEach((row, i) => {
      this.#positions.set(row.id, i)
      if (row.messageId) this.#messageRow.set(row.messageId, i)
      if (row.threadId === this.id) {
        this.#latestOrdinal = Math.max(this.#latestOrdinal, row.ordinal)
        this.#oldestOrdinal = Math.min(this.#oldestOrdinal, row.ordinal)
      }
    })
  }

  apply(event: DetailEvent) {
    if (event.kind === 'synchronized') return
    if (event.kind === 'snapshot') {
      const p = event.projection
      if (p.thread.id !== this.id) return
      this.sequence = event.snapshotSequence
      this.loaded = true
      this.#userMessages = new Map(
        (p.messages ?? []).filter((m) => m.role === 'user').map((m) => [m.id, m]),
      )
      this.runs = new Map(p.runs.map((r) => [r.id, r]))
      this.tasks = new Map(p.subagents.map((t) => [t.id, t]))
      this.requests = new Map(p.runtimeRequests.map((r) => [r.id, r]))
      this.checkpoints = new Map(p.checkpoints.map((c) => [c.id, c]))
      this.rows = p.visibleTurnItems?.map((v) => v.item) ?? [...p.turnItems]
      this.#index()
      this.cursor = event.hasMoreHistory ? (event.historyCursor ?? null) : null
      this.gap = event.historyGapCursor ?? null
      this.version++
      return
    }
    if (event.kind !== 'event' || event.sequence <= this.sequence) return
    this.sequence = event.sequence
    const update = event.event
    switch (update.type) {
      case 'run.created':
      case 'run.updated':
        this.runs.set(update.payload.id, update.payload)
        break
      case 'subagent.updated':
        this.tasks.set(update.payload.id, update.payload)
        break
      case 'runtime-request.updated':
        this.requests.set(update.payload.id, update.payload)
        break
      case 'checkpoint.captured':
        this.checkpoints.set(update.payload.id, update.payload)
        break
      case 'message.updated': {
        const m = update.payload
        if (m.role === 'user') this.#userMessages.set(m.id, m)
        const pos = this.#messageRow.get(m.id)
        if (
          pos === undefined ||
          (this.rows[pos].text === m.text && this.rows[pos].streaming === m.streaming)
        )
          break
        this.rows[pos] = { ...this.rows[pos], text: m.text, streaming: m.streaming }
        break
      }
      case 'turn-item.updated': {
        const row = update.payload
        const pos = this.#positions.get(row.id)
        if (pos === undefined) {
          if (row.ordinal < this.#oldestOrdinal && this.#oldestOrdinal !== Infinity && this.cursor)
            return
          if (row.ordinal < this.#latestOrdinal) {
            const index = this.rows.findIndex((r) => r.threadId === this.id && r.ordinal > row.ordinal)
            this.rows.splice(index < 0 ? this.rows.length : index, 0, row)
            this.#index()
          } else {
            this.#oldestOrdinal = Math.min(this.#oldestOrdinal, row.ordinal)
            this.#latestOrdinal = row.ordinal
            this.#positions.set(row.id, this.rows.length)
            if (row.messageId) this.#messageRow.set(row.messageId, this.rows.length)
            this.rows.push(row)
          }
        } else this.rows[pos] = row
        break
      }
      default:
        return
    }
    this.version++
  }

  prepend(page: Page) {
    const older = page.items.map((i) => i.item).filter((i) => !this.#positions.has(i.id))
    // A new, very long turn may have a gap immediately after its opening prompt.
    if (this.gap) {
      this.rows.splice(1, 0, ...older)
      this.gap = page.hasMoreHistory && page.nextCursor !== this.cursor ? page.nextCursor : null
    } else {
      this.rows = older.concat(this.rows)
      this.cursor = page.hasMoreHistory ? page.nextCursor : null
    }
    for (const task of page.subagents ?? []) if (!this.tasks.has(task.id)) this.tasks.set(task.id, task)
    this.#index()
    this.version++
  }

  visible(row: Item) {
    const run = row.runId ? this.runs.get(row.runId) : undefined
    if (!run) return true
    if (run.status === 'rolled_back') return false
    return !(
      row.type === 'user_message' &&
      row.inputIntent === 'queued_turn' &&
      (run.status === 'queued' || (run.status === 'cancelled' && !run.startedAt))
    )
  }
  queuedText(run: Run) {
    const pos = this.#messageRow.get(run.userMessageId)
    return (
      this.#userMessages.get(run.userMessageId)?.text ??
      (pos === undefined ? undefined : this.rows[pos]?.text)
    )
  }
  queuedUserMessage(run: Run) {
    // A wakeup from a child and a notification can also have role "user".
    // Their delivery belongs to the server, even when they share the queue.
    const message = this.#userMessages.get(run.userMessageId)
    return (
      run.status === 'queued' &&
      !!message &&
      message.delegatedCompletion === undefined &&
      message.notification === undefined
    )
  }
  get pending() {
    return [...this.requests.values()]
      .filter((r) => r.status === 'pending')
      .map((request) => ({
        request,
        row: this.rows.findLast((r) => r.requestId === request.id),
      }))
      .sort((a, b) => Date.parse(a.request.createdAt) - Date.parse(b.request.createdAt))
  }

  get activeRun() {
    return [...this.runs.values()].findLast((r) => activeStatuses.has(r.status))
  }
  get queued() {
    return [...this.runs.values()]
      .filter((r) => r.status === 'queued')
      .sort(
        (a, b) => (a.queuePosition ?? Infinity) - (b.queuePosition ?? Infinity) || a.ordinal - b.ordinal,
      )
  }
  get lastAnswer() {
    return this.rows.findLast((r) => r.type === 'assistant_message' && this.visible(r) && r.text?.trim())
      ?.text
  }
  get turnCount() {
    return Math.max(
      0,
      ...[...this.checkpoints.values()].map((c) => (c.status === 'ready' ? (c.appRunOrdinal ?? 0) : 0)),
    )
  }
}
