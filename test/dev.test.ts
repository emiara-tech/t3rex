import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'

test('dev reuses the host, keeps the app on failure and retries the native edit', async (t) => {
  const cwd = await realpath(await mkdtemp(join(tmpdir(), 't3rex dev ')))
  t.after(() => rm(cwd, { force: true, recursive: true }))
  for (const dir of ['scripts', 'desktop/modules', 'core', 'src', 'ui', 'vendor'])
    await mkdir(join(cwd, dir), { recursive: true })
  const put = (file: string, text: string) => writeFile(join(cwd, file), text, { mode: 0o755 })
  await put(
    'scripts/exact.sh',
    `#!/bin/sh
set -eu
test "$1" = dev && test "$3" = --once
if grep -q broken desktop/app.contract; then exit 1; fi
dir="$PWD/desktop/target/exact-linux/dev/app-$$"
mkdir -p "$dir"
printf '{"verdict":"pass","result":{"product_path":"%s/app"}}' "$dir"
`,
  )
  await put(
    'scripts/stage.sh',
    `#!/bin/sh
set -eu
case $(uname) in
  Darwin) app="$2/T3RexExperimental.app/Contents/MacOS/T3RexExperimental" ;;
  *) app="$2/T3RexExperimental/app" ;;
esac
mkdir -p "$(dirname "$app")"
cat > "$app.new" <<'APP'
#!/bin/sh
if [ "$1" = --dev ]; then
  if grep -qs refuse ui/workspace.css; then exit 1; fi
  echo ready
fi
echo "started $$ $T3REX_HOME" >&2
if [ "$1" != --dev ]; then exec cat >/dev/null; fi
cat >/dev/null
echo "saved $$" >&2
APP
chmod +x "$app.new"
mv "$app.new" "$app"
`,
  )
  await put('desktop/app.contract', 'valid')
  const watcher = spawn(process.execPath, [resolve('scripts/dev.mjs')], {
    cwd,
    env: { ...process.env, EXACT_BIN: process.execPath },
  })
  const exited = once(watcher, 'exit')
  t.after(async () => {
    watcher.kill()
    await exited
  })
  let output = ''
  for (const stream of [watcher.stdout, watcher.stderr])
    stream.on('data', (data) => {
      output += data
    })
  async function wait(pattern: RegExp, count: number) {
    for (let i = 0; i < 400 && watcher.exitCode === null; i++) {
      if ([...output.matchAll(pattern)].length >= count) return
      await delay(25)
    }
    assert.fail(output)
  }

  const started = /^started (\d+) (.+)$/gm
  await wait(started, 1)
  const first = [...output.matchAll(started)][0][1]
  await put('ui/workspace.css', 'body {}')
  await wait(started, 2)
  const [, pid, profile] = [...output.matchAll(started)][1]
  assert.equal(profile, join(cwd, '.tmp/dev-profile'))
  assert.equal(output.match(/Building Exact/g)?.length, 1)
  await put('desktop/app.contract', 'broken')
  await wait(/Save an edit/g, 1)
  process.kill(Number(pid), 0)
  await put('desktop/app.contract', 'fixed')
  await wait(started, 3)
  assert.equal(output.match(/Building Exact/g)?.length, 3)
  if (process.platform === 'linux') {
    assert.ok(output.includes('saved ' + first), output)
    await put('ui/workspace.css', 'refuse')
    await wait(/Save an edit/g, 2)
    assert.equal(output.match(/Launched in/g)?.length, 3)
    await put('ui/workspace.css', 'fixed')
    await wait(started, 4)
  }
})
