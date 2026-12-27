// T3 Code orchestrationV2 wire types. See docs/Architecture.md for source and version.
export type Runtime = 'approval-required' | 'auto-accept-edits' | 'auto' | 'full-access'
export type Interaction = 'default' | 'plan'
export type Selection = {
  instanceId: string
  model: string
  options?: { id: string; value: string | boolean }[]
}
export type Workspace =
  | { type: 'root' }
  | { type: 'worktree'; baseRef?: string; branch?: string; startFromOrigin?: boolean }
  | { type: 'existing_worktree'; worktreePath: string }
export type Draft = {
  projectId: string
  modelSelection: Selection
  runtimeMode: Runtime
  interactionMode: Interaction
  workspaceStrategy: Workspace
}
export interface Project {
  id: string
  title: string
  workspaceRoot: string
  defaultModelSelection?: Selection | null
  defaultThreadEnvMode?: string | null
  trackedFolders?: { name: string; path: string }[]
  pinnedAt?: string | null
  archivedAt?: string | null
}
export interface ModelOption {
  id: string
  label: string
  description?: string
  type: 'boolean' | 'select'
  currentValue?: boolean | string
  role?: 'reasoning' | 'mode'
  options?: { id: string; label: string; description?: string; isDefault?: boolean }[]
}
export type WorkspaceSnapshot = {
  cwd: string
  fallbackCwd?: string
  checkedAt: string
  modelsPending?: boolean
  models?: Model[]
  optionDescriptors?: ModelOption[]
}
export interface Model {
  slug: string
  name: string
  shortName?: string
  isDefault?: boolean
  isLegacy?: boolean
  capabilities?: { optionDescriptors?: ModelOption[] } | null
}
export interface Provider {
  driver?: string
  instanceId: string
  displayName?: string
  enabled: boolean
  installed: boolean
  status: 'ready' | 'warning' | 'error' | 'disabled'
  availability?: 'available' | 'unavailable'
  unavailableReason?: string
  auth?: { status: string }
  message?: string
  models: Model[]
  workspaceSnapshots?: WorkspaceSnapshot[]
  supportedRuntimeModes?: Runtime[]
  showInteractionModeToggle?: boolean
}
export interface Settings {
  defaultThreadEnvMode?: string | null
  defaultRuntimeMode?: Runtime
  defaultModelSelection?: Selection | null
  providerInstances?: Record<string, { enabled?: boolean }>
}
export interface Config {
  scratchWorkspaceRoot?: string
  settings: Settings & { projectSettingsOverrides?: Record<string, Settings> }
  providers: Provider[]
}
export type ConfigEvent =
  | { type: 'snapshot'; config: Config }
  | { type: 'providerStatuses'; payload: { providers: Provider[] } }
  | { type: 'settingsUpdated'; payload: { settings: Config['settings'] } }
export interface Thread {
  id: string
  projectId: string
  title: string
  branch?: string | null
  worktreePath?: string | null
  status: string
  modelSelection: Selection
  runtimeMode: Runtime
  interactionMode: Interaction
  lineage?: {
    parentThreadId: string | null
    relationshipToParent: 'fork' | 'subagent' | null
    rootThreadId: string
  }
  activeRunId?: string | null
  activityRunStatus?: string | null
  latestRunId?: string | null
  latestRunStopRequested?: boolean
  latestRunStartedAt?: string | null
  activityRunStartedAt?: string | null
  pendingRuntimeRequest?: { id: string; kind: string; blocking?: boolean; userOnly?: boolean } | null
  latestVisibleMessage?: { text: string; role: string } | null
  runningSubagentCount?: number
  pendingBackgroundTasks?: { id?: string; title?: string }[]
  updatedAt: string
  createdAt: string
  settledAt?: string | null
  pinnedAt?: string | null
  archivedAt?: string | null
  deletedAt?: string | null
  lastError?: string | null
  hasActionableProposedPlan?: boolean
}
export type ShellEvent =
  | {
      kind: 'snapshot'
      resolvedRepositoryIdentityRoots?: string[]
      snapshot: { projects: Project[]; threads: Thread[] }
    }
  | { kind: 'project.updated'; project: Project }
  | { kind: 'project.removed'; projectId: string }
  | { kind: 'thread.updated'; thread: Thread; location: string }
  | { kind: 'thread.patched'; threadId: string; patch: Partial<Thread>; location: string }
  | { kind: 'thread.removed'; threadId: string; location: string }
  | { kind: 'cursor' | 'synchronized' }

