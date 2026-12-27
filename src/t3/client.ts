import { randomUUID } from 'node:crypto'
import { basename } from 'node:path'
import { stat, realpath } from 'node:fs/promises'
import type { Rpc } from './connection.ts'
import { Directory, Timeline, isActive, isWorking } from './state.ts'
import type {
  Config,
  ConfigEvent,
  DetailEvent,
  ShellEvent,
  Project,
  Provider,
  Thread,
  Item,
  Page,
  Draft,
  Runtime,
  Interaction,
  Selection,
  Decision,
  Diff,
  Run,
} from './types.ts'

const human = { createdBy: 'user', creationSource: 'web' } as const
export type Delivery = 'send' | 'steer' | 'queue'

export class T3 {
  rpc: Rpc
  directory: Directory
  readonly readOnly: boolean
  onChange: () => void = () => {}
  onError: (err: Error) => void = () => {}
  #unsubConfig?: () => void
  #unsubShell?: () => void
  #unsubThread?: () => void
  timeline?: Timeline
  constructor(rpc: Rpc, directory = new Directory(), readOnly = false) {
    this.rpc = rpc
    this.directory = directory
    this.readOnly = readOnly
  }
  async start() {
    await Promise.all([
      new Promise<void>((resolve, reject) => {
        let ready = false
        this.#unsubConfig = this.rpc.subscribe<ConfigEvent>(
          'subscribeServerConfig',
          {
            omitKeybindings: true,
            workspaceSnapshotsOnDemand: true,
          },
          (event) => {
            switch (event.type) {
              case 'snapshot':
                this.#setConfig(event.config)
                ready = true
                resolve()
                break
              case 'providerStatuses':
                this.directory.config.providers = event.payload.providers
                break
              case 'settingsUpdated':
                this.directory.config.settings = event.payload.settings
                break
              default:
                return
            }
            this.onChange()
          },
          (err) => (ready ? this.onError(err) : reject(err)),
        )
      }),
      new Promise<void>((resolve, reject) => {
        let ready = false
        this.#unsubShell = this.rpc.subscribe<ShellEvent>(
          'orchestration.subscribeShell',
          {},
          (event) => {
            this.directory.apply(event)
            if (event.kind === 'snapshot' && event.resolvedRepositoryIdentityRoots === undefined) {
              ready = true
              resolve()
            }
            this.onChange()
          },
          (err) => (ready ? this.onError(err) : reject(err)),
        )
      }),
    ])
  }
  #setConfig(config: Config) {
    if (!config.providers || !config.settings)
      throw new Error('T3 Code returned an unsupported configuration.')
    this.directory.config = {
      providers: config.providers,
      settings: config.settings,
      scratchWorkspaceRoot: config.scratchWorkspaceRoot,
    }
  }
  async refreshConfig() {
    this.#setConfig(await this.rpc.call<Config>('server.getConfig', {}))
    this.onChange()
  }
  async refreshCatalog(instanceId: string, cwd: string) {
    // Explicit, checkout-scoped discovery. Never ask the server to reload
    // secrets or start sessions to bypass the model cache.
    const { providers } = await this.rpc.call<{ providers: Provider[] }>('server.refreshProviders', {
      instanceId,
      cwd,
      workspaceSnapshotsOnDemand: true,
    })
    const reply = providers.find((p) => p.instanceId === instanceId)
    const provider = this.directory.config.providers.find((p) => p.instanceId === instanceId)
    const snapshot = reply?.workspaceSnapshots?.find((s) => s.cwd === cwd)
    if (!reply || !provider || reply.driver !== provider.driver)
      throw Error('The provider changed. Reconnect first.')
    if (snapshot?.fallbackCwd) throw Error('This checkout is missing. No fallback folder was selected.')
    if (snapshot?.modelsPending) throw Error('T3 is still discovering models. Refresh again shortly.')
    if (snapshot)
      provider.workspaceSnapshots = [
        snapshot,
        ...(provider.workspaceSnapshots ?? []).filter((s) => s.cwd !== cwd).slice(0, 31),
      ]
    this.onChange()
  }
  stop() {
    this.#unsubConfig?.()
    this.#unsubShell?.()
    this.#unsubThread?.()
  }
  open(threadId?: string) {
    this.#unsubThread?.()
    this.#unsubThread = undefined
    this.timeline = undefined
    if (!threadId) {
      this.onChange()
      return
    }
    const timeline = new Timeline(threadId)
    this.timeline = timeline
    this.#unsubThread = this.rpc.subscribe<DetailEvent>(
      'orchestration.subscribeThread',
      {
        threadId,
        acceptBoundedSnapshot: true,
        requestCompletionMarker: true,
      },
      (event) => {
        if (timeline !== this.timeline) return
        timeline.apply(event)
        if (event.kind === 'snapshot' && !this.directory.threads.has(threadId)) {
          this.directory.threads.set(threadId, event.projection.thread)
        }
        this.onChange()
      },
      (error) => {
        if (timeline === this.timeline) this.onError(error)
      },
    )
    this.onChange()
  }
  async older() {
    const view = this.timeline
    const cursor = view?.gap ?? view?.cursor
    if (!view || !cursor) return
    const page = await this.rpc.history<Page>(view.id, cursor)
    if (this.timeline !== view || (view.gap ?? view.cursor) !== cursor) return
    view.prepend(page)
    this.onChange()
  }

  #write<T>(method: string, payload: object): Promise<T> {
    if (this.readOnly) throw new Error('Read-only session. Open t3rex without --read-only to send.')
    return this.rpc.call<T>(method, payload)
  }
  #dispatch(payload: object) {
    return this.#write<{ sequence: number }>('orchestration.dispatchCommand', {
      commandId: randomUUID(),
      ...payload,
    })
  }

  async addProject(path: string) {
    const workspaceRoot = await realpath(path)
    if (!(await stat(workspaceRoot)).isDirectory()) throw new Error('Choose a folder.')
    const project = await this.#write<Project>('projects.mutate', {
      type: 'project.create',
      commandId: randomUUID(),
      projectId: randomUUID(),
      workspaceRoot,
      title: basename(workspaceRoot) || workspaceRoot,
    })
    this.directory.projects.set(project.id, project)
    return project
  }

  async launch(draft: Draft, text: string) {
    if (
      !draft.projectId ||
      !draft.modelSelection.model ||
      !draft.modelSelection.instanceId ||
      !text.trim()
    ) {
      throw new Error('Choose a project and a model, then enter a message.')
    }
    const result = await this.#write<{ threadId: string; projection: { thread: Thread } }>(
      'orchestration.launchThread',
      {
        commandId: randomUUID(),
        threadId: randomUUID(),
        creationSource: 'web',
        ...draft,
        title: Array.from(
          text
            .trim()
            .split(/[\r\n]/, 1)[0]
            .replace(/\s+/g, ' '),
        )
          .slice(0, 80)
          .join(''),
        generateTitle: false,
        initialMessage: { messageId: randomUUID(), text, attachments: [] },
      },
    )
    const id = result.threadId
    if (!this.directory.threads.has(id))
      this.directory.threads.set(id, { ...result.projection.thread, status: 'starting' })
    return id
  }

  async send(thread: Thread, text: string, delivery: Delivery = 'send', sourcePlanId?: string) {
    const activeRunId =
      thread.activeRunId || (this.timeline?.id === thread.id ? this.timeline.activeRun?.id : undefined)
    const steer = delivery === 'steer'
    if (steer && !activeRunId)
      throw new Error('That run has already stopped. Send normally to start another turn.')
    const queue = !steer && (delivery === 'queue' || isWorking(thread) || !!activeRunId)
    const mode = steer
      ? { type: 'steer_active', targetRunId: activeRunId }
      : { type: queue ? 'queue_after_active' : 'start_immediately' }
    if (!text.trim()) throw new Error('Enter a message first.')
    await this.#dispatch({
      type: 'message.dispatch',
      ...human,
      threadId: thread.id,
      messageId: randomUUID(),
      text,
      attachments: [],
      dispatchMode: mode,
      ...(steer ? { deliveryIntent: 'steer' } : queue ? { explicitQueue: true } : {}),
      ...(sourcePlanId ? { sourcePlanRef: { threadId: thread.id, planId: sourcePlanId } } : {}),
    })
    return steer ? 'Steered' : queue ? 'Queued' : 'Sent'
  }

  configure(
    threadId: string,
    patch: { modelSelection: Selection } | { interactionMode: Interaction } | { runtimeMode: Runtime },
  ) {
    const key =
      'modelSelection' in patch
        ? 'model-selection'
        : 'interactionMode' in patch
          ? 'interaction-mode'
          : 'runtime-mode'
    return this.#dispatch({ type: 'thread.' + key + '.set', threadId, ...patch })
  }
  rename(threadId: string, title: string) {
    return this.#dispatch({ type: 'thread.metadata.update', threadId, title })
  }
  pin(threadId: string, pin: boolean) {
    return this.#dispatch({ type: pin ? 'thread.pin' : 'thread.unpin', threadId })
  }
  stopThread(threadId: string) {
    return this.#dispatch({ type: 'thread.stop', threadId })
  }
  cancelQueue(threadId: string, runId: string) {
    return this.#dispatch({ type: 'queued-run.cancel', threadId, runId })
  }
  editQueue(threadId: string, runId: string, text: string) {
    if (!text.trim()) throw Error('Enter a message to queue.')
    return this.#dispatch({ type: 'queued-run.edit', threadId, runId, text })
  }
  startQueue(threadId: string, runId: string) {
    return this.#dispatch({ type: 'queued-run.start', threadId, runId })
  }
  promoteQueue(threadId: string, queuedRunId: string, targetRunId: string) {
    return this.#dispatch({
      type: 'queued-message.promote-to-steer',
      threadId,
      queuedRunId,
      targetRunId,
    })
  }
  answer(
    threadId: string,
    requestId: string,
    response: { decision: Decision } | { answers: Record<string, unknown> },
  ) {
    return this.#dispatch({
      type: 'runtime-request.respond',
      threadId,
      requestId,
      ...human,
      ...response,
    })
  }

  async fork(sourceThreadId: string) {
    const targetThreadId = randomUUID()
    await this.#dispatch({
      type: 'thread.fork',
      ...human,
      sourceThreadId,
      targetThreadId,
      sourcePoint: { type: 'latest_stable' },
    })
    return targetThreadId
  }

  async delegate(parent: Thread, run: Run, task: string, modelSelection: Selection) {
    if (!isActive(parent) || (parent.activeRunId && run.id !== parent.activeRunId) || !run.rootNodeId)
      throw new Error('The parent needs an active turn. Open a new thread to start independent work.')
    // Use the parent's checkout. Isolated worktree preparation is owned by the
    // MCP orchestrator and cannot be finished by dispatchCommand alone.
    return this.#dispatch({
      type: 'delegated_task.request',
      ...human,
      parentThreadId: parent.id,
      parentRunId: run.id,
      parentNodeId: run.rootNodeId,
      task,
      modelSelection,
      runtimeMode: parent.runtimeMode,
      interactionMode: parent.interactionMode,
      completionWake: 'always',
    })
  }
  stopTask(threadId: string, runId: string, subagentId: string) {
    return this.#dispatch({ type: 'subagent.stop', threadId, runId, subagentId })
  }

  async item(threadId: string, itemId: string) {
    const result = await this.rpc.call<{ item: Item | null }>('orchestration.getTurnItem', {
      threadId,
      itemId,
    })
    return result.item
  }
  async diff(threadId: string, toTurnCount: number) {
    const result = await this.rpc.call<Diff>('orchestration.getFullThreadDiff', {
      threadId,
      toTurnCount,
    })
    return [
      result.diff,
      ...(result.repositories ?? []).map((d) => 'Repository ' + d.name + '\n' + d.diff),
    ]
      .filter(Boolean)
      .join('\n')
  }
}
