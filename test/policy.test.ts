import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  approvalChoices,
  canAnswer,
  initialMode,
  modelsForFolder,
  supportedMode,
  verifySelection,
} from '../src/t3/policy.ts'
import type { Item, Provider, Request, Thread } from '../src/t3/types.ts'
import { Directory } from '../src/t3/state.ts'

const base: Provider = {
  driver: 'codex',
  instanceId: 'codex',
  enabled: true,
  installed: true,
  status: 'ready',
  models: [
    {
      slug: 'example',
      name: 'Display name',
      capabilities: {
        optionDescriptors: [
          { id: 'speed', label: 'Fast', type: 'boolean', currentValue: false },
          {
            id: 'effort',
            label: 'Reasoning',
            type: 'select',
            role: 'reasoning',
            options: [{ id: 'high', label: 'High' }],
          },
        ],
      },
    },
  ],
}
test('the same selectors carry exact Codex, Claude and registry instance IDs, typed options and project policy', () => {
  const d = new Directory()
  const project = { id: 'project', workspaceRoot: '/tmp', title: 'Demo' }
  d.config = {
    settings: {
      projectSettingsOverrides: { project: { providerInstances: { codex: { enabled: false } } } },
    },
    providers: [
      base,
      { ...base, driver: 'claudeAgent', instanceId: 'claudeAgent' },
      { ...base, driver: 'acpRegistry', instanceId: 'acpRegistry_vibe' },
    ],
  }
  assert.deepEqual(
    d.providers(project.id).map((p) => p.instanceId),
    ['claudeAgent', 'acpRegistry_vibe'],
  )
  for (const provider of d.config.providers) {
    const selection = { instanceId: provider.instanceId, model: 'example' }
    verifySelection(
      provider,
      {
        ...selection,
        options: [
          { id: 'speed', value: true },
          { id: 'effort', value: 'high' },
        ],
      },
      'approval-required',
      'default',
    )
    for (const options of [
      [{ id: 'speed', value: 'true' }],
      [{ id: 'effort', value: 'unknown' }],
      [{ id: 'missing', value: true }],
      [
        { id: 'speed', value: true },
        { id: 'speed', value: false },
      ],
    ])
      assert.throws(
        () => verifySelection(provider, { ...selection, options }, 'approval-required', 'default'),
        /options changed/,
      )
    assert.throws(
      () =>
        verifySelection(
          { ...provider, showInteractionModeToggle: false },
          selection,
          'approval-required',
          'plan',
        ),
      /interaction mode/,
    )
  }
})
test('a provider restricted to full access cannot silently elevate a saved draft', () => {
  assert.equal(initialMode('auto', ['full-access', 'approval-required']), 'approval-required')
  const choice = initialMode('approval-required', ['full-access'])
  assert.equal(supportedMode(choice, ['full-access']), false)
  assert.throws(
    () =>
      verifySelection(
        { ...base, supportedRuntimeModes: ['full-access'] },
        { instanceId: 'codex', model: 'example' },
        choice,
        'default',
      ),
    /permission mode/,
  )
  assert.equal(initialMode('full-access', ['full-access']), 'full-access')
})
test('a checkout-specific model or mode cannot leak into another folder', () => {
  const provider: Provider = {
    ...base,
    workspaceSnapshots: [
      { cwd: '/a', checkedAt: '2026-01-01', models: [{ slug: 'only-a', name: 'A' }] },
      {
        cwd: '/b',
        checkedAt: '2026-01-01',
        optionDescriptors: [{ id: 'mode', label: 'Provider mode', type: 'boolean', role: 'mode' }],
      },
      { cwd: '/c', fallbackCwd: '/a', checkedAt: '2026-01-01', models: [] },
    ],
  }
  assert.equal(modelsForFolder(provider, '/a')[0].slug, 'only-a')
  assert.equal(modelsForFolder(provider, '/b')[0].capabilities?.optionDescriptors?.length, 3)
  assert.deepEqual(modelsForFolder(provider, '/c'), base.models)
  assert.deepEqual(modelsForFolder(provider, '/elsewhere'), base.models)
})
const row: Item = {
  type: 'approval_request',
  threadId: 't',
  requestId: 'request',
  requestKind: 'command',
  prompt: 'Run a test?',
  ordinal: 0,
  id: 'row',
  status: 'pending',
}
const thread: Thread = {
  id: 't',
  projectId: 'project',
  title: 'Example',
  status: 'waiting',
  runtimeMode: 'approval-required',
  modelSelection: { instanceId: 'codex', model: 'example' },
  interactionMode: 'default',
  createdAt: '',
  updatedAt: '',
}
const req: Request = {
  id: 'request',
  kind: 'command',
  createdAt: '',
  status: 'pending',
  responseCapability: { type: 'live' },
}
test('only current, answerable requests match, including questions arriving as a message', () => {
  assert.ok(canAnswer(thread, req, row))
  assert.ok(
    !canAnswer(
      { ...thread, pendingRuntimeRequest: { id: req.id, kind: req.kind, userOnly: true } },
      req,
      row,
    ),
  )
  assert.ok(!canAnswer(thread, { ...req, status: 'resolved' }, row))
  assert.ok(!canAnswer(thread, { ...req, responseCapability: { type: 'not_resumable' } }, row))
  assert.ok(!canAnswer(thread, req, { ...row, threadId: 'other' }))
  assert.ok(!canAnswer(thread, req, { ...row, requestId: 'other' }))
  assert.ok(!canAnswer(thread, req, { ...row, requestKind: 'file-read' }))
  assert.ok(
    canAnswer(
      thread,
      { ...req, kind: 'user_input', responseCapability: { type: 'message' } },
      {
        ...row,
        type: 'user_input_request',
        questions: [{ id: 'id', question: 'Pick', header: 'Test', options: [] }],
      },
    ),
  )
})
test('provider choices gate decisions even when empty, ambiguous, unreadable or settings-scoped', () => {
  assert.equal(approvalChoices(row).length, 4)
  assert.deepEqual(approvalChoices({ ...row, options: [] }), [])
  assert.deepEqual(
    approvalChoices({ ...row, prompt: '  ' }).map((o) => o.decision),
    ['decline', 'cancel'],
  )
  assert.deepEqual(
    approvalChoices({
      ...row,
      options: [
        { decision: 'acceptAlways', scope: 'project', label: 'Remember' },
        { decision: 'accept', label: 'One' },
        { decision: 'accept', label: 'Two' },
        { decision: 'decline', label: 'Reject' },
      ],
    }),
    [{ decision: 'decline', label: 'Reject' }],
  )
})