export interface Question {
  id: string
  header: string
  question: string
  options: { label: string; description: string; value?: string; preview?: string }[]
  multiSelect?: boolean
  minSelections?: number
  allowCustomAnswer?: boolean
  initialAnswer?: string
  required?: boolean
}
export type Decision = 'accept' | 'acceptForSession' | 'acceptAlways' | 'decline' | 'cancel'
export type ApprovalOption = { decision: Decision; label: string; warning?: string; scope?: 'project' }
export interface Request {
  id: string
  kind: string
  status: string
  createdAt: string
  responseCapability: { type: 'live' | 'message' | 'not_resumable'; reason?: string }
  decision?: Decision
  answers?: Record<string, unknown>
}
export interface Step {
  id: string
  text: string
  status: string
}
export interface Item {
  id: string
  ordinal: number
  type: string
  threadId: string
  runId?: string | null
  status: string
  title?: string | null
  text?: string
  message?: string
  messageId?: string
  createdBy?: 'user' | 'agent' | 'system'
  streaming?: boolean
  startedAt?: string | null
  updatedAt?: string
  completedAt?: string | null
  phase?: string
  attachments?: { name?: string; type?: string }[]
  planId?: string
  markdown?: string
  steps?: Step[]
  input?: unknown
  output?: unknown
  outputOmitted?: boolean
  textOmitted?: boolean
  outputExpired?: boolean
  results?: unknown[]
  exitCode?: number
  description?: string
  toolName?: string | null
  fileName?: string
  diffStr?: string
  additions?: number
  deletions?: number
  patterns?: string[]
  pattern?: string
  prompt?: string
  reason?: string
  failure?: { message?: string }
  childThreadId?: string | null
  targetThreadId?: string
  providerInstanceId?: string
  subagentId?: string
  progress?: string
  result?: string | null
  requestId?: string
  requestKind?: string
  fullAccessOverride?: 'ask_rule' | 'provider_check'
  questions?: Question[]
  options?: ApprovalOption[]
  pushHooks?: { branch: string; files: string[]; commands: { name: string; command: string }[] }
  appName?: string
  inputIntent?: string
}
export interface Run {
  id: string
  status: string
  rootNodeId: string | null
  modelSelection: Selection
  ordinal: number
  userMessageId: string
  queuePosition?: number | null
  queueHeld?: boolean
  steerWhenReadyRunId?: string
  freshContext?: boolean
  outputSchema?: unknown
  startedAt?: string | null
  completedAt?: string | null
  failure?: { message?: string }
}
export interface Task {
  id: string
  runId: string | null
  title: string | null
  status: string
  parked?: boolean
  providerInstanceId: string
  childThreadId: string | null
  prompt: string
  progress?: string
  result: string | null
  updatedAt: string
}
export type Checkpoint = {
  id: string
  appRunOrdinal: number | null
  status: string
  ordinalWithinScope: number
  conversationOnly?: boolean
  files: { path?: string; additions?: number; deletions?: number }[]
}
export type Row = { position: number; item: Item; visibility: string }
export interface Message {
  id: string
  text: string
  streaming: boolean
  role?: string
  notification?: unknown
  delegatedCompletion?: unknown
}
export interface Projection {
  messages?: Message[]
  thread: Thread
  runs: Run[]
  subagents: Task[]
  turnItems: Item[]
  visibleTurnItems: Row[]
  runtimeRequests: Request[]
  checkpoints: Checkpoint[]
}
export type DetailEvent =
  | {
      kind: 'snapshot'
      snapshotSequence: number
      projection: Projection
      hasMoreHistory?: boolean
      historyCursor?: string | null
      historyGapCursor?: string
    }
  | {
      kind: 'event'
      sequence: number
      event:
        | { type: 'run.created' | 'run.updated'; payload: Run }
        | { type: 'subagent.updated'; payload: Task }
        | { type: 'turn-item.updated'; payload: Item }
        | { type: 'runtime-request.updated'; payload: Request }
        | { type: 'checkpoint.captured'; payload: Checkpoint }
        | { type: 'message.updated'; payload: Message }
    }
  | { kind: 'synchronized' }
export type Page = {
  items: Row[]
  nextCursor: string | null
  hasMoreHistory: boolean
  subagents?: Task[]
}
export type Diff = { diff: string; repositories?: { name: string; diff: string }[] }
