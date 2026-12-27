import { test } from 'node:test'
import assert from 'node:assert/strict'
import { dirname, join, resolve } from 'node:path'
import { readFile } from 'node:fs/promises'
import { isolated, until } from './fixtures/connect.ts'
import { studio } from './fixtures/studio.ts'
import { decodeFrame, type Decoded } from '../src/t3/frames.ts'

test(
  'the shared agent service uses T3’s Codex, Claude and Vibe transports',
  { timeout: 120_000 },
  async (t) => {
    const { t3, cwd, options, instanceId, close, witness } = await isolated(true)
    const home = dirname(cwd)
    const tools = resolve(
      'dist',
      process.platform === 'darwin' ? 'T3RexExperimental.app/Contents/Helpers' : 'T3RexExperimental/bin',
    )
    const service = studio(join(tools, 't3rex-core'), {
      HOME: home,
      PATH: process.env.PATH,
      LANG: 'en_US.UTF-8',
      TMPDIR: process.env.TMPDIR,
      T3REX_CLI: options.cli,
      T3CODE_HOME: options.home,
      T3REX_HOME: join(home, 'workspace'),
      T3CODE_NO_ANALYTICS: '1',
    })
    const calls = () => readFile(witness, 'utf8')
    t.after(async () => {
      try {
        await service.stop()
      } finally {
        await close()
      }
    })
    // Require evidence from both private executables before submitting anything.
    await until(
      'fixture discovery',
      async () => {
        const methods = await calls()
        return (
          methods.includes('codex model/list') && methods.includes('claude control_request/initialize')
        )
      },
      30000,
    )
    const agents = [
      {
        driver: 'codex',
        id: 'codex',
        model: 't3rex-codex-fixture',
        label: 'Codex',
        call: 'codex turn/start',
      },
      {
        driver: 'claudeAgent',
        id: 'claudeAgent',
        model: 't3rex-claude-fixture',
        label: 'Claude',
        call: 'claude user',
      },
      { driver: 'acpRegistry', id: instanceId, model: 'local', label: 'Vibe' },
    ]
    const first = await service.book(
      (b) => !!b.sessions.length,
      service.send({ op: 'open', folder: cwd, kind: 'agent' }),
    )
    const source = Object.keys(first.panes)[0]
    assert.equal(first.panes[source].kind, 'agent')
    const paneIds = [source]
    for (const place of ['split', 'below']) {
      const next = await service.book(
        (b) => Object.keys(b.panes).length === paneIds.length + 1,
        service.send({ op: 'add', kind: 'agent', source, place }),
      )
      paneIds.push(Object.keys(next.panes).find((id) => !paneIds.includes(id))!)
    }
    const threads = new Set<string>()
    for (const [index, entry] of agents.entries()) {
      await t.test(entry.label + ' in an agent pane', async () => {
        const id = paneIds[index]
        const view = await service.agent(
          id,
          (m) =>
            m.kind === 'state' &&
            !!m.ready &&
            !!m.providers?.some(
              (p) =>
                p.id === entry.id &&
                p.driver === entry.driver &&
                p.ready &&
                p.models.some((o) => o.slug === entry.model),
            ),
        )
        const provider = view.providers.find((p) => p.id === entry.id)!
        assert.match(provider.name, /fixture/i)
        assert.equal(view.path, cwd)
        assert.equal(view.thread, null)
        const selection = { instanceId: entry.id, model: entry.model }
        const text = 'fixture-' + entry.label.toLowerCase()
        const mark = service.send({ op: 'draft', id, text, base: '' })
        await service.wait('saved prompt', (e) => e.id === id && e.op === 'saved', mark)
        const begin = service.send({
          op: 'action',
          id,
          data: {
            kind: 'send',
            text,
            nonce: text,
            selection,
            thread: null,
            checkout: cwd,
            runtime: 'approval-required',
            interaction: 'default',
          },
        })
        const response = await service.agent(id, (m) => m.nonce === text, begin)
        assert.equal(response.kind, 'ok', response.message)
        const result = await service.agent(
          id,
          (m) =>
            !!m.thread &&
            m.kind === 'state' &&
            !!m.ready &&
            !m.working &&
            (m.rows?.some((r) => r.text?.includes('local adapter response.')) === true ||
              m.status === 'Failed'),
          begin,
        )
        const answer = result.rows?.find((r) => r.type === 'assistant_message')
        assert.equal(answer?.text, '**' + entry.label + '** local adapter response.', result.lastError)
        assert.equal(result.selection.instanceId, selection.instanceId)
        assert.equal(result.selection.model, selection.model)
        assert.equal(result.runtime, 'approval-required')
        assert.ok(!threads.has(result.thread!))
        threads.add(result.thread!)
        if (entry.call) assert.ok((await calls()).includes(entry.call))
        await until(
          'authoritative thread',
          () => t3.directory.threads.get(result.thread!)?.status === 'completed',
        )
      })
    }
    assert.equal(threads.size, 3)
    assert.equal(t3.directory.threads.size, 3)
    await t.test('Codex question and command output survive the provider round trip', async () => {
      const id = paneIds[0]
      const thread = [...t3.directory.threads.values()].find(
        (v) => v.modelSelection.model === agents[0].model,
      )!
      assert.equal(thread.modelSelection.instanceId, 'codex')
      assert.ok(threads.has(thread.id))
      t3.open(thread.id)
      await t3.send(thread, 'fixture-question')
      const view = await service.agent(id, (m) => !!m.pending?.length || m.status === 'Failed')
      const question = view.pending?.[0]
      assert.equal(question?.type, 'question', view.lastError)
      assert.ok(question?.request)
      const data = {
        thread: thread.id,
        checkout: cwd,
        request: question.request,
        kind: 'answer',
        nonce: 'answers',
        answers: {
          choice: { selectedOptionValues: ['Inspect'] },
          note: { customAnswer: 'local only' },
        },
      }
      const mark = service.send({ op: 'action', id, data })
      const response = await service.agent(id, (e) => e.nonce === data.nonce, mark)
      assert.equal(response.kind, 'ok', response.message)
      await until('verified Codex reply', () => t3.timeline?.lastAnswer === 'Fixture answers verified.')
      assert.ok((await calls()).includes('codex answers/verified'))
      const command = t3.timeline!.rows.find(
        (r) => r.type === 'command_execution' && r.input === 'show-fixture-output',
      )
      assert.ok(command)
      const full = await t3.item(thread.id, command.id)
      assert.equal(full?.exitCode, 0)
      assert.ok(String(full?.output).endsWith('complete ✓'))
      const inspect = (item: string) =>
        service.send({
          op: 'action',
          id,
          data: { kind: 'item', item, nonce: item, thread: thread.id },
        })
      const more = await service.agent(id, (m) => m.kind === 'item', inspect(command.id))
      assert.ok(more.text?.includes('complete ✓'))
      const hidden = t3.timeline!.rows.find((r) => r.type === 'user_input_request')!
      const blocked = await service.agent(id, (m) => m.nonce === hidden.id, inspect(hidden.id))
      assert.equal(blocked.kind, 'error')
      assert.equal(blocked.text, undefined)
    })
    await t.test('long replies travel as updates to a single visible row', async () => {
      const id = paneIds[2]
      const thread = [...t3.directory.threads.values()].find(
        (v) => v.modelSelection.instanceId === instanceId,
      )!
      assert.ok(threads.has(thread.id))
      const subscribe = () => service.send({ op: 'action', id, data: { kind: 'stream' } })
      const first = await service.agent(id, (m) => !!m.frame && !m.base, subscribe())
      assert.equal(first.thread, thread.id)
      assert.ok(first.frame)
      let current: Decoded | undefined = decodeFrame(undefined, { ...first, frame: first.frame })
      assert.ok(current)
      // Other directory events may arrive between the base and the test
      // observer waking up. Decode every frame that follows this exact base.
      let index = service.events.findIndex((event) => event.data === first) + 1
      assert.ok(index > 0)
      await t3.send(thread, 'fixture-stream')
      let bytes = 0,
        expanded = 0,
        count = 0
      await until('entire streamed response', () => {
        for (; index < service.events.length; index++) {
          const e = service.events[index]
          if (e.id !== id || e.data?.kind !== 'state') continue
          const data = e.data
          assert.ok(data.frame)
          current = decodeFrame(current, { ...data, frame: data.frame })
          assert.ok(current)
          count++
          bytes += Buffer.byteLength(JSON.stringify(e))
          expanded += Buffer.byteLength(
            JSON.stringify({ ...e, data: { ...data, base: undefined, change: undefined, ...current } }),
          )
          // A completed response can precede T3's checkpoint for the same
          // turn. Compare the transcript after both updates reach the pane.
          if (
            !data.working &&
            (data.changes ?? 0) >= 2 &&
            current.rows.some((r) => r.text?.endsWith('end-of-stream'))
          )
            return true
        }
        return false
      })
      const answer = current.rows.filter((r) => r.text?.includes('Block 1 🌱'))
      assert.equal(answer.length, 1)
      assert.equal(answer[0].text!.match(/Block \d+ 🌱/gu)?.length, 18)
      t.diagnostic(count + ' frames, ' + bytes + ' bytes, ' + expanded + ' bytes as full snapshots')
      assert.ok(bytes < expanded)
      const fresh = await service.agent(id, (m) => !!m.frame && !m.base, subscribe())
      assert.notEqual(fresh.frame, current.frame)
      assert.deepEqual(fresh.rows, current.rows)
      assert.deepEqual(fresh.providers, current.providers)
    })
    await t.test('a malformed provider character cannot drop a conversation frame', async () => {
      const id = paneIds[2]
      const thread = [...t3.directory.threads.values()].find(
        (v) => v.modelSelection.instanceId === instanceId,
      )!
      assert.ok(threads.has(thread.id))
      const start = service.events.length
      await t3.send(thread, 'fixture-unicode')
      await service.agent(id, (m) => m.kind === 'state' && !m.working && (m.changes ?? 0) >= 3, start)
      const snapshot = await service.agent(
        id,
        (m) => !!m.frame && !m.base && !!m.rows?.some((r) => r.text?.includes('Malformed')),
        service.send({ op: 'action', id, data: { kind: 'stream' } }),
      )
      assert.equal(
        snapshot.rows?.find((r) => r.text?.includes('Malformed'))?.text,
        'Malformed \ufffd followed by literal \\ud800 and 🌱',
      )
    })
  },
)
