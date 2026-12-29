import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { previousCheck } from '../scripts/ci-checks.mjs'

test('CI cannot reuse a green tree that skipped a newly required suite', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 't3rex-scope-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const key = (exact, backend) => {
    const file = join(dir, exact + '-' + backend)
    execFileSync(process.execPath, ['scripts/ci-checks.mjs'], {
      env: {
        ...process.env,
        FORCE: 'true',
        GITHUB_OUTPUT: file,
        REVIEW_EXACT: String(exact),
        REVIEW_BACKEND: String(backend),
      },
    })
    return readFileSync(file, 'utf8').match(/^key=(.+)$/m)[1]
  }
  assert.equal(new Set([key(false, false), key(false, true), key(true, false), key(true, true)]).size, 4)
})

test('CI requires an actual successful step from this repository with the same input key', async () => {
  const run = {
    head_repository: { full_name: 'owner/project' },
    head_sha: 'parent',
    conclusion: 'success',
    event: 'pull_request',
    id: 1,
    html_url: 'link',
  }
  const step = { name: 'Verified shared checks same', conclusion: 'success' }
  const job = { conclusion: 'success', steps: [step] }
  const api = async (path) => (path.includes('/runs?') ? { workflow_runs: [run] } : { jobs: [job] })
  const lookup = (key = 'same') => previousCheck(api, 'owner/project', ['merge', 'parent'], key)
  assert.equal(await lookup(), 'link')
  assert.equal(await lookup('other'), undefined)
  step.conclusion = 'skipped'
  assert.equal(await lookup(), undefined)
  step.conclusion = 'success'
  job.conclusion = 'failure'
  assert.equal(await lookup(), undefined)
  job.conclusion = 'success'
  run.head_repository.full_name = 'fork/project'
  assert.equal(await lookup(), undefined)
})

test('local verification handles dirty inputs, force, failures and edits during a run', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 't3rex-verify-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  execFileSync('git', ['init', '-q'], { cwd })
  mkdirSync(join(cwd, 'ui'))
  const write = (name, text) => writeFileSync(join(cwd, name), text)
  writeFileSync(
    join(cwd, 'pnpm'),
    `#!/bin/sh
if [ "$1" = "-v" ]; then echo 12; exit 0; fi
if [ "$MODE" = edit ]; then echo x >> ui/file; fi
test "$MODE" != fail
`,
    { mode: 0o755 },
  )
  const verify = (mode = '', ...args) =>
    execFileSync(process.execPath, [resolve('scripts/verify.mjs'), 'web', ...args], {
      cwd,
      encoding: 'utf8',
      stdio: 'pipe',
      env: { ...process.env, PATH: cwd + ':' + process.env.PATH, MODE: mode },
    })
  assert.match(verify(), /typecheck/)
  assert.match(verify(), /already passed/)
  write('ui/file', 'new')
  assert.match(verify(), /typecheck/)
  execFileSync('git', ['add', 'ui/file'], { cwd })
  assert.match(verify(), /already passed/)
  write('ui/file', 'dirty')
  assert.match(verify(), /typecheck/)
  assert.throws(() => verify('fail', '--force'))
  assert.match(verify(), /typecheck/)
  assert.throws(() => verify('edit', '--force'), /Inputs changed/)
  assert.match(verify(), /typecheck/)
})
