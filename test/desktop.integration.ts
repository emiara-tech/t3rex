import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { copyFile, cp, chmod, mkdir, readFile, rename, symlink, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join, dirname, resolve } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { callTool } from './fixtures/agent.ts'
import { stopShell } from './fixtures/shell.ts'
import { crashFixtureRenderer } from './fixtures/web-process.ts'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { isolated, until } from './fixtures/connect.ts'

const mac = process.platform === 'darwin'
type Pane = {
  id: string
  kind: 'shell' | 'agent'
  folder: string
  started: boolean
  draft: string
  thread?: string
}

test(
  'native Exact host, production workspace, real PTYs and isolated T3',
  { timeout: 140000 },
  async (t) => {
    if (!mac)
      assert.equal(
        process.env.T3REX_TEST_XVFB,
        '1',
        'Run on a private Xvfb display via scripts/test-desktop.sh',
      )
    const { t3, cwd, options, close, witness, instanceId, draft } = await isolated(true)
    let cleanup: () => Promise<void> = async () => {}
    t.after(async () => {
      try {
        await cleanup()
      } finally {
        await close()
      }
    })
    const root = dirname(cwd),
      profile = join(root, 'workspace'),
      records = join(root, 'observations.ndjson')
    await until(
      'private Codex and Claude fixtures',
      async () => {
        const methods = await readFile(witness, 'utf8')
        return (
          methods.includes('codex model/list') && methods.includes('claude control_request/initialize')
        )
      },
      30000,
    )
    // Empty threads exercise the real directory beyond its original 100-item
    // window. Omit initialMessage so no provider turns run during setup.
    const samples = 105
    for (let i = 0; i < samples; i++) {
      await t3.rpc.call('orchestration.launchThread', {
        ...draft,
        commandId: randomUUID(),
        threadId: randomUUID(),
        creationSource: 'web',
        workspaceStrategy: { type: 'root' },
        title: 'History sample ' + String(i).padStart(3, '0'),
        generateTitle: false,
      })
    }
    await until('empty history samples', () => t3.directory.threads.size === samples)
    const name = mac ? 'T3RexExperimental.app' : 'T3RexExperimental'
    const stage = join(root, name)
    const binary = join(stage, mac ? 'Contents/MacOS/T3RexExperimental' : 'app')
    const helpers = join(stage, mac ? 'Contents/Helpers' : 'bin')
    const html = join(stage, mac ? 'Contents/Resources/Studio/workspace.html' : 'assets/workspace.html')
    const wrapper = join(helpers, 't3rex-core')
    await cp(resolve('dist', name), stage, { recursive: true, verbatimSymlinks: true })
    await rename(wrapper, join(helpers, 'real-core'))
    await copyFile('test/fixtures/observe.cjs', wrapper)
    await chmod(wrapper, 0o700)
    const code = await readFile('test/fixtures/in-window.js', 'utf8')
    assert.ok(!code.includes('</script>'))
    const hash = createHash('sha256').update(code).digest('base64')
    const original = await readFile(html, 'utf8')
    const htmlText = original
      .replace('script-src ', "script-src 'sha256-" + hash + "' ")
      .replace(/<\/body>\s*<\/html>\s*$/, () => '<script>' + code + '</script></body></html>')
    assert.ok(htmlText.includes(code))
    await writeFile(html, htmlText)
    if (mac)
      execFileSync('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', stage], { stdio: 'pipe' })
    const shell = join(root, 'fixture-shell')
    const pipe = 'git diff | agent --split "Review this output"'
    await writeFile(
      shell,
      [
        '#!/bin/sh',
        'export PS1="local $ "',
        'printf "%s\\n" "$$" >> "$HOME/shell-starts"',
        'printf "shell-ready\\n"',
        mac ? 'if mkdir "$HOME/first" 2>/dev/null; then ' + pipe + '; fi' : '',
        'exec /bin/bash --noprofile --norc -i',
      ].join('\n') + '\n',
      { mode: 0o700 },
    )
    await writeFile(join(cwd, 'example.txt'), 'piped-context\n')
    if (!mac) await writeFile(join(root, '.inputrc'), 'set enable-bracketed-paste on\n')
    await writeFile(
      join(root, 'rows'),
      [
        'export REATTACH=alive',
        'awk \'BEGIN { for (i=1; i<=31000; i++) print "scroll-row-" i }\'',
        "printf '\\033]52;c;dW5leHBlY3RlZA==\\007'",
        "printf 'Selected λ漢字 🌱\\n'",
      ].join('\n') + '\n',
    )
    await writeFile(
      join(cwd, 'example.png'),
      Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/aZkAAAAASUVORK5CYII=',
        'base64',
      ),
    )
    await copyFile(join(cwd, 'example.png'), join(root, 'outside.png'))
    await symlink('../outside.png', join(cwd, 'link.png'))
    await writeFile(join(cwd, 'unsafe.svg'), '<svg onload="window.renderedUnsafe=true"/>')
    await writeFile(records, '')
    const snapshots = process.env.T3REX_TEST_OUTPUT
    if (snapshots) await mkdir(snapshots, { recursive: true })
    const host = Object.fromEntries(
      [
        'PATH',
        'LANG',
        'LC_ALL',
        'DISPLAY',
        'XAUTHORITY',
        'DBUS_SESSION_BUS_ADDRESS',
        'GDK_BACKEND',
        'XDG_RUNTIME_DIR',
        'XDG_SESSION_TYPE',
        'GSK_RENDERER',
        'LIBGL_ALWAYS_SOFTWARE',
        'GTK_A11Y',
        'LD_LIBRARY_PATH',
        'WEBKIT_EXEC_PATH',
        'TMPDIR',
      ].flatMap((k) => (process.env[k] ? [[k, process.env[k]]] : [])),
    )
    const app = spawn(binary, mac ? ['--exact-background', '--exact-appearance', 'dark'] : [], {
      cwd: root,
      env: {
        ...host,
        HOME: root,
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: '/dev/null',
        SHELL: shell,
        T3REX_HOME: profile,
        T3REX_OPEN: cwd,
        T3REX_CLI: options.cli,
        T3CODE_HOME: options.home,
        T3REX_OBSERVATIONS: records,
        T3CODE_NO_ANALYTICS: '1',
      },
      stdio: ['ignore', 'ignore', 'pipe'],
    })
    let errors = ''
    app.stderr.on('data', (data) => {
      errors = (errors + String(data)).slice(-2000)
    })
    const panes = async (): Promise<Pane[]> => {
      const path = join(profile, 'workspace.json')
      return existsSync(path) ? Object.values(JSON.parse(await readFile(path, 'utf8')).panes) : []
    }
    cleanup = async () => {
      if (app.exitCode === null && !app.signalCode) {
        const exited = once(app, 'exit')
        app.kill()
        const timer = setTimeout(() => app.kill('SIGKILL'), 2000)
        await exited
        clearTimeout(timer)
      }
      for (const pane of await panes()) if (pane.kind === 'shell') await stopShell(pane.id)
    }
    const xdo = (...args: string[]) =>
      execFileSync('xdotool', args, { encoding: 'utf8', timeout: 7500 }).trim()
    let windowId = ''
    const snap = async (label: string) => {
      if (!snapshots || !windowId) return
      await delay(label === 'draft' || label === 'paste' ? 1500 : 300)
      execFileSync('import', ['-window', windowId, join(snapshots, label + '.png')], { timeout: 3500 })
    }
    type Rect = {
      name: string
      top: number
      left: number
      width: number
      height: number
      innerWidth: number
      innerHeight: number
    }
    function at(r: Rect, x = r.width / 2) {
      // Account for GTK client-side window decorations and the Exact status bar.
      const border = (1340 - r.innerWidth) / 2
      return [
        'mousemove',
        '--window',
        windowId,
        String(Math.round(border + r.left + x)),
        String(Math.round(840 - r.innerHeight - 28 - border + r.top + r.height / 2)),
      ]
    }
    const clipboard = () =>
      execFileSync('xclip', ['-selection', 'clipboard', '-o'], {
        encoding: 'utf8',
        timeout: 2000,
        stdio: ['ignore', 'pipe', 'ignore'],
      })
    async function setClipboard(text: string) {
      const writer = spawn('xclip', ['-selection', 'clipboard', '-in', '-quiet'], {
        stdio: ['pipe', 'ignore', 'ignore'],
      })
      t.after(() => {
        if (writer.exitCode == null && !writer.signalCode) writer.kill()
      })
      writer.stdin.end(text)
      await until('private clipboard', () => {
        try {
          return clipboard() === text
        } catch {
          return false
        }
      })
    }
    const stageReached = async (name: string) => {
      let point: Rect | undefined
      try {
        await until(
          name,
          async () => {
            assert.equal(app.exitCode, null, 'Application exited unexpectedly')
            const text = await readFile(records, 'utf8')
            const entries = text
              .split('\n')
              .slice(0, -1)
              .map((s) => JSON.parse(s))
            const problem = entries.find((x) => x.name === 'failure')
            if (problem) throw Error(JSON.stringify(problem))
            point = entries.find((x) => x.name === name)
            return !!point
          },
          24000,
        )
        t.diagnostic('Passed ' + name)
        return point!
      } catch (e) {
        await snap('failure')
        t.diagnostic((await readFile(records, 'utf8')).slice(-1700))
        t.diagnostic(errors)
        throw e
      }
    }
    if (!mac) {
      windowId = xdo(
        'search',
        '--sync',
        '--onlyvisible',
        '--all',
        '--pid',
        String(app.pid),
        '--name',
        'T3Rex',
      ).split('\n')[0]
      xdo('windowfocus', windowId, 'windowsize', windowId, '1340', '840')
    }
    await stageReached('terminal')
    const compose = () =>
      xdo(
        'key',
        '--delay',
        '50',
        'ctrl+shift+u',
        '0',
        '3',
        'b',
        'b',
        'Return',
        'dead_acute',
        'e',
        'ctrl+shift+u',
        '1',
        'f',
        '3',
        '3',
        '1',
        'Return',
        'ctrl+shift+u',
        '0',
        '3',
        'b',
        'b',
        'space',
      )
    if (!mac) {
      xdo('type', '--delay', '8', "printf 'composition=%s\\n' '")
      compose()
      xdo('type', "'")
      xdo('key', 'Return')
      await stageReached('terminal-compose')
      await copyFile('test/fixtures/terminal-input.sh', join(root, 'terminal-input'))
      xdo('type', '--delay', '8', 'bash "$HOME/terminal-input"')
      xdo('key', 'Return')
      await stageReached('raw-ready')
      xdo('key', '--delay', '65', 'Up', 'ctrl+a', 'ctrl+b', 'ctrl+b')
      await stageReached('raw-keys')
      xdo('windowsize', windowId, '1060', '740')
      await stageReached('raw-smaller')
      xdo('windowsize', windowId, '1340', '840')
      const sgr = await stageReached('sgr-ready')
      xdo(...at(sgr), 'click', '1')
      const binary = await stageReached('binary-ready')
      xdo(...at(binary, binary.width * 0.9), 'click', '1')
      await stageReached('raw-finished')
      await setClipboard('printf \'cancel\' > "$HOME/never"\n')
      xdo('key', 'ctrl+shift+v')
      await stageReached('confirm')
      await snap('paste')
      xdo('key', 'Escape')
      await stageReached('cancelled')
      const script = '. "$HOME/rows"\n'
      await setClipboard(script)
      xdo('key', 'ctrl+shift+v')
      const button = await stageReached('paste')
      await snap('accepted')
      xdo(...at(button), 'click', '1')
      await stageReached('bracket')
      xdo('key', 'Return')
      await stageReached('scrollback')
      assert.equal(existsSync(join(root, 'never')), false, 'Cancelled paste reached the shell')
      assert.equal(clipboard(), script, 'Escape sequence mutated the clipboard')
      xdo('key', 'ctrl+shift+f')
      await stageReached('find')
      xdo('type', '--delay', '8', 'scroll-row-29876')
      await stageReached('found')
      xdo('key', 'Escape', 'Return')
      await stageReached('prompt')
      xdo('type', '--delay', '5', pipe)
      xdo('key', 'Return')
    }
    await stageReached('options')
    if (!mac) {
      const split = await stageReached('divider')
      xdo(...at(split), 'mousedown', '1', ...at(split, 105), 'sleep', '0.08', 'mouseup', '1')
      const handle = await stageReached('resized')
      const edge = await stageReached('edge')
      xdo(...at(handle, 32), 'mousedown', '1', ...at(edge), 'sleep', '0.08', 'mouseup', '1')
      await stageReached('moved')
      xdo('key', 'ctrl+b', 'm')
      await stageReached('lifted')
      xdo('key', 'ctrl+b', 'g')
      const row = await stageReached('joined')
      xdo(
        ...at(row, 2),
        'mousedown',
        '1',
        ...at(row, 37),
        'sleep',
        '0.06',
        ...at(row, row.width - 9),
        'mouseup',
        '1',
      )
      await stageReached('highlighted')
      xdo('key', 'ctrl+shift+c')
      await until('copied Unicode selection', () => clipboard().trimEnd() === 'Selected λ漢字 🌱')
      xdo('key', 'ctrl+b', 'a')
      await stageReached('context')
    }
    await stageReached('project-picker')
    await stageReached('draft')
    assert.equal(t3.directory.threads.size, samples, 'Shell must leave the draft unsent')
    assert.ok([...t3.directory.threads.values()].every((t) => t.status === 'idle'))
    if (!mac) {
      await delay(350)
      await snap('draft')
      xdo('key', '--delay', '80', 'ctrl+equal', 'ctrl+equal', 'ctrl+equal')
      await stageReached('larger')
      await snap('large')
      xdo('key', 'ctrl+minus')
      await stageReached('smaller')
      xdo('key', 'ctrl+0')
      await stageReached('default-text')
      xdo('key', 'ctrl+shift+p')
    }
    await stageReached('palette')
    if (!mac) xdo('key', 'Escape', 'ctrl+b', 'z')
    await stageReached('zoom')
    if (!mac) xdo('key', 'ctrl+b', 'z')
    await stageReached('ready')
    if (!mac) {
      xdo('key', 'Return')
      await stageReached('following')
      const drag = await stageReached('drag')
      xdo(
        ...at(drag, 1),
        'mousedown',
        '1',
        ...at(drag),
        'sleep',
        '0.04',
        ...at(drag, drag.width - 1),
        'mouseup',
        '1',
      )
    }
    await stageReached('stream')
    if (!mac) xdo('key', 'ctrl+b', 's')
    await stageReached('swapped')
    await writeFile(join(cwd, 'example.txt'), 'change during stream\n')
    await writeFile(join(root, 'resume-stream'), 'ready')
    await stageReached('sanitized')
    const prompt = await stageReached('selection')
    await snap('answer')
    if (!mac) {
      xdo('key', 'ctrl+c')
      await until('clipboard after pane swap', () => {
        try {
          return clipboard() === 'Both clients'
        } catch {
          return false
        }
      })
      xdo(...at(prompt), 'click', '1')
    }
    await stageReached('changes')
    if (!mac) {
      await stageReached('ime-ready')
      compose()
      await stageReached('ime-committed')
      await setClipboard(' and edit')
      xdo('key', 'ctrl+v')
      await stageReached('pasted-text')
      xdo('key', 'ctrl+z')
      await stageReached('undone')
      xdo('key', 'ctrl+shift+z')
      await stageReached('redone')
      await stageReached('new-composer')
      xdo('key', 'ctrl+v')
      await stageReached('second-paste')
      xdo('key', 'ctrl+z')
      await stageReached('separate-edits')
    }
    const approval = await stageReached('approval')
    await snap('approval')
    if (!mac) xdo(...at(approval), 'click', '1')
    await stageReached('editing')
    const originalId = (await panes()).find((p) => p.thread)?.thread
    assert.ok(originalId)
    t3.open(originalId)
    await until('queue visible to second client', () => t3.timeline?.queued.length === 1)
    const other = t3.timeline!.queued[0]
    assert.equal(t3.timeline!.queuedText(other), 'edit this')
    await t3.rename(originalId, 'Queue review fixture')
    await t3.editQueue(originalId, other.id, 'revised elsewhere')
    await stageReached('promoted')
    await stageReached('resumed')
    await stageReached('delegated')
    await stageReached('checkout')
    await stageReached('interrupt')
    await stageReached('reconnected')
    await stageReached('codex')
    await stageReached('hidden-question')
    if (!mac) xdo('key', 'ctrl+b', 'i')
    await stageReached('questions')
    if (!mac) {
      const copy = await stageReached('copy-output')
      await snap('tool')
      xdo(...at(copy), 'click', '1')
      await until('copied command output', () => {
        const text = clipboard()
        return text.startsWith('show-fixture-output') && text.endsWith('complete ✓\n\nExit 0')
      })
    }
    await stageReached('details')
    const background = t3.directory.threads.get(originalId)!
    assert.equal(background.modelSelection.instanceId, instanceId)
    await t3.send(background, 'hidden turn')
    await stageReached('background')
    await stageReached('claude')
    await stageReached('history-pages')
    await stageReached('history')
    await stageReached('done')
    if (!mac) {
      crashFixtureRenderer(app)
      const terminal = await stageReached('web-restored')
      xdo(...at(terminal), 'click', '1')
      xdo('type', '--delay', '6', 'printf "renderer=%s\\n" "$REATTACH"')
      xdo('key', 'Return')
      await stageReached('web-input')
      const starts = (await readFile(records, 'utf8'))
        .split('\n')
        .filter((line) => line.includes('"name":"started"'))
      assert.equal(starts.length, 2, 'Renderer recovery restarted the service')
      const thread = (await panes()).find((p) => p.kind === 'agent' && p.draft)!.thread
      const share = (tool: string, input: object) =>
        callTool(
          join(profile, 'bin/t3rex'),
          { HOME: root, T3REX_HOME: profile, T3CODE_THREAD_ID: thread },
          tool,
          input,
        )
      assert.match(await share('look', {}), /^You are [^]*renderer=alive/)
      const suggestion = share('suggest', { command: 'echo "agents=$((40+2))"' })
      await stageReached('suggested')
      await snap('suggestion')
      xdo('key', 'Return')
      const ran = await suggestion
      assert.match(ran, /^The person ran it[^]*\n\nagents=42\n/)
      const pane = ran.match(/Finished in (\w+)/)?.[1]
      const choices = ['Keep it', 'Drop it']
      const question = share('point', { pane, text: 'agents=42', note: 'What about this?', choices })
      await stageReached('asked')
      await snap('question')
      xdo('key', '--delay', '50', 'ctrl+b', 'i', '2')
      assert.match(await question, /The person chose "Drop it"/)
      await stageReached('answered')
    }
    const list = await panes()
    assert.equal(list.filter((p) => p.kind === 'shell' && p.started).length, 2)
    assert.ok(
      list.every((p) => p.folder === cwd),
      'Shell and agent must use the same checkout',
    )
    const agent = list.find((p) => p.kind === 'agent' && p.draft)!
    assert.equal(agent.draft, 'Saved, unsent ✓')
    assert.ok(agent.thread && t3.directory.threads.has(agent.thread))
    const selected = t3.directory.threads.get(agent.thread)?.modelSelection.options
    assert.ok(selected?.some((o) => o.id === 'effort' && o.value === 'high'))
    assert.ok(selected?.some((o) => o.id === 'compact' && o.value === true))
    assert.equal(t3.directory.threads.size, samples + 5)
    assert.deepEqual(
      [...t3.directory.threads.values()]
        .filter((t) => t.lineage?.parentThreadId === agent.thread)
        .map((t) => t.lineage?.relationshipToParent)
        .sort(),
      ['fork', 'subagent'],
    )
    const methods = await readFile(witness, 'utf8')
    assert.ok(methods.includes('codex turn/start') && methods.includes('claude user'))
    assert.ok(methods.includes('codex answers/verified'))
    assert.equal((await readFile(join(root, 'shell-starts'), 'utf8')).trim().split('\n').length, 2)
  },
)
