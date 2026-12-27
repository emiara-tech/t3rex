import assert from 'node:assert/strict'
import { test } from 'node:test'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { WebSocketServer } from 'ws'
import { Connection, parseRuntime, cliEnvironment } from '../src/t3/connection.ts'

test('runtime discovery rejects remote, malformed, credentialed and mismatched origins', () => {
  const record = { origin: 'http://127.0.0.1:4000', pid: 1, port: 4000 }
  const parse = (patch: object) => parseRuntime(JSON.stringify({ ...record, ...patch }))
  assert.equal(parse({}).origin, record.origin)
  assert.equal(parse({ origin: 'http://localhost:4000' }).origin, record.origin)
  assert.equal(parse({ origin: 'http://[::1]:4000' }).origin, 'http://[::1]:4000')
  for (const origin of [
    'http://192.0.2.1:4000',
    'http://localhost.example.com:4000',
    'http://user@127.0.0.1:4000',
    'wss://127.0.0.1:4000',
    'http://127.0.0.1:4000/?host=other',
    'http://127.0.0.1:4000/bad',
  ])
    assert.throws(() => parse({ origin }))
  for (const patch of [{ pid: -1 }, { pid: 0 }, { port: 4001 }, { port: 0 }, { port: '4000' }])
    assert.throws(() => parse(patch))
  const env = cliEnvironment('/test/home')
  assert.equal(env.T3CODE_HOME, '/test/home')
  assert.ok(!('OSC7577_TOKEN' in env || 'T3CODE_LAN' in env || 'T3CODE_HOST' in env))
})

test(
  'stream acknowledgments, cancellation, limited sessions, disconnect and no replay',
  { timeout: 12000 },
  async (t) => {
    const home = await mkdtemp(join(tmpdir(), 't3rex-rpc-'))
    t.after(() => rm(home, { recursive: true, force: true }))
    const cli = join(home, 't3')
    await mkdir(join(home, 'userdata'))
    // A fake local CLI for deterministic transport testing. No real T3 session is issued.
    await writeFile(
      cli,
      `#!/usr/bin/env node
const {appendFileSync}=require('node:fs')
const args=process.argv.slice(2)
appendFileSync(process.env.T3CODE_HOME+'/events',JSON.stringify(args)+'\\n')
if(args[2]==='issue')console.log(JSON.stringify({token:'test-session',sessionId:'test-id',expiresAt:new Date(Date.now()+900000).toISOString()}))
`,
      { mode: 0o700 },
    )
    const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
    await once(server, 'listening')
    t.after(() => {
      for (const client of server.clients) client.terminate()
      server.close()
    })
    const address = server.address()
    assert.ok(address && typeof address === 'object')
    const port = address.port
    await writeFile(
      join(home, 'userdata', 'server-runtime.json'),
      JSON.stringify({ pid: process.pid, origin: 'http://127.0.0.1:' + port, port }),
    )
    const received: string[] = []
    const connections: string[] = []
    let acknowledged: () => void, interrupted: () => void
    const ack = new Promise<void>((resolve) => {
      acknowledged = resolve
    })
    const interrupt = new Promise<void>((resolve) => {
      interrupted = resolve
    })
    server.on('connection', (socket, req) => {
      connections.push(req.url!)
      assert.equal(req.headers.authorization, 'Bearer test-session')
      socket.on('message', (data) => {
        const frame = JSON.parse(data.toString())
        received.push(frame.tag ?? frame._tag)
        if (frame._tag === 'Ack') acknowledged()
        if (frame._tag === 'Interrupt') interrupted()
        if (frame.tag === 'stream')
          socket.send(JSON.stringify({ _tag: 'Chunk', requestId: frame.id, values: [1, 2, 3] }))
        if (frame.tag === 'write') socket.terminate()
        if (frame.tag === 'snapshot')
          socket.send(
            JSON.stringify({
              _tag: 'Exit',
              requestId: frame.id,
              exit: { _tag: 'Success', value: 'fresh' },
            }),
          )
      })
    })
    const writable = await Connection.connect({ home, cli })
    t.after(() => writable.close())
    const items: number[] = []
    const stop = writable.subscribe<number>('stream', {}, (item) => items.push(item), assert.fail)
    await ack
    assert.deepEqual(items, [1, 2, 3])
    stop()
    await interrupt
    let disconnects = 0
    writable.onDisconnect = () => {
      disconnects++
    }
    await assert.rejects(writable.call('write', { value: 'once' }), /closed|failed/)
    assert.equal(disconnects, 1)
    await writable.close()
    const observer = await Connection.connect({ home, cli, readOnly: true })
    t.after(() => observer.close())
    assert.equal(await observer.call('snapshot', {}), 'fresh')
    await observer.close()
    const events = await readFile(join(home, 'events'), 'utf8')
    const commands = events
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as string[])
    const issues = commands.filter((line) => line[2] === 'issue')
    assert.equal(issues.length, 2)
    assert.ok(issues[0].includes('orchestration:operate'))
    assert.ok(issues[1].includes('orchestration:read'))
    assert.ok(!issues[1].includes('orchestration:operate'))
    assert.equal(commands.filter((line) => line[2] === 'revoke').length, 2)
    assert.ok(!events.includes('test-session'))
    assert.deepEqual(received, ['stream', 'Ack', 'Interrupt', 'write', 'snapshot'])
    assert.deepEqual(connections, ['/ws?orchestrationProtocol=2', '/ws?orchestrationProtocol=2'])
  },
)
