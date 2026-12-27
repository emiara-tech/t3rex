import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join, dirname, resolve } from 'node:path'
import { copyFile, mkdir, readFile, writeFile, rm } from 'node:fs/promises'
import { stopShell } from './fixtures/shell.ts'
import { isolated, until } from './fixtures/connect.ts'
import { studio } from './fixtures/studio.ts'

const tools = resolve(
  'dist',
  process.platform === 'darwin' ? 'T3RexExperimental.app/Contents/Helpers' : 'T3RexExperimental/bin',
)

test(
  'the workspace recovers processes and pending deliveries without replay',
  { timeout: 120_000 },
  async (t) => {
    const { t3, cwd, options, instanceId, close } = await isolated()
    const root = dirname(cwd)
    const profile = join(root, 'profile')
    const bin = join(root, 'test-helpers')
    const exe = join(bin, 't3rex-core')
    const state = join(profile, 'workspace.json')
    const env = {
      HOME: root,
      SHELL: '/bin/sh',
      PATH: process.env.PATH,
      LANG: 'en_US.UTF-8',
      TMPDIR: process.env.TMPDIR,
      GIT_CONFIG_NOSYSTEM: '1',
      T3REX_CLI: options.cli,
      T3CODE_HOME: options.home,
      T3REX_HOME: profile,
      T3CODE_NO_ANALYTICS: '1',
    }
    let service: ReturnType<typeof studio>
    let shell: string
    t.after(async () => {
      try {
        await service?.stop()
        if (shell) await stopShell(shell)
      } finally {
        await close()
      }
    })
    await mkdir(bin)
    await copyFile(join(tools, 't3rex-core'), exe)
    // Withhold one acknowledgement, after a real T3 dispatch. The crash happens
    // in the copied adapter and is never enabled by a production flag.
    await copyFile(join(tools, 'bridge.cjs'), join(bin, 'adapter.cjs'))
    await writeFile(
      join(bin, 'bridge.cjs'),
      [
        'const forward = process.stdout.write.bind(process.stdout)',
        'process.stdout.write = (line,...rest) => {',
        '  const msg = JSON.parse(line)',
        "  if (msg.nonce === 'lose-ack' && msg.kind === 'ok') process.kill(process.pid,'SIGKILL')",
        '  return forward(line,...rest)',
        '}',
        "require('./adapter.cjs')",
      ].join('\n'),
    )
    service = studio(exe, env)
    const { sessions } = await service.book()
    assert.equal(sessions.length, 0)
    await t.test('only the profile owner can open its store', async () => {
      const second = studio(exe, env)
      try {
        assert.match(
          (await second.wait('lock refusal', (e) => e.op === 'fatal')).message,
          /Another T3Rex/,
        )
      } finally {
        await second.stop()
      }
    })

    const first = await service.book(
      (b) => b.sessions.length === 1,
      service.send({ op: 'open', folder: cwd }),
    )
    shell = Object.keys(first.panes)[0]
    const mount = async () => {
      const from = service.send({ op: 'mount', id: shell, size: { cols: 93, rows: 31 } })
      const attached = await service.wait(
        'existing shell',
        (e) => e.op === 'terminal' && e.id === shell && e.event.type === 'attached',
        from,
      )
      await service.wait('replay boundary', (e) => e.op === 'terminal' && e.event.type === 'live', from)
      return attached.event.pid
    }
    const input = (text: string) => service.send({ op: 'input', id: shell, text: text + '\r' })
    const pid = await mount()
    input('remember=alive; printf "process=%s\\n" "$remember"')
    await until('shell variable', () => !!service.output.get(shell)?.includes('process=alive'))
    input('printf "from-shell" | agent --below "short-reply"')
    const agents = await service.book((b) => Object.keys(b.panes).length === 2)
    const pane = Object.values(agents.panes).find((p) => p.kind === 'agent')!
    const id = pane.id
    assert.match(pane.draft, /from-shell/)
    const ready = await service.agent(
      id,
      (m) => m.kind === 'state' && !!m.project && !!m.ready && m.selection.instanceId === instanceId,
    )
    assert.equal(ready.path, cwd)
    assert.equal(t3.directory.threads.size, 0)

    await t.test('a shell handoff racing with an edit is kept exactly once', async () => {
      input('agent --here "later context"')
      await service.book((b) => !!b.panes[id]?.draft.includes('later context'))
      const mark = service.send({ op: 'draft', id, base: pane.draft, text: 'short-reply' })
      const saved = await service.wait('merged draft', (e) => e.op === 'saved', mark)
      assert.equal(saved.merged, 'short-reply\n\nlater context')
      const from = service.send({ op: 'draft', id, base: 'short', text: 'wrong' })
      const conflict = await service.wait('concurrent edit', (e) => e.op === 'saveFailed', from)
      assert.equal(conflict.stored, saved.merged)
      assert.equal(t3.directory.threads.size, 0)
    })
    const submit = (text: string, nonce: string, thread: string | null = null) =>
      service.send({
        op: 'action',
        id,
        data: {
          kind: 'send',
          thread,
          nonce,
          text,
          checkout: cwd,
          selection: ready.selection,
          runtime: ready.runtime,
          interaction: ready.interaction,
        },
      })
    const write = async (text: string, base = '') => {
      const mark = service.send({ op: 'draft', id, text, base })
      const ack = await service.wait(
        'durable draft',
        (e) => e.op === 'saved' || e.op === 'saveFailed',
        mark,
      )
      assert.equal(ack.op, 'saved')
      assert.ok(!ack.merged)
    }
    const failed = await service.agent(id, (m) => m.nonce === 'stale', submit('short-reply', 'stale'))
    assert.equal(failed.kind, 'error')
    assert.equal(t3.directory.threads.size, 0)
    const initial = submit('short-reply\n\nlater context', 'first')
    await write('second short-reply', 'short-reply\n\nlater context')
    assert.equal((await service.agent(id, (m) => m.nonce === 'first', initial)).kind, 'ok')
    const done = await service.agent(
      id,
      (m) => !!m.thread && !!m.ready && !m.working && !!m.rows?.some((r) => r.text === 'OK'),
      initial,
    )
    const thread = done.thread!
    assert.equal(JSON.parse(await readFile(state, 'utf8')).panes[id].draft, 'second short-reply')
    await until('a single server thread', () => t3.directory.threads.size === 1)
    assert.equal(t3.directory.threads.get(thread)?.title, 'short-reply')
    t3.open(thread)
    const count = () => t3.timeline?.rows.filter((r) => r.type === 'user_message').length

    await t.test('losing the adapter after sending requires manual review', async () => {
      const mark = submit('second short-reply', 'lose-ack', thread)
      await service.agent(id, (m) => m.kind === 'offline', mark)
      const recovering = await service.book((b) => b.panes[id].unconfirmed, mark)
      assert.equal(recovering.panes[id].draft, 'second short-reply')
      const from = service.events.length
      await service.agent(id, (m) => m.thread === thread && !!m.ready && !m.working, from)
      await until('two real turns', () => count() === 2)
      const retry = await service.agent(
        id,
        (m) => m.nonce === 'duplicate',
        submit('second short-reply', 'duplicate', thread),
      )
      assert.equal(retry.kind, 'error')
      assert.match(retry.message, /History/)
    })
    await t.test(
      'killing and relaunching the service restores the precise process, draft and thread',
      async () => {
        await service.stop('SIGKILL')
        service = studio(exe, env)
        const restored = await service.book()
        assert.equal(restored.panes[id].thread, thread)
        assert.equal(restored.panes[id].unconfirmed, true)
        assert.equal(restored.panes[id].draft, 'second short-reply')
        assert.equal(await mount(), pid)
        assert.match(service.output.get(shell)!, /process=alive/)
        input('printf "resumed=%s\\n" "$remember"')
        await until(
          'reattached shell state',
          () => !!service.output.get(shell)?.includes('resumed=alive'),
        )
        await service.agent(
          id,
          (m) =>
            m.thread === thread &&
            !!m.ready &&
            m.rows?.filter((r) => r.type === 'user_message').length === 2,
        )
        await service.book((b) => !b.panes[id].unconfirmed, service.send({ op: 'reviewed', id }))
        await write('Saved ✓', 'second short-reply')
        const mark = service.send({ op: 'sync' })
        await service.book((b) => b.panes[id].draft === 'Saved ✓', mark)
        await service.agent(id, (m) => m.thread === thread && !!m.ready, mark)
        assert.equal(await mount(), pid)
        assert.equal(count(), 2)
        assert.equal(t3.directory.threads.size, 1)
      },
    )
    await t.test('a failed disk write keeps the prior file and can be retried', async () => {
      // A directory blocks atomic rename, even when running under a privileged CI user.
      const backup = join(profile, 'workspace.previous.json')
      await rm(backup)
      await mkdir(backup)
      const mark = service.send({ op: 'draft', id, text: 'newer', base: 'Saved ✓' })
      const result = await service.wait('failed save', (e) => e.op === 'saveFailed', mark)
      assert.equal(result.stored, 'Saved ✓')
      assert.equal(JSON.parse(await readFile(state, 'utf8')).panes[id].draft, 'Saved ✓')
      await rm(backup, { recursive: true })
      await write('newer', 'Saved ✓')
      assert.equal(JSON.parse(await readFile(state, 'utf8')).panes[id].draft, 'newer')
      assert.equal(count(), 2)
    })
  },
)
