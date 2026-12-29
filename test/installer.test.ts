import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test(
  'portable installer verifies before it runs, checks libraries and preserves an existing app',
  { skip: process.platform !== 'linux' || process.arch !== 'x64' },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), 't3rex packages '))
    t.after(() => rm(root, { recursive: true, force: true }))
    const home = join(root, 'new home')
    const app = 'T3RexExperimental'
    const pkg = 'T3Rex-test-linux-x64.tar.gz'
    const target = join(home, '.local', 'opt', app, 't3rex-experimental')
    const check = join(home, 'checked')
    await mkdir(home)
    await mkdir(join(root, app))
    await copyFile('scripts/install.sh', join(root, 'install.sh'))
    await writeFile(
      join(root, app, 't3rex-experimental'),
      '#!/bin/sh\n[ "$1" = --check ] || exit 1\necho checked >> "$HOME/checked"\nexit "$STATUS"\n',
      { mode: 0o755 },
    )
    execFileSync('tar', ['-czf', pkg, app], { cwd: root })
    const run = (status: string, ...args: string[]) =>
      spawnSync('bash', [join(root, 'install.sh'), '--portable', ...args], {
        encoding: 'utf8',
        env: { PATH: process.env.PATH, HOME: home, STATUS: status },
        timeout: 10000,
      })
    const sums = join(root, 'SHA256SUMS')
    await writeFile(sums, 'bad  ' + pkg + '\n')
    assert.match(run('0').stderr, /Checksum failed/)
    assert.ok(!existsSync(check))
    const digest = createHash('sha256')
      .update(await readFile(join(root, pkg)))
      .digest('hex')
    await writeFile(sums, digest + '  ' + pkg + '\n')
    assert.equal(run('0', '--check').status, 0)
    assert.ok(!existsSync(join(home, '.local')))
    assert.equal(await readFile(check, 'utf8'), 'checked\n')
    assert.equal(run('1').status, 1)
    assert.ok(!existsSync(target))
    assert.equal(run('0').status, 0)
    assert.ok(existsSync(target))
    await writeFile(target, 'keep')
    assert.match(run('0').stderr, /already exists/)
    assert.equal(await readFile(target, 'utf8'), 'keep')
  },
)
