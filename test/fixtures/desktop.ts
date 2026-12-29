import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { copyFile, cp, chmod, readFile, rename, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { stopShell } from './shell.ts'
const mac = process.platform === 'darwin'
type Pane = {
  id: string
  kind: 'shell' | 'agent'
  folder: string
  started: boolean
  draft: string
  thread?: string
}

/** Only the test copy receives a page observer and the pipe wrapper. */
export async function desktop(root: string, script: string, env: NodeJS.ProcessEnv) {
  if (!mac)
    assert.equal(
      process.env.T3REX_TEST_XVFB,
      '1',
      'Run on a private Xvfb display via scripts/test-desktop.sh',
    )

  const profile = join(root, 'workspace')
  const records = join(root, 'observations.ndjson')
  await writeFile(records, '')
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
  const code = await readFile(join('test/fixtures', script), 'utf8')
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
      SHELL: '/bin/sh',
      T3REX_HOME: profile,
      ...env,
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
  const cleanup = async () => {
    if (app.exitCode === null && !app.signalCode) {
      const exited = once(app, 'exit')
      app.kill()
      const timer = setTimeout(() => app.kill('SIGKILL'), 2000)
      await exited
      clearTimeout(timer)
    }
    for (const pane of await panes()) if (pane.kind === 'shell') await stopShell(pane.id)
  }

  return { app, profile, records, panes, cleanup, errors: () => errors }
}
