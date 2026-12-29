import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { reviewScope } from '../scripts/check.ts'

test('review covers the branch and local edits, including both sides of a rename', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'review scope '))
  t.after(() => rmSync(cwd, { force: true, recursive: true }))
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.org', ...args], {
      cwd,
      env: { HOME: cwd, PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1' },
    })
  const file = (path: string, value = '') => writeFileSync(join(cwd, path), value)
  git('init', '-q', '-b', 'main')
  for (const dir of ['ui', 'desktop', 'core', 'test/fixtures'])
    mkdirSync(join(cwd, dir), { recursive: true })
  file('desktop/app.contract')
  file('ui/page.js')
  file('core/main.rs')
  file('.gitignore', 'desktop/target/\n')
  git('add', '.')
  git('commit', '-qm', 'base')
  git('switch', '-qc', 'change')
  file('ui/page.js', 'new')
  file('test/fixtures/onboarding.js')
  git('add', 'test/fixtures')
  git('commit', '-qam', 'edit the page')
  mkdirSync(join(cwd, 'desktop/target'))
  file('desktop/target/ignored')
  const ui = reviewScope('main', cwd)
  assert.deepEqual(ui.files, ['test/fixtures/onboarding.js', 'ui/page.js'])
  assert.ok(ui.native && !ui.exact && !ui.backend)

  file('desktop/new test.contract')
  assert.equal(reviewScope('main', cwd).exact, true)
  rmSync(join(cwd, 'desktop/new test.contract'))
  git('mv', 'desktop/app.contract', 'archived')
  file('core/main.rs', 'unstaged')
  const mixed = reviewScope('main', cwd)
  assert.ok(mixed.exact && mixed.backend)
  assert.deepEqual(mixed.files.sort(), ['archived', 'core/main.rs', 'desktop/app.contract', ...ui.files])
})
