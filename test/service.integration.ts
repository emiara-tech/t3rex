import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join, dirname, resolve } from 'node:path'
import { copyFile, mkdir, readFile, readdir, rename, writeFile, rm } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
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
    const cli = join(root, 'observe-cli')
    await writeFile(
      cli,
      [
        '#!/bin/sh',
        'if [ "$1 $2 $3" = "auth session issue" ]; then',
        '  for scope do',
        '    case "$scope" in orchestration:read|orchestration:operate) echo "$scope" >> "$HOME/scopes";; esac',
        '  done',
        'fi',
        'if [ "$1 $2 $3" = "auth session revoke" ]; then echo revoked >> "$HOME/scopes"; fi',
        'exec "$FIXTURE_CLI" "$@"',
        '',
      ].join('\n'),
      { mode: 0o700 },
    )
    const env = {
      HOME: root,
      SHELL: '/bin/sh',
      PATH: process.env.PATH,
      LANG: 'en_US.UTF-8',
      TMPDIR: process.env.TMPDIR,
      GIT_CONFIG_NOSYSTEM: '1',
      T3REX_CLI: cli,
      FIXTURE_CLI: options.cli,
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
    const scripts = process.platform === 'darwin' ? join(tools, '../Resources/Studio') : tools
    await copyFile(join(scripts, 'bridge.cjs'), join(bin, 'adapter.cjs'))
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
    await t.test(
      'the project picker works without an agent pane and only requests read access',
      async () => {
        const projects = await service.wait(
          'project directory',
          (e) => e.op === 'projects',
          service.send({ op: 'projects' }),
        )
        assert.ok(
          projects.locations?.some((v) => v.path === cwd && !v.worktree && !v.count),
          projects.message,
        )
        assert.equal(await readFile(join(root, 'scopes'), 'utf8'), 'orchestration:read\nrevoked\n')
        assert.equal(t3.directory.threads.size, 0)
        assert.equal((await service.book()).sessions.length, 0)
      },
    )
    await t.test(
      'setup inspects offline and releases temporary read access before replying',
      async () => {
        const scopes = () => readFile(join(root, 'scopes'), 'utf8')
        let expected = await scopes()
        for (const check of ['inspect', 'connect', 'refresh']) {
          const ticket = randomUUID()
          const reply = await service.wait(
            'setup ' + check,
            (e) => e.op === 'setup' && e.ticket === ticket,
            service.send({ op: 'setup', check, ticket }),
          )
          assert.equal(reply.report?.state, check === 'inspect' ? 'running' : 'connected')
          if (check !== 'inspect') {
            expected += 'orchestration:read\nrevoked\n'
            assert.ok(reply.report?.providers?.some((p) => p.id === instanceId && p.status === 'ready'))
          }
          assert.equal(await scopes(), expected)
        }
        assert.equal(t3.directory.threads.size, 0)
        assert.equal(t3.directory.projects.size, 1)
        assert.equal((await service.book()).sessions.length, 0)
      },
    )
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
    await t.test('editing a full draft survives JSON expansion and rejects overflow', async () => {
      const base = 'short-reply\n\nlater context'
      const full = '\x1b'.repeat(512 * 1024)
      const next = full.slice(1) + 'Z'
      await write(full, base)
      await write(next, full)
      const mark = service.send({ op: 'draft', id, text: next + 'λ', base: next })
      const conflict = await service.wait('draft limit', (e) => e.op === 'saveFailed', mark)
      assert.ok(conflict.stored === next)
      await write(base, next)
      assert.equal(t3.directory.threads.size, 0)
    })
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
    await t.test(
      'a shell handoff retries in the running workspace after a storage failure',
      async () => {
        const backup = join(profile, 'workspace.previous.json')
        const inbox = join(profile, 'inbox')
        await rm(backup)
        await mkdir(backup)
        const mark = input('printf "unsent after retry" | agent --here')
        await service.wait(
          'retry notice',
          (e) => e.op === 'notice' && e.message.includes('Retrying automatically'),
          mark,
        )
        assert.equal((await readdir(inbox)).length, 1)
        assert.equal(JSON.parse(await readFile(state, 'utf8')).panes[id].draft, 'newer')
        await rm(backup, { recursive: true })
        const applied = await service.book(
          (b) => b.panes[id]?.draft.includes('unsent after retry'),
          mark,
        )
        assert.equal(applied.panes[id].draft, 'newer\n\nunsent after retry')
        assert.deepEqual(await readdir(inbox), [])
        assert.equal(count(), 2)
      },
    )
    await t.test(
      'a new linked worktree stays bound through discovery, delivery and opening a shell',
      async () => {
        const topic = join(root, 'topic checkout')
        const subdir = join(topic, 'inside')
        execFileSync('git', ['worktree', 'add', '-q', '-b', 'linked-fixture', topic, 'HEAD'], {
          cwd,
          env,
        })
        await mkdir(subdir)
        input('cd "../topic checkout/inside" && agent --here short-reply')
        const opened = await service.book((b) => Object.values(b.panes).some((p) => p.folder === subdir))
        const next = Object.values(opened.panes).find((p) => p.folder === subdir)!
        assert.equal(next.kind, 'agent')
        assert.notEqual(next.id, id)
        const view = await service.agent(next.id, (m) => m.kind === 'state' && !!m.ready)
        assert.equal(view.selection.instanceId, instanceId)
        assert.equal(view.path, topic)
        const dispatch = (nonce: string, changes: object = {}) => {
          const mark = service.send({
            op: 'action',
            id: next.id,
            data: {
              kind: 'send',
              thread: null,
              checkout: topic,
              text: 'short-reply',
              nonce,
              selection: view.selection,
              runtime: view.runtime,
              interaction: view.interaction,
              ...changes,
            },
          })
          return service.agent(next.id, (m) => m.nonce === nonce, mark)
        }
        const catalog = await dispatch('catalog', { kind: 'catalog' })
        assert.equal(catalog.kind, 'ok', catalog.message)
        const outside = await dispatch('wrong-folder', { checkout: cwd })
        assert.equal(outside.kind, 'error')
        assert.match(outside.message, /checkout changed/)
        const invalid = await dispatch('wrong-choice', {
          selection: { ...view.selection, options: [{ id: 'unknown', value: true }] },
        })
        assert.equal(invalid.kind, 'error')
        assert.match(invalid.message, /options changed/)
        await rename(subdir, subdir + '.old')
        await mkdir(subdir)
        const stale = await dispatch('stale-directory')
        assert.equal(stale.kind, 'error')
        assert.match(stale.message, /checkout changed/)
        assert.equal(t3.directory.threads.size, 1)
        const from = service.send({ op: 'action', id: next.id, data: { kind: 'retry' } })
        await service.agent(next.id, (m) => m.kind === 'state' && !!m.ready, from)
        const accepted = await dispatch('worktree')
        assert.equal(accepted.kind, 'ok', accepted.message)
        const reply = await service.agent(
          next.id,
          (m) => !!m.thread && !m.working && !!m.rows?.some((r) => r.text === 'OK'),
        )
        assert.equal(reply.path, topic)
        await until(
          'T3 existing worktree',
          () => t3.directory.threads.get(reply.thread!)?.worktreePath === topic,
        )
        const access = await readFile(join(root, 'scopes'), 'utf8')
        const projects = await service.wait(
          'listing an active worktree',
          (e) => e.op === 'projects',
          service.send({ op: 'projects' }),
        )
        assert.ok(projects.locations?.some((v) => v.path === topic && v.worktree && v.count === 1))
        assert.ok(projects.locations?.some((v) => v.path === cwd && !v.worktree && v.count === 1))
        assert.equal(
          await readFile(join(root, 'scopes'), 'utf8'),
          access,
          'Use the existing pane connection',
        )
        const result = await service.book(
          (b) => Object.keys(b.panes).length === 4,
          service.send({
            op: 'add',
            kind: 'shell',
            source: next.id,
            place: 'split',
          }),
        )
        const extra = Object.values(result.panes).find((p) => p.kind === 'shell' && p.id !== shell)!
        assert.equal(extra.folder, topic)
        const saved = service.send({ op: 'draft', id: next.id, base: '', text: 'short-reply' })
        await service.wait('next prompt', (e) => e.op === 'saved' && e.id === next.id, saved)
        const unsafe = await dispatch('obsolete-thread', {
          thread: reply.thread,
          runtime: 'full-access',
        })
        assert.equal(unsafe.kind, 'error')
        assert.match(unsafe.message, /permissions changed/)
        assert.equal(t3.directory.threads.size, 2)
        const image =
          'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
        const preview = async (id: string) => {
          const ticket = randomUUID()
          const from = service.send({ op: 'image', id, path: 'preview.png', ticket })
          return (await service.wait('preview', (e) => e.op === 'image' && e.ticket === ticket, from))
            .url
        }
        assert.ok(!Object.hasOwn(reply, 'media'), 'Directory identity must stay in the service')
        await writeFile(join(topic, 'preview.png'), Buffer.from(image, 'base64'))
        assert.equal(await preview(next.id), 'data:image/png;base64,' + image)
        assert.equal(await preview(extra.id), null, 'An unrelated pane must not authorize an image')
        await rename(topic, topic + '.original')
        await mkdir(topic)
        try {
          await writeFile(join(topic, 'preview.png'), Buffer.from(image, 'base64'))
          assert.equal(await preview(next.id), null, 'Replacement checkout must not supply images')
        } finally {
          await rename(topic, topic + '.replacement')
          await rename(topic + '.original', topic)
        }
      },
    )
  },
)
