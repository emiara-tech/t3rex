// Deterministic local peers for the two CLI transports used by T3. They never
// spawn a model or evaluate a tool. Only method names go to the test witness.
import { randomUUID } from 'node:crypto'
import { appendFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'
const [driver, witness, ...args] = process.argv.slice(2)
const write = (message) => process.stdout.write(JSON.stringify(message) + '\n')
const record = (method) => appendFileSync(witness, driver + ' ' + method + '\n')
const codex = driver === 'codex'
const version = codex ? '0.179.0' : '2.1.353'
const scope = 't3rex-' + driver + '-fixture'
if (args.includes('--version') || args.includes('-v')) {
  record('version')
  console.log(codex ? 'codex-cli ' + version : version + ' (Claude Code)')
} else if (args[0] === 'auth' || args[0] === 'login') {
  record('auth')
  if (codex) console.log('Logged in using ChatGPT')
  else write({ loggedIn: true, authMethod: 'claude.ai', subscriptionType: 'pro' })
} else if (codex && args.includes('app-server')) {
  record('app-server')
  let thread, pendingQuestion
  for await (const line of createInterface({ input: process.stdin })) {
    const { method, params = {}, id, result } = JSON.parse(line)
    if (!method) {
      if (pendingQuestion && id === pendingQuestion.id) {
        const { finish } = pendingQuestion
        pendingQuestion = undefined
        const ok =
          result?.answers?.choice?.answers?.[0] === 'Inspect' &&
          result?.answers?.note?.answers?.[0] === 'local only'
        record(ok ? 'answers/verified' : 'answers/mismatch')
        await finish(ok ? 'Fixture answers verified.' : 'Unexpected fixture answers.')
      }
      continue
    }
    record(method)
    if (id === undefined) continue
    const reply = (result) => write({ id, result })
    const emit = (method, params) => write({ method, params })
    switch (method) {
      case 'initialize':
        reply({
          platformFamily: 'unix',
          platformOs: process.platform,
          userAgent: 'fixture/' + version,
          codexHome: process.env.CODEX_HOME || process.env.HOME,
        })
        break
      case 'account/read':
        reply({ account: null, requiresOpenaiAuth: false })
        break
      case 'model/list':
        reply({
          data: [
            {
              id: scope,
              model: scope,
              hidden: false,
              displayName: 'Codex fixture',
              description: 'Local test model',
              isDefault: true,
              defaultReasoningEffort: 'medium',
              supportedReasoningEfforts: [{ reasoningEffort: 'medium', description: 'Medium' }],
            },
          ],
          nextCursor: null,
        })
        break
      case 'config/read':
        reply({ config: {}, origins: {} })
        break
      case 'thread/start':
      case 'thread/resume': {
        const cwd = params.cwd || process.cwd(),
          now = Math.floor(Date.now() / 1000)
        const tid = params.threadId || randomUUID()
        thread = {
          id: tid,
          sessionId: tid,
          cwd,
          model: scope,
          modelProvider: 'openai',
          turns: [],
          preview: '',
          ephemeral: false,
          createdAt: now,
          updatedAt: now,
          recencyAt: now,
          cliVersion: version,
          status: { type: 'idle' },
          source: 'vscode',
          originator: 'fixture',
          canAcceptDirectInput: true,
          historyMode: 'paginated',
          environments: [{ environmentId: 'local', cwd, runtimeWorkspaceRoots: [cwd] }],
          path: null,
          extra: null,
          parentThreadId: null,
          forkedFromId: null,
          projectId: null,
          section: null,
          sectionEnteredAt: null,
          threadSource: null,
          gitInfo: null,
          name: null,
          daybreakEnabled: null,
          reasoningEffort: null,
          agentNickname: null,
          agentRole: null,
        }
        reply({
          thread,
          cwd,
          model: scope,
          modelProvider: 'openai',
          serviceTier: null,
          disabledPluginIds: [],
          runtimeWorkspaceRoots: [cwd],
          instructionSources: [],
          approvalPolicy: 'on-request',
          approvalsReviewer: 'user',
          sandbox: {
            type: 'workspaceWrite',
            writableRoots: [],
            networkAccess: false,
            excludeTmpdirEnvVar: false,
            excludeSlashTmp: false,
          },
          activePermissionProfile: { id: ':workspace', extends: null },
          reasoningEffort: null,
          multiAgentMode: 'explicitRequestOnly',
        })
        emit('thread/started', { thread })
        break
      }
      case 'thread/read':
        reply({ thread })
        break
      case 'turn/start': {
        const threadId = params.threadId
        const turn = {
          id: randomUUID(),
          items: [],
          itemsView: 'notLoaded',
          status: 'inProgress',
          startedAt: null,
          completedAt: null,
          durationMs: null,
          error: null,
        }
        const refs = { threadId, turnId: turn.id }
        reply({ turn })
        emit('turn/started', { threadId, turn })
        const finish = async (text) => {
          const assistant = {
            type: 'agentMessage',
            id: randomUUID(),
            text: '',
            phase: 'final_answer',
            memoryCitation: null,
          }
          emit('item/started', { ...refs, item: assistant, startedAtMs: Date.now() })
          emit('item/agentMessage/delta', { ...refs, itemId: assistant.id, delta: text })
          await delay(75)
          emit('item/completed', { ...refs, item: { ...assistant, text }, completedAtMs: Date.now() })
          emit('turn/completed', { threadId, turn: { ...turn, status: 'completed' } })
        }
        if (params.input?.some((part) => part.text?.includes('fixture-question'))) {
          const command = {
            type: 'commandExecution',
            id: randomUUID(),
            command: 'show-fixture-output',
            commandActions: [],
            cwd: thread.cwd,
            status: 'inProgress',
          }
          emit('item/started', { ...refs, item: command, startedAtMs: Date.now() })
          const aggregatedOutput = 'fixture rows\n'.repeat(2400) + '<img onerror="bad"> complete ✓'
          emit('item/completed', {
            ...refs,
            item: { ...command, aggregatedOutput, status: 'completed', exitCode: 0, durationMs: 25 },
            completedAtMs: Date.now(),
          })
          pendingQuestion = { id: randomUUID(), finish }
          write({
            method: 'item/tool/requestUserInput',
            id: pendingQuestion.id,
            params: {
              ...refs,
              isBlocking: true,
              itemId: randomUUID(),
              questions: [
                {
                  id: 'choice',
                  header: 'Next step',
                  question: 'How should the fixture proceed?',
                  options: [
                    { label: 'Inspect', description: 'Review the sample' },
                    { label: 'Skip', description: 'Skip the sample' },
                  ],
                },
                { id: 'note', header: 'Note', question: 'Which scope?', options: [] },
              ],
            },
          })
          break
        }
        await finish('**Codex** local adapter response.')
        break
      }
      default:
        reply({ data: [], nextCursor: null })
    }
  }
} else if (!codex && args.includes('stream-json')) {
  record('stream-json')
  const session_id = args.includes('--session-id')
    ? args[args.indexOf('--session-id') + 1]
    : randomUUID()
  const emit = (message) => write({ session_id, uuid: randomUUID(), ...message })
  const model = args.includes('--model') ? args[args.indexOf('--model') + 1] : scope
  const usage = {
    input_tokens: 1,
    output_tokens: 5,
    cache_creation_input_tokens: 0,
    cache_read_input_tokens: 0,
  }
  for await (const line of createInterface({ input: process.stdin })) {
    const { type, request_id, request } = JSON.parse(line)
    record(type + (request?.subtype ? '/' + request.subtype : ''))
    if (type === 'control_request') {
      write({
        type: 'control_response',
        response: {
          subtype: 'success',
          request_id,
          response: {
            commands: [],
            agents: [],
            models: [{ value: scope, displayName: 'Claude fixture', description: 'Local test model' }],
            account: { subscriptionType: 'pro' },
            output_style: 'default',
            available_output_styles: ['default'],
            ...(request.subtype === 'mcp_status' ? { mcpServers: [] } : {}),
            ...(request.subtype === 'mcp_set_servers' ? { added: [], removed: [], errors: {} } : {}),
          },
        },
      })
    } else if (type === 'user') {
      emit({
        type: 'system',
        subtype: 'init',
        agents: [],
        apiKeySource: 'none',
        claude_code_version: version,
        cwd: process.cwd(),
        tools: [],
        mcp_servers: [],
        model,
        permissionMode: 'default',
        slash_commands: [],
        output_style: 'default',
        skills: [],
        plugins: [],
        fast_mode_state: 'off',
      })
      const text = '**Claude** local adapter response.'
      emit({
        type: 'assistant',
        parent_tool_use_id: null,
        message: {
          id: randomUUID(),
          type: 'message',
          role: 'assistant',
          model,
          content: [{ type: 'text', text }],
          stop_reason: 'end_turn',
          stop_sequence: null,
          usage,
        },
      })
      await delay(75)
      emit({
        type: 'result',
        subtype: 'success',
        is_error: false,
        duration_ms: 75,
        duration_api_ms: 0,
        num_turns: 1,
        result: text,
        stop_reason: 'end_turn',
        total_cost_usd: 0,
        usage,
        modelUsage: {},
        permission_denials: [],
      })
    }
  }
} else {
  record('probe')
  write({})
}
