import { mkdir, writeFile, mkdtemp, rm, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { once } from 'node:events'
import { execFileSync, spawn } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { localOptions, runtime } from '../../src/t3/connection.ts'

// A release can run in the foreground or put the server behind a version
// launcher. Require our private process group as well as the fixture home.
function ours(pid: number, leader: number) {
  if (pid === leader) return true
  const group = execFileSync('/bin/ps', ['-o', 'pgid=', '-p', String(pid)], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  })
  return Number(group.trim()) === leader
}

export async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 't3rex-test-')))
  const home = join(root, '.t3')
  const cwd = join(root, 'Test Project')
  await mkdir(join(home, 'userdata'), { recursive: true })
  await mkdir(cwd)
  const git = (...args: string[]) =>
    execFileSync('git', args, {
      cwd,
      env: { HOME: root, PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1' },
    })
  git('init', '-q', '-b', 'main')
  await writeFile(join(cwd, 'example.txt'), 'original\n')
  git('add', 'example.txt')
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-q', '-m', 'Fixture')
  const cli = localOptions().cli
  const options = { home, cli }
  const acp = fileURLToPath(new URL('acp.mjs', import.meta.url))
  const instanceId = 'acpRegistry_rexfixture'
  const disabled = Object.fromEntries(
    ['codex', 'claudeAgent', 'antigravity', 'cursor', 'opencode', 'pi', 'kiro', 'muse', 'fx'].map(
      (driver) => [driver, { driver, enabled: false }],
    ),
  )
  await writeFile(
    join(home, 'userdata', 'settings.json'),
    JSON.stringify({
      defaultRuntimeMode: 'approval-required',
      defaultModelSelection: { instanceId, model: 'local' },
      providerInstances: {
        ...disabled,
        [instanceId]: {
          driver: 'acpRegistry',
          displayName: 'Fixture',
          enabled: true,
          config: {
            source: 'local',
            commandPath: process.execPath,
            commandArgs: [acp, join(root, 'resume-stream')],
            customModels: ['local', 'other'],
          },
        },
      },
    }),
  )
  const child = spawn(cli, ['serve', '--host', '127.0.0.1', '--base-dir', home, '--no-browser', cwd], {
    cwd,
    env: {
      HOME: root,
      PATH: process.env.PATH,
      T3CODE_HOME: home,
      T3CODE_NO_ANALYTICS: '1',
      LANG: 'en_US.UTF-8',
      TMPDIR: tmpdir(),
    },
    detached: true,
    stdio: ['ignore', 'ignore', 'pipe'],
  })
  let stderr = ''
  child.stderr.on('data', (chunk) => {
    stderr = (stderr + chunk.toString()).slice(-3000)
  })
  let error: Error | undefined
  child.on('error', (e) => {
    error = e
  })
  const cleanup = async () => {
    if (child.pid && child.exitCode === null && !child.signalCode) {
      const leader = child.pid
      const signal = (sig: NodeJS.Signals) => {
        try {
          process.kill(-leader, sig)
        } catch {}
      }
      signal('SIGTERM')
      const timer = setTimeout(() => signal('SIGKILL'), 6000)
      await once(child, 'exit')
      clearTimeout(timer)
    }
    await rm(root, { recursive: true, force: true, maxRetries: 3 })
  }
  for (let i = 0; i < 480; i++) {
    if (error || child.exitCode !== null || child.signalCode) break
    try {
      const server = await runtime(options)
      if (child.pid && ours(server.pid, child.pid)) return { cwd, options, instanceId, cleanup, server }
    } catch {}
    await delay(125)
  }
  await cleanup()
  if (error) throw error
  throw new Error('Could not start isolated T3. ' + stderr.replace(/https?:\/\/\S+/g, '[address]'))
}
