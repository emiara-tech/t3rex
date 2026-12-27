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
]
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
      return reply(id, { sessionId, models, configOptions: options })
    case 'session/set_config_option':
      return reply(id, { configOptions: options.map((o) => ({ ...o, currentValue: params.value })) })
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
        if (text.includes('short-reply')) {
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
            // Keep the turn open until the test has observed both the native
            // selection and the move. This also works on slow CI renderers.
            const deadline = Date.now() + 30_000
            while (!existsSync(process.argv[2]) && Date.now() < deadline)
              await delay(60, null, { signal })
            chunk(
              '- [x] Verify [example.txt](./example.txt)\n- [ ] Inspect the diff\n\n![Local](./example.png)\n\n$E=mc^2$\n\n```diff\n- stale\n+ live\n```',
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
