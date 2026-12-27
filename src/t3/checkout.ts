// T3 is authoritative about projects and known worktrees. A shell may also
// be in a freshly created linked worktree with no T3 thread yet.
import { execFileSync } from 'node:child_process'
import { existsSync, realpathSync, statSync } from 'node:fs'
import { dirname, isAbsolute, join } from 'node:path'
import { containsPath, type Directory } from './state.ts'
import type { Project } from './types.ts'

export type Checkout = { root: string; main?: string; gitDir?: string }
export function checkout(folder: string): Checkout | undefined {
  if (!isAbsolute(folder)) return
  let root = folder
  while (!existsSync(join(root, '.git'))) {
    if (dirname(root) === root) return
    root = dirname(root)
  }
  const env = { ...process.env }
  for (const key of Object.keys(env)) if (key.startsWith('GIT_')) delete env[key]
  try {
    const records = execFileSync(
      'git',
      ['--no-optional-locks', 'worktree', 'list', '--porcelain', '-z'],
      {
        cwd: root,
        env,
        timeout: 3000,
        maxBuffer: 1 << 20,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      },
    )
      .split('\0')
      .filter((s) => s.startsWith('worktree '))
      .map((s) => s.slice(9))
    const main = records[0]
    if (main && records.some((path) => path === root) && !records.includes('')) {
      const metadata = statSync(join(root, '.git'), { bigint: true })
      return { root, main: realpathSync.native(main), gitDir: metadata.dev + ':' + metadata.ino }
    }
  } catch {
    /* an unavailable repository must not fall back to an outer project */
  }
  return { root }
}

// Keep a local directory identity alongside the displayed path. A worktree may
// be removed or replaced while a pane is detached or a permission card is open.
export function bindFolder(path: string) {
  try {
    if (!isAbsolute(path)) return
    const info = statSync(path, { bigint: true })
    if (!info.isDirectory()) return
    const canonical = realpathSync.native(path)
    const git = checkout(canonical)
    if (git && !git.main) return
    return { path, canonical, identity: info.dev + ':' + info.ino, git }
  } catch {
    return
  }
}
export type Folder = ReturnType<typeof bindFolder>

export function checkFolder(bound: Folder, path: string) {
  const actual = bindFolder(path)
  if (
    !bound ||
    !actual ||
    bound.path !== path ||
    actual.canonical !== bound.canonical ||
    actual.identity !== bound.identity ||
    actual.git?.root !== bound.git?.root ||
    actual.git?.main !== bound.git?.main ||
    actual.git?.gitDir !== bound.git?.gitDir
  )
    throw Error('The checkout changed or is unavailable. Reconnect and review it before continuing.')
  return actual
}

export function conversationContext(
  d: Directory,
  p: { folder: string; thread?: string; checkout?: Checkout },
) {
  const current = p.thread ? d.threads.get(p.thread) : undefined
  const match = d.worktreeThread(p.folder)
  const git = p.checkout
  const base = d.findProject(p.folder)
  let project: Project | undefined
  let worktree: string | undefined
  if (current) {
    project = d.projects.get(current.projectId)
    worktree = current.worktreePath ?? undefined
  } else if (
    match?.worktreePath &&
    git?.main &&
    match.worktreePath === git.root &&
    git.main !== git.root &&
    d.projects.get(match.projectId)?.workspaceRoot === git.main &&
    (!base || match.worktreePath.length >= base.workspaceRoot.length)
  ) {
    project = d.projects.get(match.projectId)
    worktree = match.worktreePath
  } else if (
    base &&
    containsPath(base.workspaceRoot, p.folder) &&
    (!git || base.workspaceRoot === git.root || base.workspaceRoot.startsWith(git.root + '/'))
  ) {
    project = base
  } else if (git?.main && git.main !== git.root) {
    project = [...d.projects.values()].find((x) => x.workspaceRoot === git.main)
    if (project) worktree = git.root
  }
  const path = worktree ?? project?.workspaceRoot ?? p.folder
  const draft = d.draft(project, worktree)
  // Explicit "here" overrides a project's normal new-worktree default.
  draft.workspaceStrategy = worktree
    ? { type: 'existing_worktree', worktreePath: worktree }
    : { type: 'root' }
  return { current, project, path, draft }
}
