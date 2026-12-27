// A deterministic ACP peer for T3 integration tests. No external model or shell.
import { createInterface } from 'node:readline'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { existsSync } from 'node:fs'

const write = (data) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...data }) + '\n')
const reply = (id, result = {}) => {
  if (id !== undefined) write({ id, result })
}
const tasks = new Map()
const waiting = new Map()
const models = {
  currentModelId: 'local',
  availableModels: [
    { modelId: 'local', name: 'Local fixture' },
    { modelId: 'other', name: 'Second fixture' },
  ],
}
const options = [
  {
    id: 'model',
    category: 'model',
    name: 'Model',
    type: 'select',
    currentValue: 'local',
    options: [
      { value: 'local', name: 'Local fixture' },
      { value: 'other', name: 'Second fixture' },
    ],
  },
  {
    id: 'effort',
    category: 'thought_level',
    name: 'Reasoning',
    type: 'select',
    currentValue: 'normal',
    options: [
      { value: 'normal', name: 'Normal' },
      { value: 'high', name: 'High' },
    ],
  },
  { id: 'compact', name: 'Compact replies', type: 'boolean', currentValue: false },
  {
    id: 'fixtureMode',
    category: 'mode',
    name: 'Fixture mode',
    type: 'select',
    currentValue: 'ask',
    options: [
      { value: 'ask', name: 'Ask first' },
      { value: 'review', name: 'Review only' },
    ],
  },
]
const sessions = new Map()
let counter = 1000
function ask(method, params) {
  return new Promise((resolve) => {
    const id = ++counter
    waiting.set(id, resolve)
    write({ id, method, params })
  })
}

async function processMessage({ method, id, params = {}, result }) {
  if (!method) {
    waiting.get(id)?.(result)
    waiting.delete(id)
    return
  }
  const sessionId = params.sessionId || randomUUID()
  const update = (data) => write({ method: 'session/update', params: { sessionId, update: data } })
  const chunk = (text) =>
    update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } })
  switch (method) {
    case 'initialize':
      return reply(id, {
        protocolVersion: 1,
        agentInfo: { name: 'T3 Rex test fixture', version: '1.0.0' },
        agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {} } },
        authMethods: [],
        _meta: { modelState: models },
      })
    case 'session/new':
    case 'session/load':
    case 'session/resume':
      if (!sessions.has(sessionId)) sessions.set(sessionId, structuredClone(options))
      reply(id, { sessionId, models, configOptions: sessions.get(sessionId) })
      update({
        sessionUpdate: 'available_commands_update',
        availableCommands: [{ name: 'fixture', description: 'Local test command' }],
      })
      return
    case 'session/set_config_option': {
      const current = sessions.get(sessionId)
      const choice = current.find((o) => o.id === params.configId)
      if (choice) choice.currentValue = params.value
      return reply(id, { configOptions: current })
    }
    case 'session/cancel':
      tasks.get(sessionId)?.()
      return reply(id)
    case 'session/prompt': {
      const text = (params.prompt || [])
        .filter((p) => p.type === 'text')
        .map((p) => p.text)
        .join('\n')
      const control = new AbortController()
      tasks.set(sessionId, () => control.abort())
      const signal = control.signal
      try {
        if (text.includes('fixture-stream')) {
          for (let i = 1; i <= 18; i++) {
            chunk('Block ' + i + ' 🌱 ' + 'a'.repeat(13000) + '\n\n')
            await delay(115, null, { signal })
          }
          chunk('end-of-stream')
        } else if (text.includes('fixture-unicode')) {
          chunk('Malformed \ud800 followed by literal \\ud800 and 🌱')
        } else if (text.includes('fixture-vibe')) {
          chunk('**Vibe** local adapter response.')
        } else if (text.includes('check-options')) {
          const values = Object.fromEntries(sessions.get(sessionId).map((o) => [o.id, o.currentValue]))
          chunk(
            'Effort ' +
              values.effort +
              ', compact ' +
              values.compact +
              ', mode ' +
              values.fixtureMode +
              '.',
          )
        } else if (text.includes('short-reply')) {
          chunk('OK')
        } else if (text.includes('check-approval')) {
          const toolCall = {
            toolCallId: 'test-exec',
            title: 'Show fixture preview',
            kind: 'execute',
            status: 'pending',
            rawInput: { command: 'printf preview' },
          }
          update({ sessionUpdate: 'tool_call', ...toolCall })
          const response = await ask('session/request_permission', {
            sessionId,
            toolCall,
            options: [
              { optionId: 'allow', kind: 'allow_once', name: 'Allow once' },
              { optionId: 'reject', kind: 'reject_once', name: 'Decline' },
            ],
          })
          update({ sessionUpdate: 'tool_call_update', toolCallId: 'test-exec', status: 'completed' })
          chunk('Permission response was ' + (response?.outcome?.optionId ?? 'cancelled') + '.')
        } else {
          if (text.includes('Review this output')) {
            chunk(
              '## Integration check\n\n**Both clients** can see the same thread.\n\n| Client | State |\n| --- | --- |\n| Shell | Ready |\n| T3 Code | Connected |\n\n```ts title=connection.ts\nconst connected = true;\n```\n\n',
            )
            await delay(140, null, { signal })
            chunk(
              '### Observations\n\n' +
                Array.from({ length: 16 }, (_, i) => '- Update ' + (i + 1)).join('\n') +
                '\n\n',
            )
            // Keep the turn open until the test has observed both the native
            // selection and the move. This also works on slow CI renderers.
            const deadline = Date.now() + 30_000
            while (!existsSync(process.argv[2]) && Date.now() < deadline)
              await delay(60, null, { signal })
            chunk(
              '- [x] Verify [example.txt](./example.txt)\n- [ ] Inspect the diff\n\n![Local](./example.png)\n\n$E=mc^2$\n\n```diff\n- stale\n+ live\n```',
            )
            chunk(
              [
                '',
                '![Outside](../outside.png) ![Symlink](./link.png) ![Vector](./unsafe.svg)',
                '![Remote](https://images.example.invalid/pixel.png)',
                '[Public link](https://example.invalid/read) [Private link](https://private@example.invalid/)',
                '[Invalid](javascript:void%280%29) [System](file:///etc/passwd)',
                '<img src="https://images.example.invalid/fake" onerror="window.renderedUnsafe=true">',
                '<script>window.renderedUnsafe=true</script>',
              ].join('\n\n'),
            )
          } else {
            chunk('## Integration check\n\n')
            await delay(text.includes('hold-open') ? 20000 : 250, null, { signal })
            chunk('**Both clients** can see the same thread.\n\n')
            await delay(180, null, { signal })
            chunk(
              '| Client | State |\n| --- | --- |\n| Rex | Ready |\n| T3 Code | Connected |\n\n```ts\nconst connected = true;\n```',
            )
          }
        }
        reply(id, { stopReason: 'end_turn' })
      } catch (e) {
        if (!signal.aborted) throw e
        reply(id, { stopReason: 'cancelled' })
      } finally {
        tasks.delete(sessionId)
      }
      return
    }
    default:
      return reply(id)
  }
}
createInterface({ input: process.stdin }).on('line', (line) =>
  processMessage(JSON.parse(line)).catch(() => process.exit(1)),
)
