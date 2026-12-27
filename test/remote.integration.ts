// A real SSH exchange with a per-test key pair and an unprivileged inetd-mode
// sshd on stdio. There is no listening port or edit to the user's SSH files.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { homedir, userInfo } from 'node:os'
import { isolated, until } from './fixtures/connect.ts'
import { studio } from './fixtures/studio.ts'
import { stopShell } from './fixtures/shell.ts'
import { decodeFrame } from '../src/t3/frames.ts'

const quote = (arg: string) => "'" + arg.replaceAll("'", "'\\''") + "'"

test(
  'SSH reconnect restores the remote shell, checkout, agent thread and draft',
  { timeout: 120_000 },
  async (t) => {
    assert.equal(process.platform, 'linux')
    assert.notEqual(process.getuid!(), 0)
    const { t3, cwd, options, close, instanceId } = await isolated()
    const base = dirname(cwd)
    const profile = join(base, 'remote')
    const local = join(base, 'local')
    const bin = resolve('dist/T3RexExperimental/bin')
    const core = join(bin, 't3rex-core')
    let svc: ReturnType<typeof studio> | undefined
    let id: string | undefined
    const work = await mkdtemp(join(homedir(), '.t3rex-ssh-fixture-'))
    const path = (name: string) => join(work, name)
    const log = path('sshd.log')
    t.after(async () => {
      try {
        await svc?.stop()
        if (id) await stopShell(id)
      } finally {
        if (t.passed === false && existsSync(log)) {
          const problem = (await readFile(log, 'utf8'))
            .split('\n')
            .filter((x) => /error|refused|fatal|invalid|denied/i.test(x))
            .slice(-3)
          if (problem.length) t.diagnostic(problem.join('\n').replaceAll(work, '[fixture]'))
        }
        await rm(work, { recursive: true, force: true })
        await close()
      }
    })
    const sshd = ['/usr/sbin/sshd', '/usr/bin/sshd'].find(existsSync)
    assert.ok(sshd, 'Install the OpenSSH server binary in the test guest.')
    for (const name of ['host', 'client']) {
      execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', 't3rex-test', '-f', path(name)])
    }
    const fake = join(cwd, "project '$(echo ignored)'")
    await mkdir(fake)
    const client = path('client.conf')
    const server = path('server.conf')
    const entry = path('entry.sh')
    await writeFile(path('trusted'), 'rex-fixture ' + (await readFile(path('host.pub'), 'utf8')))
    await writeFile(
      entry,
      [
        '#!/bin/sh',
        'set -eu',
        '[ "$SSH_ORIGINAL_COMMAND" = "exec t3rex-core remote-v1" ]',
        '[ -z "${SSH_AUTH_SOCK:-}" ]',
        '[ -z "${DISPLAY:-}" ]',
        'exec env -i PATH=' +
          quote(bin + ':' + dirname(process.execPath) + ':/usr/bin:/bin') +
          ' HOME=' +
          quote(base) +
          ' SHELL=/bin/sh LANG=C.UTF-8 T3REX_HOME=' +
          quote(profile) +
          ' T3CODE_NO_ANALYTICS=1 T3CODE_HOME=' +
          quote(options.home) +
          ' T3REX_CLI=' +
          quote(options.cli) +
          ' t3rex-core remote-v1',
      ].join('\n') + '\n',
      { mode: 0o700 },
    )
    await writeFile(
      server,
      [
        'HostKey "' + path('host') + '"',
        'AuthorizedKeysFile "' + path('client.pub') + '"',
        'AllowUsers ' + userInfo().username,
        'AuthenticationMethods publickey',
        'PasswordAuthentication no',
        'KbdInteractiveAuthentication no',
        'PermitTTY no',
        'DisableForwarding yes',
        'X11Forwarding no',
        'PermitUserRC no',
        'ForceCommand ' + quote(entry),
      ].join('\n') + '\n',
    )
    await writeFile(
      client,
      [
        'Host rex-fixture',
        '  IdentityFile "' + path('client') + '"',
        '  UserKnownHostsFile "' + path('trusted') + '"',
        '  GlobalKnownHostsFile /dev/null',
        '  IdentitiesOnly yes',
        '  UpdateHostKeys no',
        '  ProxyCommand ' + sshd + ' -i -f ' + quote(server) + ' -E ' + quote(log),
      ].join('\n') + '\n',
    )
    const env = {
      PATH: process.env.PATH,
      HOME: base,
      SHELL: '/bin/sh',
      LANG: 'C.UTF-8',
      T3REX_HOME: local,
      T3REX_SSH: 'rex-fixture',
      T3REX_SSH_CONFIG: client,
      T3REX_OPEN: fake,
    }
    const connect = async (resume = false) => {
      const session = studio(core, env, [resume ? 'reattach' : 'studio'])
      svc = session
      const event = await session.wait('SSH handshake', (e) => ['book', 'fatal'].includes(e.op))
      assert.equal(event.op, 'book', event.message)
      assert.equal(event.remote, 'rex-fixture')
      assert.equal(event.platform, 'linux')
      assert.equal(existsSync(local), false)
      assert.equal(existsSync(join(profile, 'workspace.json')), true)
      return session
    }
    let session = await connect()
    const original = await session.book()
    id = Object.keys(original.panes)[0]
    const shell = id
    assert.equal(original.panes[id].folder, fake)
    const attach = async () => {
      const mark = session.send({ op: 'mount', id: shell, size: { cols: 107, rows: 26 } })
      const meta = await session.wait(
        'attached remote PTY',
        (e) => e.op === 'terminal' && e.event.type === 'attached',
        mark,
      )
      await session.wait(
        'end of remote replay',
        (e) => e.op === 'terminal' && e.event.type === 'live',
        mark,
      )
      return meta.event.pid
    }
    const pid = await attach()
    const input = (text: string) => session.send({ op: 'input', id: shell, text: text + '\r' })
    input('remote_state=survived; cd ..; printf "from-remote" | agent --below "short-reply"')
    const book = await session.book((b) => Object.keys(b.panes).length === 2)
    const agent = Object.values(book.panes).find((p) => p.kind === 'agent')!
    assert.equal(agent.folder, cwd)
    assert.equal(agent.draft, 'short-reply\n\nfrom-remote')
    const ready = await session.agent(
      agent.id,
      (m) => m.kind === 'state' && !!m.ready && m.selection.instanceId === instanceId,
    )
    assert.equal(ready.path, cwd)
    assert.equal(t3.directory.threads.size, 0)
    const mark = session.send({
      op: 'action',
      id: agent.id,
      data: {
        kind: 'send',
        thread: null,
        nonce: 'direct',
        text: agent.draft,
        checkout: cwd,
        selection: ready.selection,
        runtime: ready.runtime,
        interaction: ready.interaction,
      },
    })
    const sent = await session.agent(agent.id, (m) => m.nonce === 'direct', mark)
    assert.equal(sent.kind, 'ok', sent.message)
    const reply = await session.agent(
      agent.id,
      (m) => !!m.thread && !m.working && !!m.rows?.some((r) => r.text === 'OK'),
      mark,
    )
    const draft = 'keep this unsent over SSH'
    const from = session.send({ op: 'draft', id: agent.id, base: '', text: draft })
    await session.wait('remote draft write', (e) => e.op === 'saved', from)
    // Switch a live session to the same protocol used by the graphical pane.
    // Losing its base and reloading the WebKit client must force a fresh frame.
    const start = session.send({ op: 'action', id: agent.id, data: { kind: 'stream' } })
    const complete = await session.agent(agent.id, (m) => !!m.frame && !m.base, start)
    assert.ok(complete.frame)
    await t3.rename(reply.thread!, 'Updated over SSH')
    const update = await session.agent(agent.id, (m) => m.base === complete.frame, start)
    assert.ok(update.frame)
    assert.equal(decodeFrame(undefined, { ...update, frame: update.frame }), undefined)
    const sync = session.send({ op: 'sync' })
    const reset = await session.agent(agent.id, (m) => !!m.frame && !m.base, sync)
    assert.ok(reset.frame)
    assert.notEqual(reset.frame, complete.frame)
    const rendered = decodeFrame(undefined, { ...reset, frame: reset.frame })
    assert.ok(rendered?.rows.some((r) => r.text === 'OK'))
    const synced = await session.book((b) => b.panes[agent.id]?.draft === draft, sync)
    assert.equal(synced.panes[agent.id].thread, reply.thread)
    assert.equal(await attach(), pid)
    await session.stop('SIGKILL')
    // The writer is released when sshd propagates channel EOF.
    await until('remote writer exit', () => {
      try {
        execFileSync('flock', ['-n', join(profile, 'workspace.lock'), 'true'], { stdio: 'ignore' })
        return true
      } catch {
        return false
      }
    })
    env.T3REX_OPEN = join(base, 'nonexistent-stale-launch-path')
    session = await connect(true)
    const restored = await session.book()
    assert.equal(restored.panes[agent.id].draft, draft)
    assert.equal(restored.panes[agent.id].thread, reply.thread)
    assert.equal(await attach(), pid)
    input('printf "after-drop=%s\\n" "$remote_state"')
    await until(
      'the same remote shell',
      () => !!session.output.get(shell)?.includes('after-drop=survived'),
    )
    const loaded = await session.agent(agent.id, (m) => m.thread === reply.thread && !!m.ready)
    assert.equal(loaded.path, cwd)
    assert.equal(t3.directory.threads.size, 1)
    const action = session.send({ op: 'reveal', id: agent.id, path: 'example.txt' })
    const blocked = await session.wait('remote desktop boundary', (e) => e.op === 'notice', action)
    assert.match(blocked.message, /disabled on remote hosts/)
  },
)
