import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  mkdtempSync,
  mkdirSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Directory } from '../src/t3/state.ts'
import { bindFolder, checkFolder, checkout, conversationContext } from '../src/t3/checkout.ts'

test('new linked worktrees, nested repositories, tracked folders and replaced paths are distinct', (t) => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 't3rex-checkouts-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const main = join(root, '主 project')
  const linked = join(root, 'work tree')
  const inner = join(linked, 'nested')
  const docs = join(root, 'docs')
  for (const folder of [main, docs]) mkdirSync(folder)
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', args, {
      cwd,
      env: { HOME: root, PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1' },
    })
  git(main, 'init', '-q', '-b', 'main')
  git(
    main,
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@example.invalid',
    'commit',
    '--allow-empty',
    '-qm',
    'init',
  )
  git(main, 'worktree', 'add', '-q', '-b', 'topic', linked, 'HEAD')
  mkdirSync(inner)
  const d = new Directory()
  d.projects.set('main', {
    id: 'main',
    title: 'Project',
    workspaceRoot: main,
    defaultThreadEnvMode: 'worktree',
    trackedFolders: [{ name: 'Docs', path: '../docs' }],
  })
  const at = (folder: string) => conversationContext(d, { folder, checkout: checkout(folder) })
  assert.deepEqual(at(main).draft.workspaceStrategy, { type: 'root' })
  assert.equal(at(inner).project?.id, 'main')
  assert.equal(at(inner).path, linked)
  assert.deepEqual(at(inner).draft.workspaceStrategy, {
    type: 'existing_worktree',
    worktreePath: linked,
  })
  assert.equal(at(docs).project, undefined)
  assert.equal(at(docs).path, docs)
  const original = bindFolder(inner)
  assert.ok(original)
  checkFolder(original, inner)
  git(inner, 'init', '-q', '-b', 'unrelated')
  assert.throws(() => checkFolder(original, inner), /checkout changed/)
  assert.equal(at(inner).project, undefined)
  const selected = bindFolder(linked)
  const moved = join(root, 'moved')
  renameSync(linked, moved)
  assert.throws(() => checkFolder(selected, linked), /checkout changed/)
  mkdirSync(linked)
  assert.throws(() => checkFolder(selected, linked), /checkout changed/)
  assert.equal(at(linked).project, undefined)
  writeFileSync(join(linked, '.git'), 'gitdir: ../deleted')
  assert.equal(bindFolder(linked), undefined)
  const link = join(root, 'alias')
  symlinkSync(main, link)
  const alias = bindFolder(link)
  assert.equal(alias?.canonical, main)
  unlinkSync(link)
  symlinkSync(docs, link)
  assert.throws(() => checkFolder(alias, link), /checkout changed/)
})
