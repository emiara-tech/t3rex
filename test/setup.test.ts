import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Connection, findCli, ServerMissing, startServer } from '../src/t3/connection.ts'
import { choices, diagnose } from '../src/t3/setup.ts'
import { Directory } from '../src/t3/state.ts'
import type { Provider } from '../src/t3/types.ts'

test('desktop discovery handles a short PATH, missing commands and installs made while open', async (t) => {
  const user = await mkdtemp(join(tmpdir(), 't3rex tools '))
  t.after(() => rm(user, { recursive: true, force: true }))
  const home = join(user, 'server')
  const bin = join(user, 'other')
  const local = join(user, '.local/bin')
  for (const folder of [bin, local, join(home, 'bin/t3')]) await mkdir(folder, { recursive: true })
  const cli = join(local, 't3')
  await writeFile(cli, '')
  assert.equal(findCli(home, user, ':.:'), undefined)
  await writeFile(join(bin, 't3'), '', { mode: 0o700 })
  assert.equal(findCli(home, user, bin), join(bin, 't3'))
  await chmod(cli, 0o700)
  assert.equal(findCli(home, user, ''), cli)
})

test('an offline draft offers server startup only after the CLI is installed', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 't3rex-offline-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const cli = join(home, 't3')
  const options = { home, cli }
  await assert.rejects(Connection.connect(options), /Set up T3Rex/)
  await assert.rejects(startServer(options, home), /Set up T3Rex/)
  await writeFile(cli, '#!/bin/sh\nexit 1\n', { mode: 0o700 })
  await assert.rejects(Connection.connect(options), ServerMissing)
  await assert.rejects(Connection.connect({ home, cli: './t3' }), /Set up T3Rex/)
})

test('only explicit start may run a stopped server and inspection never runs a CLI', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 't3rex-setup-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const cli = join(home, 't3')
  const options = { home, cli }
  const file = join(home, 'userdata', 'server-runtime.json')
  const log = join(home, 'calls')
  await mkdir(join(home, 'userdata'))
  assert.equal((await diagnose('start', undefined, options)).cli, undefined)
  await writeFile(
    cli,
    '#!/bin/sh\necho "$1 $T3CODE_AUTO_BOOTSTRAP_PROJECT_FROM_CWD" >> "$T3CODE_HOME/calls"\necho secret >&2\nexit 1\n',
    { mode: 0o700 },
  )
  for (const check of ['inspect', 'connect', 'refresh'] as const)
    assert.equal((await diagnose(check, undefined, options)).state, 'stopped')
  assert.equal(existsSync(log), false)
  assert.equal((await diagnose('start', undefined, options)).state, 'startFailed')
  assert.equal((await readFile(log, 'utf8')).trim(), 'serve false')
  const record = { pid: process.pid, port: 4000, serverVersion: { token: 'secret' } }
  await writeFile(file, JSON.stringify({ ...record, origin: 'http://example.org:4000' }))
  assert.equal((await diagnose('start', undefined, options)).state, 'invalid')
  await writeFile(file, JSON.stringify({ ...record, origin: 'http://127.0.0.1:4000' }))
  assert.equal((await diagnose('inspect', undefined, options)).state, 'running')
  assert.equal((await readFile(log, 'utf8')).trim(), 'serve false')
  const report = await diagnose('connect', undefined, options)
  assert.equal(report.state, 'failed')
  assert.ok(!JSON.stringify(report).includes('secret'))
  assert.match(await readFile(log, 'utf8'), /auth /)
})

test('provider choices distinguish recovery steps, respect folder overrides and omit private fields', async (t) => {
  const folder = await mkdtemp(join(tmpdir(), 't3rex status '))
  t.after(() => rm(folder, { recursive: true, force: true }))
  const d = new Directory()
  const provider = (instanceId: string, patch: Partial<Provider> = {}): Provider => ({
    instanceId,
    enabled: true,
    installed: true,
    status: 'ready',
    message: 'secret',
    unavailableReason: 'secret',
    models: [{ slug: 'local', name: 'Local', isDefault: true, capabilities: { optionDescriptors: [] } }],
    ...patch,
  })
  d.projects.set('project', { id: 'project', title: 'secret', workspaceRoot: await realpath(folder) })
  d.config = {
    providers: [
      provider('works'),
      provider('off', { enabled: false }),
      provider('login', { auth: { status: 'unauthenticated' } }),
      provider('install', { installed: false, status: 'error' }),
      provider('empty', { models: [] }),
      provider('bad', { availability: 'unavailable' }),
      provider('override'),
    ],
    settings: {
      projectSettingsOverrides: { project: { providerInstances: { override: { enabled: false } } } },
    },
  }
  assert.equal(choices(d).providers.at(-1)?.status, 'ready')
  const result = choices(d, folder)
  assert.equal(result.registered, true)
  assert.equal(result.preferred.instanceId, 'works')
  assert.deepEqual(
    result.providers.map((p) => p.status),
    ['ready', 'disabled', 'signin', 'missing', 'empty', 'unavailable', 'disabled'],
  )
  assert.deepEqual(
    result.providers.flatMap((p) => p.models),
    [{ slug: 'local', name: 'Local' }],
  )
  assert.ok(!JSON.stringify(result).includes('secret'))
})
