import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Directory, Timeline } from '../src/t3/state.ts'
import type { Item, Run, Thread, Project, Projection, Provider } from '../src/t3/types.ts'

const project: Project = { id: 'p', workspaceRoot: '/code', title: 'Demo' }
const modelSelection = { instanceId: 'code', model: 'model-a' }
const provider: Provider = {
  instanceId: 'code',
  displayName: 'Example',
  enabled: true,
  installed: true,
  status: 'ready',
  models: [
    { slug: 'model-a', name: 'Model A' },
    { slug: 'model-b', name: 'Model B' },
  ],
}
const updatedAt = '2026-01-01T00:00:00Z'
const thread: Thread = {
  id: 'a',
  projectId: project.id,
  title: 'First',
  modelSelection,
  runtimeMode: 'approval-required',
  interactionMode: 'default',
  status: 'completed',
  createdAt: updatedAt,
  updatedAt,
}
const run: Run = {
  id: 'start',
  status: 'completed',
  userMessageId: 'message',
  rootNodeId: 'root',
  ordinal: 1,
  modelSelection,
}
const row = (ordinal: number): Item => ({
  id: 'item' + ordinal,
  ordinal,
  threadId: 'a',
  status: 'completed',
  type: 'assistant_message',
  text: 'Response ' + ordinal,
})
const view = (overrides: Partial<Projection> = {}): Projection => ({
  thread,
  runs: [run],
  subagents: [],
  turnItems: [],
  visibleTurnItems: [{ position: 0, visibility: 'own', item: row(1) }],
  runtimeRequests: [],
  checkpoints: [],
  ...overrides,
})
function directory() {
  const dir = new Directory()
  dir.config = { settings: {}, providers: [provider] }
  dir.apply({ kind: 'snapshot', snapshot: { projects: [project], threads: [thread] } })
  return dir
}

test('the project picker groups worktrees without disclosing thread messages or model selections', () => {
  const d = directory()
  d.projects.set('empty', {
    ...project,
    id: 'empty',
    title: 'Tools',
    workspaceRoot: '/tools',
    pinnedAt: updatedAt,
  })
  const work = {
    ...thread,
    worktreePath: '/worktree one',
    branch: 'topic',
    latestVisibleMessage: { role: 'user', text: 'private context' },
  }
  d.threads.set('b', { ...work, id: 'b' })
  d.threads.set('c', { ...work, id: 'c' })
  d.threads.set('stale', { ...work, id: 'stale', projectId: 'removed' })
  d.threads.set('bad', { ...work, id: 'bad', worktreePath: 'relative' })
  assert.deepEqual(d.locations(), [
    { title: 'Tools', path: '/tools', count: 0, worktree: false },
    { title: 'Demo', path: '/code', count: 1, worktree: false },
    { title: 'Demo', path: '/worktree one', branch: 'topic', count: 2, worktree: true },
  ])
})

test('history pages search all matching conversations and isolate projects and worktrees', () => {
  const d = directory()
  for (let i = 0; i < 148; i++) {
    const id = 'sample-' + i
    d.threads.set(id, {
      ...thread,
      id,
      updatedAt: new Date(Date.UTC(2026, 2, i + 1)).toISOString(),
      title: 'First demo ' + String(i).padStart(3, '0'),
      pinnedAt: i === 1 ? updatedAt : undefined,
    })
  }
  d.threads.set('branch', { ...thread, id: 'branch', worktreePath: '/branch' })
  d.threads.set('other', { ...thread, id: 'other', projectId: 'unrelated' })
  const first = d.historyPage(project, '/code', 'a')
  assert.equal(first.total, 148)
  assert.equal(first.history[0].id, 'sample-1')
  const oldest = d.historyPage(project, '/code', 'a', '', 999)
  assert.equal(oldest.page, 3)
  assert.equal(oldest.history.at(-1)?.id, 'sample-0')
  assert.deepEqual(
    d.historyPage(project, '/code', 'a', 'MODEL-A 000 demo').history.map((t) => t.id),
    ['sample-0'],
  )
  assert.deepEqual(
    d.historyPage(project, '/branch').history.map((t) => t.id),
    ['branch'],
  )
  assert.equal(d.historyPage(undefined, '/code').total, 0)
})

test('partial identity snapshots, patches and archive events preserve the correct threads', () => {
  const d = directory()
  d.apply({
    kind: 'snapshot',
    resolvedRepositoryIdentityRoots: ['/code'],
    snapshot: { projects: [], threads: [] },
  })
  assert.equal(d.projects.size, 1)
  assert.equal(d.threads.get('a')?.title, 'First')
  d.apply({ kind: 'thread.patched', threadId: 'a', location: 'active', patch: { title: 'Renamed' } })
  assert.equal(d.threads.get('a')?.title, 'Renamed')
  assert.equal(d.threads.get('a')?.projectId, 'p')
  d.apply({ kind: 'thread.updated', location: 'archive', thread })
  assert.equal(d.threads.size, 0)
})

