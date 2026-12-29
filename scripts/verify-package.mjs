// Refuse an incomplete, instrumented or path-leaking production bundle.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve, relative } from 'node:path'
import assert from 'node:assert/strict'

const [app, products] = process.argv.slice(2)
const mac = process.platform === 'darwin'
const tools = join(app, mac ? 'Contents/Helpers' : 'bin')
const assets = join(app, mac ? 'Contents/Resources/Studio' : 'assets')
const read = (name) => readFileSync(join(assets, name), 'utf8')
const version = readFileSync('upstream/versions.env', 'utf8').match(/^NODE_RELEASE=(.+)$/m)[1]
const check = (...args) =>
  execFileSync(...args, { encoding: 'utf8', env: { PATH: '/usr/bin:/bin' } }).trim()
assert.equal(check(join(tools, 'node'), ['-v']), 'v' + version)
check(join(tools, 'node'), ['--check', join(mac ? assets : tools, 'bridge.cjs')])
check(join(tools, 't3rex-core'), ['agent', '--help'])
// No development PATH, user account, running server or window is required.
const report = JSON.parse(
  execFileSync(join(tools, 't3rex-core'), ['doctor', '--json'], {
    encoding: 'utf8',
    env: { PATH: '/usr/bin:/bin', HOME: products, T3CODE_HOME: join(products, 'empty-home') },
    timeout: 10_000,
  }),
)
assert.equal(report.node, version)
assert.equal(report.state, 'stopped')
assert.match(read('Node-LICENSE.txt'), /Node\.js/)
assert.match(read('Rust-Copyright.html'), /copyright/i)
const notices = read('Notices.txt')
for (const text of ['MIT License', 'Expo', 'xterm', 'portable-pty', 'MPL-2.0', 'highlight.js'])
  assert.ok(notices.includes(text), 'Missing credit for ' + text)
const html = read('workspace.html')
const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)]
assert.equal(scripts.length, 1)
assert.ok(html.includes("'sha256-" + createHash('sha256').update(scripts[0][1]).digest('base64') + "'"))
assert.ok(!html.includes('T3REX_OBSERVATIONS') && !html.includes('resume-stream'))
const forbidden = [homedir(), resolve('.')].filter((name) => name.length > 1)
for (const entry of readdirSync(app, { withFileTypes: true, recursive: true })) {
  const path = join(entry.parentPath, entry.name)
  assert.ok(entry.isDirectory() || entry.isFile(), 'Unexpected object in ' + relative(app, path))
  if (!entry.isFile()) continue
  assert.ok(
    !/^(?:\.DS_Store|\._.*|.*\.(?:dSYM|log|env|map)|real-core|workspace\.json)$/.test(entry.name),
  )
  const data = readFileSync(path)
  for (const marker of forbidden)
    assert.ok(!data.includes(marker + '/'), 'Builder path in ' + relative(app, path))
}
const hashes = []
for (const file of readdirSync(products).sort()) {
  const hash = createHash('sha256')
  for await (const data of createReadStream(join(products, file))) hash.update(data)
  hashes.push(hash.digest('hex') + '  ' + file)
}
assert.ok(hashes.length)
writeFileSync(join(products, 'SHA256SUMS'), hashes.join('\n') + '\n')
console.log(hashes.join('\n'))
