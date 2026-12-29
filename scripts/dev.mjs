// Exact owns the native build. Its watcher cannot see the workspace, adapter
// or Rust service outside desktop/, so stage a complete app before relaunch.
import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, watch } from 'node:fs'
import { rm } from 'node:fs/promises'
import { basename, dirname, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { promisify } from 'node:util'

const exec = promisify(execFile)
const mac = process.platform === 'darwin'
const platform = mac ? 'macos' : 'linux'
const dest = resolve('dist/dev')
const executable = resolve(
  dest,
  mac ? 'T3RexExperimental.app/Contents/MacOS/T3RexExperimental' : 'T3RexExperimental/app',
)
const profile = resolve('.tmp/dev-profile')
const compiler = process.env.EXACT_BIN || resolve('.research/bin/exact')
const sdk = resolve(mac ? '.research/exact' : '.research/bin/linux-sdk/Provider.lock')
if (!existsSync(compiler) || (!process.env.EXACT_BIN && !existsSync(sdk))) {
  throw Error('Run scripts/setup-exact.sh first or set EXACT_BIN to the pinned compiler and SDK.')
}

// Each Linux --once publishes a new movable directory. Retain only this
// session's latest host. macOS republishes the dedicated Swift app in place.
let host
async function buildHost() {
  console.log(`Building Exact for ${platform}…`)
  const args = ['scripts/exact.sh', 'dev', platform, '--once', '--json']
  if (mac && !process.env.EXACT_BIN) args.unshift('upstream/with-macos-trace.sh')
  const [command, ...flags] = args
  const { stdout } = await exec(command, flags)
  const { verdict, result } = JSON.parse(stdout)
  if (verdict !== 'pass') throw Error(stdout)
  if (mac) return resolve('desktop/.exact/dev-macos/T3RexExperimental.app')
  const next = dirname(result.product_path)
  if (
    dirname(next) !== resolve('desktop/target/exact-linux/dev') ||
    !/^app-[a-zA-Z0-9]+$/.test(basename(next))
  )
    throw Error('Unexpected Exact output')
  if (host) await rm(host, { recursive: true, force: true })
  return next
}

let app
let building = false
let native = true
let pending = false
let closing = false
let timer
const watchers = []
function schedule(rebuildHost) {
  native ||= rebuildHost
  pending = true
  clearTimeout(timer)
  timer = setTimeout(rebuild, 100)
}

async function stopApp() {
  const previous = app
  app = undefined
  if (previous && previous.exitCode === null && !previous.signalCode) {
    const exited = once(previous, 'exit')
    // The Linux --dev host saves and exits on EOF, as in Exact's dev runner.
    if (mac) previous.kill()
    else previous.stdin.end()
    const kill = setTimeout(() => previous.kill('SIGKILL'), mac ? 2000 : 30000)
    await exited
    clearTimeout(kill)
  }
}

function launch(started) {
  const child = spawn(executable, mac ? [] : ['--dev'], {
    env: { ...process.env, T3REX_HOME: profile },
    stdio: ['pipe', mac ? 'inherit' : 'pipe', 'inherit'],
  })
  app = child
  let ready = false
  let timeout
  function launched() {
    if (app !== child || ready) return
    ready = true
    clearTimeout(timeout)
    console.log(`Launched in ${Math.round(performance.now() - started)} ms. Watching for changes.`)
  }
  if (mac) child.once('spawn', launched)
  else {
    // Exact emits this line after GTK paints the first frame.
    const lines = createInterface({ input: child.stdout })
    lines.on('line', (line) => {
      if (line === 'ready') launched()
      else console.log(line)
    })
    timeout = setTimeout(() => child.kill('SIGKILL'), 15000)
  }
  child.on('error', (error) => console.error(error))
  child.once('close', (code) => {
    clearTimeout(timeout)
    if (app !== child) return
    app = undefined
    if (ready && code === 0) close(0)
    else console.error('The app stopped unexpectedly. Save an edit to retry.')
  })
}

async function rebuild() {
  if (building || closing) return
  building = true
  pending = false
  const started = performance.now()
  try {
    if (native) {
      native = false
      host = await buildHost().catch((error) => {
        native = true
        throw error
      })
    }
    await exec('scripts/stage.sh', [host, dest], { env: { ...process.env, PROFILE: 'debug' } })
    if (closing || pending) return
    await stopApp()
    if (closing) return
    launch(started)
  } catch (error) {
    console.error(error.stderr || error.stdout || error.message)
    console.error('Build failed. Save an edit to retry.')
  } finally {
    building = false
    if (closing) await cleanup()
    else if (pending) schedule(false)
  }
}

async function cleanup() {
  if (!mac && host) await rm(host, { recursive: true, force: true })
}

async function close(code) {
  if (closing) return
  closing = true
  process.exitCode = code
  clearTimeout(timer)
  for (const watcher of watchers) watcher.close()
  await stopApp()
  if (!building) await cleanup()
}

process.on('SIGINT', () => close(0))
process.on('SIGTERM', () => close(0))
// Never descend into Cargo or Exact output directories.
for (const dir of ['.', 'desktop', 'desktop/modules', 'core', 'src', 'ui', 'vendor']) {
  const recursive = dir !== '.' && dir !== 'desktop'
  watchers.push(
    watch(dir, { recursive }, (_, file) => {
      if (dir === '.' && !['Cargo.lock', 'Cargo.toml', 'package.json', 'pnpm-lock.yaml'].includes(file))
        return
      if (
        dir === 'desktop' &&
        (file?.startsWith('.') || file === 'target' || file?.endsWith('.test.contract'))
      )
        return
      schedule(dir.startsWith('desktop'))
    }),
  )
}
console.log(`Development profile in ${profile}`)
await rebuild()
