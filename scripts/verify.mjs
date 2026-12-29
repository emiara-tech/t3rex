// Local receipts are shared by linked worktrees. CI never consumes local receipts.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { release } from 'node:os'
import { join } from 'node:path'

const output = (...args) => execFileSync(args[0], args.slice(1), { encoding: 'utf8' }).trim()
const suites = {
  web: ['pnpm run typecheck', 'pnpm test', 'pnpm run assets'],
  rust: [
    'cargo fmt --check',
    'cargo clippy --locked --all-targets -- -D warnings',
    'cargo test --locked',
  ],
}
const args = process.argv.slice(2)
const selected = args.filter((arg) => arg !== '--force')
if (selected.some((name) => !Object.hasOwn(suites, name)))
  throw Error('Usage: pnpm verify [web|rust] [--force]')
const directory = join(output('git', 'rev-parse', '--git-common-dir'), 't3rex-verification')
mkdirSync(directory, { recursive: true })
const environment = Object.fromEntries(
  Object.entries(process.env).filter(([key]) =>
    /^(RUSTFLAGS|RUSTUP_TOOLCHAIN|CARGO_BUILD_TARGET|CARGO_ENCODED_RUSTFLAGS|NODE_OPTIONS|CC|CXX|SDKROOT|CI)$/.test(
      key,
    ),
  ),
)
const platform = [process.platform, process.arch, release()]
function fingerprint(name, tools) {
  const hash = createHash('sha256')
  hash.update(JSON.stringify([name, suites[name], platform, tools, environment]))
  // Include dirty, deleted and new files. Unknown paths invalidate both suites.
  const files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
    encoding: 'utf8',
  })
  for (const file of files.split('\0').filter(Boolean).sort()) {
    if (/^(docs\/|README\.md$)/.test(file)) continue
    if (name === 'web' && /^(core\/|test\/.*\.rs$|Cargo\.|rust-toolchain\.toml$)/.test(file)) continue
    if (name === 'rust' && /^(ui\/|src\/|vendor\/|test\/.*\.ts$)/.test(file)) continue
    const stat = lstatSync(file, { throwIfNoEntry: false })
    if (!stat) continue
    hash.update(JSON.stringify([file, stat.mode, stat.size]))
    hash.update(readFileSync(file))
  }
  return hash.digest('hex')
}
for (const name of selected.length ? selected : Object.keys(suites)) {
  const tools =
    name === 'web'
      ? [process.version, output('pnpm', '-v')]
      : [
          output('rustc', '-vV'),
          output('cargo', '-V'),
          output('cargo', 'clippy', '-V'),
          output('rustfmt', '-V'),
        ]
  const key = fingerprint(name, tools)
  const path = join(directory, name + '-' + key + '.json')
  let previous
  try {
    previous = JSON.parse(readFileSync(path, 'utf8'))
  } catch {}
  if (
    !args.includes('--force') &&
    previous?.key === key &&
    previous.outcome === 'passed' &&
    Date.now() - previous.finished < 86400000
  ) {
    console.log(name, 'already passed', new Date(previous.finished).toISOString(), path)
    continue
  }
  function record(outcome) {
    const tmp = path + '.' + process.pid
    writeFileSync(
      tmp,
      JSON.stringify(
        { key, name, platform, tools, commands: suites[name], outcome, finished: Date.now() },
        null,
        2,
      ),
    )
    renameSync(tmp, path)
  }
  try {
    for (const cmd of suites[name]) {
      console.log('+', cmd)
      const [exe, ...params] = cmd.split(' ')
      execFileSync(exe, params, { stdio: 'inherit' })
    }
    if (key !== fingerprint(name, tools)) throw Error('Inputs changed during verification. Run again.')
    record('passed')
  } catch (error) {
    record('failed')
    throw error
  }
}
