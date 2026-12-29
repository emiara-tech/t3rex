import { execFileSync, spawn } from 'node:child_process'
import { appendFileSync } from 'node:fs'

// Compare with the branch point, including staged, unstaged and new files.
// Keep both paths of a rename so moving code out of a layer still tests it.
export function reviewScope(base: string, cwd = process.cwd()) {
  const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' })
  const start = git('merge-base', 'HEAD', '--', base).trim()
  const files = [
    ...git('diff', '--no-renames', '--name-only', '-z', start, '--').split('\0'),
    ...git('ls-files', '--others', '--exclude-standard', '-z').split('\0'),
  ].filter(Boolean)
  const touches = (...paths: string[]) =>
    paths.some((item) =>
      files.some((file) => (item.endsWith('/') ? file.startsWith(item) : file === item)),
    )
  const tooling = touches('upstream/versions.env', 'rust-toolchain.toml', 'scripts/check.ts')
  return {
    start,
    files,
    exact:
      tooling ||
      touches(
        'desktop/',
        'scripts/check-exact.sh',
        'scripts/exact.sh',
        'scripts/setup-exact.sh',
        'scripts/linux-sdk.sh',
      ),
    backend:
      tooling ||
      touches(
        'core/',
        'src/bridge.ts',
        'src/desktop.ts',
        'src/t3/',
        'vendor/t3/',
        'Cargo.toml',
        'Cargo.lock',
        'package.json',
        'pnpm-lock.yaml',
        'pnpm-workspace.yaml',
        'scripts/assets.mjs',
        'scripts/test-backend.sh',
        'scripts/test-server.sh',
        'test/drivers.integration.ts',
        'test/server.integration.ts',
        'test/service.integration.ts',
        'test/fixtures/acp.mjs',
        'test/fixtures/connect.ts',
        'test/fixtures/drivers.mjs',
        'test/fixtures/server.ts',
        'test/fixtures/shell.ts',
        'test/fixtures/studio.ts',
      ),
    native: touches(
      'desktop/',
      'ui/',
      'src/',
      'vendor/words/',
      'packaging/',
      'scripts/build.sh',
      'scripts/stage.sh',
      'scripts/dev.mjs',
      'scripts/test-desktop.sh',
      'test/desktop.integration.ts',
      'test/host/',
      'test/fixtures/',
    ),
  }
}

async function run(command: string, ...args: string[]) {
  const child = spawn(command, args, { stdio: 'inherit' })
  const status = await new Promise<number | null>((resolve, reject) => {
    child.on('error', reject)
    child.on('close', resolve)
  })
  if (status !== 0) throw Error([command, ...args].join(' ') + ' failed')
}

async function main() {
  const [mode, base = 'origin/main'] = process.argv.slice(2)
  const scope = mode ? reviewScope(base) : undefined
  if (mode === 'plan' && scope) {
    console.log('exact=' + scope.exact)
    console.log('backend=' + scope.backend)
    return
  }
  const started = performance.now()
  const report: string[] = []
  const verify = (suite: string) =>
    run(
      process.execPath,
      'scripts/verify.mjs',
      suite,
      ...(process.env.GITHUB_ACTIONS ? ['--force'] : []),
    )
  const jobs: Record<string, () => Promise<void>> = {
    'TypeScript, Node tests and offline bundle': () => verify('web'),
    Rust: () => verify('rust'),
  }
  if (scope) {
    console.log(`Reviewing ${scope.files.length} changed paths since ${scope.start.slice(0, 12)}`)
    jobs['Diff whitespace'] = () => run('git', 'diff', '--check', scope.start, '--')
    if (scope.exact) jobs['Exact · Linux and macOS (hostless)'] = () => run('pnpm', 'run', 'check:exact')
    if (scope.backend) jobs['Backend integration'] = () => run('pnpm', 'run', 'test:backend')
  }
  await Promise.all(
    Object.entries(jobs).map(async ([name, job]) => {
      const start = performance.now()
      let status = 'PASS'
      try {
        await job()
      } catch (error) {
        status = 'FAIL'
        console.error(error)
        process.exitCode = 1
      }
      report.push(`- ${status} · ${name} (${seconds(start)}s)`)
    }),
  )
  const heading = `## Checks in ${seconds(started)}s`
  if (scope?.native)
    report.push('- Native window untested here. Run `pnpm run test:native` for desktop changes.')
  const summary = [heading, ...report, ''].join('\n')
  console.log(summary)
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary)
}

function seconds(start: number) {
  return ((performance.now() - start) / 1000).toFixed(1)
}

if (import.meta.main) await main()
