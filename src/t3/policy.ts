import type {
  ApprovalOption,
  Decision,
  Interaction,
  Item,
  Model,
  ModelOption,
  Provider,
  Request,
  Runtime,
  Selection,
  Thread,
} from './types.ts'

// The same checks apply to restored preferences, live controls and messages
// received by the adapter. The T3 server is authoritative for every operation.
export const runtimeNames: Record<Runtime, string> = {
  'approval-required': 'Ask first',
  'auto-accept-edits': 'Accept edits',
  auto: 'Auto',
  'full-access': 'Full access',
}

export function supportedMode(runtime: Runtime, modes?: Runtime[]) {
  return Object.hasOwn(runtimeNames, runtime) && (!modes?.length || modes.includes(runtime))
}

export function initialMode(runtime: Runtime, modes?: Runtime[]): Runtime {
  // A provider may only offer broader access than the current settings.
  // Leave the picker unselected until the person chooses in that case.
  return supportedMode(runtime, modes) ? runtime : 'approval-required'
}

export function validOptions(descriptors: ModelOption[] | undefined, selection: Selection) {
  const ids = new Set<string>()
  return (selection.options ?? []).every(({ id, value }) => {
    if (ids.has(id)) return false
    ids.add(id)
    const choice = descriptors?.find((o) => o.id === id)
    if (!choice) return false
    if (choice.type === 'boolean') return typeof value === 'boolean'
    return choice.type === 'select' && choice.options?.some((o) => o.id === value) === true
  })
}

export function verifySelection(
  provider: Provider,
  selection: Selection,
  mode: Runtime,
  interaction: Interaction,
) {
  const model = provider.models.find((m) => m.slug === selection.model)
  if (provider.instanceId !== selection.instanceId || !model)
    throw Error('Select a model available in this checkout.')
  if (!supportedMode(mode, provider.supportedRuntimeModes))
    throw Error('Choose a supported permission mode.')
  if (
    interaction !== 'default' &&
    (interaction !== 'plan' || provider.showInteractionModeToggle === false)
  )
    throw Error('Choose an interaction mode supported by this provider.')
  if (!validOptions(model.capabilities?.optionDescriptors, selection))
    throw Error('The available model options changed. Choose the model again before sending.')
}

export function modelsForFolder(provider: Provider, path: string): Model[] {
  const snapshot = provider.workspaceSnapshots?.find(
    (w) => w.cwd === path && !w.fallbackCwd && !w.modelsPending,
  )
  if (!snapshot) return provider.models
  const models = snapshot.models ?? provider.models
  if (!snapshot.optionDescriptors?.length) return models
  return models.map((model) => {
    const descriptors = new Map((model.capabilities?.optionDescriptors ?? []).map((o) => [o.id, o]))
    for (const d of snapshot.optionDescriptors!) descriptors.set(d.id, d)
    return {
      ...model,
      capabilities: { ...model.capabilities, optionDescriptors: [...descriptors.values()] },
    }
  })
}

const defaults: ApprovalOption[] = [
  { decision: 'decline', label: 'Decline' },
  { decision: 'accept', label: 'Allow once' },
  { decision: 'acceptForSession', label: 'Allow this session' },
  { decision: 'cancel', label: 'Cancel' },
]
const decisions = new Set<Decision>(['decline', 'accept', 'acceptForSession', 'acceptAlways', 'cancel'])

// Matches ComposerPendingApprovalActions for a session that has orchestration
// read/operate and lacks settings:write. Never turn an empty option set into
// defaults. A decision must be unambiguous and tied to this exact request.
export function approvalChoices(row: Item): ApprovalOption[] {
  const options = row.options ?? defaults
  return options.filter(
    (o) =>
      decisions.has(o.decision) &&
      o.scope === undefined &&
      (!o.decision.startsWith('accept') || !!row.prompt?.trim()) &&
      options.filter((other) => other.decision === o.decision).length === 1,
  )
}

export function canAnswer(thread: Thread | undefined, request: Request, row?: Item) {
  if (
    !thread ||
    !row ||
    row.threadId !== thread.id ||
    row.requestId !== request.id ||
    request.status !== 'pending' ||
    !['live', 'message'].includes(request.responseCapability.type) ||
    thread.pendingRuntimeRequest?.userOnly
  )
    return false
  if (row.type === 'user_input_request') return request.kind === 'user_input' && !!row.questions?.length
  return (
    row.type === 'approval_request' &&
    row.requestKind === request.kind &&
    ['command', 'file-read', 'file-change', 'mcp-elicitation', 'permission'].includes(request.kind)
  )
}
