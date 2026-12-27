// Collect notices for the Rust service and the native Exact modules. Resolve
// the same SDK roots as the compiler, using only versions in the pinned locks.
import { execFileSync } from 'node:child_process'
import {
  appendFileSync,
  copyFileSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'

const assets = resolve(process.argv[2])
const apple = (process.argv[3] || process.platform) === 'darwin'
const ibex = '55369f759d8bc2aea1dc6d1f26574625e1cd25c8'
const ibexSource = 'git+https://github.com/expo/ibex3?branch=main#' + ibex
const target = apple ? 'aarch64-apple-darwin' : 'x86_64-unknown-linux-gnu'
const exact = resolve('.research/exact')
const sdk = apple ? exact : resolve('.research/bin/linux-sdk')
const read = (path) => readFileSync(path, 'utf8')
const crates = new Map()
const texts = new Map()
const collect = (cwd, lock, subset = false) => {
  const args = ['metadata', '--format-version', '1', '--filter-platform', target]
  if (!subset) args.push('--locked')
  const result = execFileSync('cargo', args, { cwd, maxBuffer: 32 << 20 })
  const pins = read(lock)
  for (const p of JSON.parse(result).packages) {
    if (!p.source) continue
    const identity = p.name + ' ' + p.version
    if (
      !['registry+https://github.com/rust-lang/crates.io-index', ibexSource].includes(p.source) ||
      !pins.includes(
        'name = "' + p.name + '"\nversion = "' + p.version + '"\nsource = "' + p.source + '"',
      )
    )
      throw Error('Unexpected source or version for ' + identity)
    crates.set(identity, p)
  }
}
collect('.', 'Cargo.lock')
const temp = mkdtempSync(join(tmpdir(), 't3rex-notices-'))
try {
  const dep = (name, path, features = []) =>
    name +
    ' = { path = ' +
    JSON.stringify(join(sdk, path)) +
    ', features = ' +
    JSON.stringify(features) +
    ' }'
  const manifest = [
    '[workspace]',
    'resolver = "2"',
    '[package]',
    'name = "exact-linux-provider"',
    'version = "0.1.0"',
    'edition = "2021"',
    'publish = false',
    '[lib]',
    'path = "empty.rs"',
    '[dependencies]',
    ...(apple
      ? [
          dep('exact-apple-session', 'apple', [
            'app-modules',
            'event-streams',
            'ibex-carrier',
            'clipboard-writer',
          ]),
          ...['inputs', 'origin', 'transport', 'shown', 'images', 'development'].map((p) =>
            dep('exact-apple-' + p, 'apple/' + p),
          ),
        ]
      : [dep('exact-linux', 'host/linux', ['providers', 'desktop'])]),
  ].join('\n')
  writeFileSync(join(temp, 'Cargo.toml'), manifest)
  writeFileSync(join(temp, 'empty.rs'), '')
  const lock = join(sdk, apple ? 'Cargo.lock' : 'Provider.lock')
  copyFileSync(lock, join(temp, 'Cargo.lock'))
  collect(temp, lock, apple)
} finally {
  rmSync(temp, { recursive: true, force: true })
}

function licenseFiles(pkg) {
  const path = dirname(pkg.manifest_path)
  if (pkg.source === ibexSource) {
    const repo = execFileSync('git', ['rev-parse', '--show-toplevel'], {
      cwd: path,
      encoding: 'utf8',
    }).trim()
    return [read(join(repo, 'LICENSE'))]
  }
  const files = readdirSync(path)
    .filter((name) => /^(licen[cs]es?|copyright|copying|unlicense|notice)([-.].*)?$/i.test(name))
    .sort()
  if (pkg.license_file && !files.includes(basename(pkg.license_file))) files.push(pkg.license_file)
  if (files.length) return files.map((file) => read(join(path, file)))
  if (pkg.name === 'qrcodegen' && pkg.version === '1.8.0')
    return [read(join(path, 'src/lib.rs')).split('*/')[0] + '*/']
  const revision = JSON.parse(read(join(path, '.cargo_vcs_info.json'))).git.sha1
  if (pkg.name === 'accesskit' && revision === 'f3026222559c7f5f46d8f25cb7404de68eb149f0')
    return [read('docs/licenses/accesskit-MIT.txt')]
  if (pkg.name.startsWith('oxc_') && revision === '74e5e665ab8227c3d43abf3ce0e4383830e80c12')
    return [read('docs/licenses/oxc-MIT.txt')]
  throw Error('Missing license for ' + pkg.name + ' ' + pkg.version)
}

const notices = [
  'Rust components of T3Rex and Expo Exact',
  'The dependency list includes build-time components. Source for unmodified crates, including MPL-2.0 files, is available at the corresponding URLs below.',
  'See Rust-Copyright.html for the Rust standard library. See Node-LICENSE.txt for Node.js and its dependencies.',
]
for (const key of [...crates.keys()].sort()) {
  const pkg = crates.get(key)
  const url =
    pkg.source === ibexSource
      ? 'https://github.com/expo/ibex3/tree/' + ibex
      : 'https://crates.io/api/v1/crates/' + pkg.name + '/' + pkg.version + '/download'
  notices.push([key, pkg.license, url].join(' · '))
  for (const license of licenseFiles(pkg)) {
    const text = license.replaceAll('\r\n', '\n').trim()
    if (!text || text.includes('\0')) throw Error('Check the license for ' + key)
    const users = texts.get(text) || new Set()
    users.add(key)
    texts.set(text, users)
  }
}
for (const [text, users] of texts) notices.push('', [...users].join(', '), '', text)
appendFileSync(join(assets, 'Notices.txt'), '\n\n' + notices.join('\n') + '\n')
const rust = execFileSync('rustc', ['--print', 'sysroot'], { encoding: 'utf8' }).trim()
copyFileSync(join(rust, 'share/doc/rust/COPYRIGHT-library.html'), join(assets, 'Rust-Copyright.html'))
console.log('Collected notices for ' + crates.size + ' crates.')
