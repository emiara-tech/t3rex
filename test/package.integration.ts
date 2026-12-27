// Launch the released app without injecting any scripts or replacing its core.
// An empty PATH except for system tools also exercises the bundled Node runtime.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { readFile, readdir, writeFile } from 'node:fs/promises'
import { execFileSync, spawn } from 'node:child_process'
import { dirname, join, resolve } from 'node:path'
import { once } from 'node:events'
import { isolated, until } from './fixtures/connect.ts'
import { stopShell } from './fixtures/shell.ts'

type Pane = { id: string; kind: string; draft: string; folder: string; thread?: string }
const mac = process.platform === 'darwin'
const wayland = process.env.T3REX_TEST_WAYLAND === '1'

function waylandFocused(pid: number) {
  type Window = { pid?: number; focused?: boolean; nodes?: Window[] }
  const tree = execFileSync('swaymsg', ['-t', 'get_tree', '-r'], { encoding: 'utf8', timeout: 3000 })
  const focused = (w: Window): boolean =>
    (w.pid === pid && w.focused === true) || !!w.nodes?.some(focused)
  return focused(JSON.parse(tree))
}

test(
  'an unmodified release opens a project and accepts an unsent shell handoff',
  {
    timeout: 90000,
  },
  async (t) => {
    // A release Mac app always presents a window. Only use the disposable runner.
    if (mac) {
      assert.equal(process.env.GITHUB_ACTIONS, 'true', 'Use a disposable macOS runner.')
      assert.equal(process.env.RUNNER_OS, 'macOS')
    } else if (wayland) {
      assert.equal(process.env.DISPLAY, undefined)
      assert.equal(process.env.GDK_BACKEND, 'wayland')
      assert.match(process.env.XDG_RUNTIME_DIR!, /^\/tmp\/t3rex-wayland-\w+$/)
      assert.equal(dirname(process.env.SWAYSOCK!), process.env.XDG_RUNTIME_DIR)
      assert.match(process.env.WAYLAND_DISPLAY!, /^wayland-\d+$/)
    } else assert.equal(process.env.T3REX_TEST_XVFB, '1', 'Use pnpm run test:package under Xvfb.')
    const { t3, cwd, options, close } = await isolated()
    const root = dirname(cwd),
      profile = join(root, 'saved')
    const shell = join(root, 'smoke-shell'),
      cli = join(root, 'test-cli')
    const state = join(profile, 'workspace.json')
    const panes = async (): Promise<Pane[]> =>
      existsSync(state) ? Object.values(JSON.parse(await readFile(state, 'utf8')).panes) : []
    let app: ReturnType<typeof spawn> | undefined
    let errors = ''
    t.after(async () => {
      try {
        if (app && app.exitCode === null && app.signalCode === null) {
          const done = once(app, 'exit')
          app.kill()
          const timer = setTimeout(() => app?.kill('SIGKILL'), 3000)
          await done
          clearTimeout(timer)
        }
        for (const p of await panes()) if (p.kind === 'shell') await stopShell(p.id)
      } finally {
        await close()
      }
    })
    await writeFile(
      shell,
      [
        '#!/bin/sh',
        'if mkdir "$HOME/first-shell" 2>/dev/null; then',
        '  printf "local context" | agent --below "Package check"',
        'fi',
        'exec /bin/bash --noprofile --norc -i',
      ].join('\n') + '\n',
      { mode: 0o700 },
    )
    await writeFile(
      cli,
      [
        '#!/bin/sh',
        'if [ "$1 $2 $3" = "auth session issue" ]; then : > "$HOME/adapter-started"; fi',
        'exec "$SMOKE_CLI" "$@"',
      ].join('\n') + '\n',
      { mode: 0o700 },
    )
    let launcher = '/usr/bin/t3rex-experimental'
    if (mac) {
      const archive = (await readdir('dist/packages')).filter((n) => n.endsWith('.zip'))
      assert.equal(archive.length, 1)
      execFileSync('/usr/bin/ditto', ['-x', '-k', resolve('dist/packages', archive[0]), root])
      const bundle = join(root, 'T3RexExperimental.app')
      execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', bundle])
      launcher = join(bundle, 'Contents/MacOS/T3RexExperimental')
    } else {
      assert.ok(existsSync(launcher), 'Install the Debian package in a disposable guest first.')
      execFileSync(launcher, ['--help'])
    }
    const display = Object.fromEntries(
      [
        'DISPLAY',
        'WAYLAND_DISPLAY',
        'XAUTHORITY',
        'DBUS_SESSION_BUS_ADDRESS',
        'XDG_RUNTIME_DIR',
        'XDG_SESSION_TYPE',
        'GDK_BACKEND',
        'GSK_RENDERER',
        'LIBGL_ALWAYS_SOFTWARE',
        'TMPDIR',
      ].flatMap((name) => (process.env[name] ? [[name, process.env[name]!]] : [])),
    )
    app = spawn(launcher, mac ? [] : [cwd], {
      cwd: root,
      env: {
        ...display,
        PATH: '/usr/bin:/bin',
        HOME: root,
        SHELL: shell,
        LANG: 'en_US.UTF-8',
        T3REX_HOME: profile,
        T3REX_OPEN: mac ? cwd : undefined,
        T3REX_CLI: cli,
        SMOKE_CLI: options.cli,
        T3CODE_HOME: options.home,
        T3CODE_NO_ANALYTICS: '1',
        GIT_CONFIG_NOSYSTEM: '1',
      },
      stdio: ['ignore', 'ignore', 'pipe'],
    })
    app.stderr!.on('data', (data) => {
      errors = (errors + String(data)).slice(-1200)
    })
    try {
      await until(
        'the packaged shell and adapter',
        async () => {
          assert.equal(app?.exitCode, null)
          return (await panes()).length === 2 && existsSync(join(root, 'adapter-started'))
        },
        25_000,
      )
      const both = await panes()
      const draft = both.find((p) => p.kind === 'agent')
      assert.equal(draft?.draft, 'Package check\n\nlocal context')
      assert.ok(!draft?.thread)
      assert.ok(both.every((p) => p.folder === cwd))
      assert.equal(t3.directory.threads.size, 0)
      const edited = () =>
        until('typing into the new agent draft', async () =>
          (await panes()).some((p) => p.id === draft.id && p.draft.includes('refine')),
        )
      if (wayland) {
        const type = (...args: string[]) => {
          assert.ok(waylandFocused(app!.pid!), 'The test window lost focus')
          execFileSync('wtype', args, { timeout: 5000 })
        }
        await until('Wayland focus', () => waylandFocused(app!.pid!))
        // wtype adds a virtual keyboard for each invocation. Let the seat
        // announce its keymap before sending text or the first modifier.
        type('-s', '600', '-d', '35', 'refine')
        await edited()
        execFileSync('wl-copy', ['pasted β'], { stdio: 'ignore', timeout: 5000 })
        type('-s', '200', '-M', 'ctrl', '-s', '80', '-k', 'v', '-m', 'ctrl')
        await until('Wayland clipboard to the agent draft', async () =>
          (await panes()).some((p) => p.id === draft.id && p.draft.includes('pasted β')),
        )
        type('-s', '200', '-M', 'ctrl', '-s', '80', '-k', 'b', '-m', 'ctrl', '-s', '80', '-k', 'e')
        await until(
          'a new Wayland shell',
          async () => (await panes()).filter((p) => p.kind === 'shell').length === 2,
        )
        type('-s', '500', '-d', '10', 'printf "Wayland λ ')
        type(
          '-s',
          '200',
          '-M',
          'ctrl',
          '-M',
          'shift',
          '-s',
          '80',
          '-k',
          'v',
          '-m',
          'shift',
          '-m',
          'ctrl',
        )
        type('-s', '350', '-d', '10', '" > "$HOME/result"', '-k', 'Return')
        const result = join(root, 'result')
        await until('Wayland keyboard to the second PTY', () => existsSync(result))
        assert.equal(await readFile(result, 'utf8'), 'Wayland λ pasted β')
        assert.equal(t3.directory.threads.size, 0)
      } else if (!mac) {
        const xdo = (...args: string[]) =>
          execFileSync('xdotool', args, { encoding: 'utf8', timeout: 5000 }).trim()
        const id = xdo(
          'search',
          '--onlyvisible',
          '--all',
          '--pid',
          String(app.pid),
          '--name',
          'T3Rex',
        ).split('\n')[0]
        xdo('windowfocus', id, 'sleep', '0.6', 'type', '--delay', '35', 'refine')
        await edited()
        xdo('key', 'ctrl+b', 'e')
        await until(
          'a new shell tab from the installed desktop',
          async () => (await panes()).filter((p) => p.kind === 'shell').length === 2,
        )
      }
    } catch (e) {
      t.diagnostic(errors.replaceAll(root, '[fixture]'))
      throw e
    }
  },
)