test('path matching honors directory boundaries, tracked folders and the closest project', () => {
  const d = directory()
  const nested = {
    ...project,
    id: 'nested',
    workspaceRoot: '/code/nested',
    trackedFolders: [{ name: 'docs', path: '../../documentation' }],
  }
  d.projects.set(nested.id, nested)
  assert.equal(d.findProject('/code/nested/src')?.id, nested.id)
  assert.equal(d.findProject('/documentation/site')?.id, nested.id)
  assert.equal(d.findProject('/code-other'), undefined)
  d.threads.set('a', { ...thread, pinnedAt: updatedAt })
  const work = {
    ...thread,
    id: 'b',
    worktreePath: '/worktrees/feature',
    updatedAt: '2026-02-01T00:00:00Z',
  }
  d.threads.set('b', work)
  assert.equal(d.recent()[0].id, 'a')
  assert.equal(d.latest(project)?.id, 'b')
  assert.equal(d.worktreeThread('/worktrees/feature/lib')?.id, 'b')
  assert.equal(d.worktreeThread('/worktrees/feature2'), undefined)
})

test('project defaults, worktree reuse and scratch folders are distinct', () => {
  const d = directory()
  const selected = { ...modelSelection, model: 'model-b' }
  d.config.settings = {
    defaultRuntimeMode: 'approval-required',
    defaultModelSelection: modelSelection,
    projectSettingsOverrides: {
      p: {
        defaultModelSelection: selected,
        defaultRuntimeMode: 'auto',
        defaultThreadEnvMode: 'worktree',
      },
    },
  }
  const draft = d.draft(project)
  assert.deepEqual(draft.modelSelection, selected)
  assert.equal(draft.runtimeMode, 'auto')
  assert.equal(draft.workspaceStrategy.type, 'worktree')
  assert.equal(d.draft(project, '/work').workspaceStrategy.type, 'existing_worktree')
  d.config.scratchWorkspaceRoot = project.workspaceRoot
  assert.equal(d.draft(project, '/work').workspaceStrategy.type, 'root')
  assert.equal(d.projectLabel(project), 'Scratch')
})

test('timeline merges streams, deduplicates pages and accepts out-of-order rows in the current window', () => {
  const timeline = new Timeline('a')
  timeline.apply({
    kind: 'snapshot',
    snapshotSequence: 10,
    projection: view(),
    historyCursor: 'before',
    hasMoreHistory: true,
  })
  const event = (sequence: number, payload: Item) =>
    timeline.apply({ kind: 'event', sequence, event: { type: 'turn-item.updated', payload } })
  event(11, row(4))
  event(12, { ...row(4), text: 'streaming', messageId: 'reply', streaming: true })
  event(12, { ...row(4), text: 'stale' })
  event(13, row(3))
  event(14, row(0))
  timeline.apply({
    kind: 'event',
    sequence: 15,
    event: { type: 'message.updated', payload: { id: 'reply', text: 'final', streaming: false } },
  })
  assert.equal(timeline.lastAnswer, 'final')
  assert.deepEqual(
    timeline.rows.map((i) => i.ordinal),
    [1, 3, 4],
  )
  timeline.prepend({
    hasMoreHistory: false,
    nextCursor: null,
    items: [0, 1].map((position) => ({ position, visibility: 'own', item: row(position) })),
  })
  assert.deepEqual(
    timeline.rows.map((i) => i.ordinal),
    [0, 1, 3, 4],
  )
  assert.equal(timeline.cursor, null)
})

test('held or cancelled messages do not appear as delivered and rolled-back answers are hidden', () => {
  const timeline = new Timeline('a')
  const input = { ...row(2), type: 'user_message', runId: run.id, inputIntent: 'queued_turn' }
  timeline.apply({
    kind: 'snapshot',
    snapshotSequence: 1,
    projection: view({
      runs: [{ ...run, status: 'queued' }],
      messages: [{ id: 'message', role: 'user', text: 'Next', streaming: false }],
    }),
  })
  assert.equal(timeline.queuedText(timeline.queued[0]), 'Next')
  assert.equal(timeline.queuedUserMessage(timeline.queued[0]), true)
  assert.equal(timeline.visible(input), false)
  timeline.apply({
    kind: 'event',
    sequence: 2,
    event: { type: 'run.updated', payload: { ...run, status: 'cancelled' } },
  })
  assert.equal(timeline.visible(input), false)
  timeline.apply({
    kind: 'event',
    sequence: 3,
    event: { type: 'run.updated', payload: { ...run, status: 'cancelled', startedAt: updatedAt } },
  })
  assert.equal(timeline.visible(input), true)
  timeline.apply({
    kind: 'event',
    sequence: 4,
    event: { type: 'run.updated', payload: { ...run, status: 'rolled_back' } },
  })
  assert.equal(timeline.visible({ ...row(3), runId: run.id }), false)
})

test('notifications and delegated completions stay out of queue controls', () => {
  const timeline = new Timeline('a')
  const queued = { ...run, status: 'queued' }
  for (const extra of [{ notification: {} }, { delegatedCompletion: {} }]) {
    timeline.apply({
      kind: 'snapshot',
      snapshotSequence: 1,
      projection: view({
        runs: [queued],
        messages: [{ id: 'message', role: 'user', text: 'Waking', streaming: false, ...extra }],
      }),
    })
    assert.equal(timeline.queuedUserMessage(queued), false)
  }
})
