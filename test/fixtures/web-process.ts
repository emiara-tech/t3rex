// Only walk descendants of the isolated GTK fixture. WebKitGTK may start
// its renderer through one or more bubblewrap helper processes.
import { readdirSync, readFileSync } from 'node:fs'
import { basename } from 'node:path'
import type { ChildProcess } from 'node:child_process'
import assert from 'node:assert/strict'

const read = (file: string) => readFileSync(file, 'utf8')
function renderers(root: number) {
  const seen = new Set<number>()
  const matches: number[] = []
  const visit = (pid: number) => {
    if (seen.has(pid)) return
    seen.add(pid)
    const proc = '/proc/' + pid
    try {
      if (pid !== root) {
        const executable = read(proc + '/cmdline').split('\0', 1)[0]
        if (basename(executable) === 'WebKitWebProcess') {
          matches.push(pid)
          return
        }
      }
      for (const tid of readdirSync(proc + '/task')) {
        let children
        try {
          children = read(proc + '/task/' + tid + '/children')
        } catch {
          continue // the worker thread exited
        }
        for (const id of children.match(/\d+/g) ?? []) visit(Number(id))
      }
    } catch {
      // Transient child processes are expected. A missing renderer fails the check below.
    }
  }
  visit(root)
  return matches
}

export function crashFixtureRenderer(app: ChildProcess) {
  assert.equal(process.platform, 'linux')
  assert.equal(process.env.T3REX_TEST_XVFB, '1')
  assert.ok(app.pid)
  assert.equal(app.exitCode, null)
  const children = renderers(app.pid)
  assert.equal(children.length, 1, 'Expected exactly one WebKit renderer under the test host')
  const [pid] = children
  assert.ok(pid > 1 && pid !== app.pid)
  assert.equal(basename(read('/proc/' + pid + '/cmdline').split('\0', 1)[0]), 'WebKitWebProcess')
  process.kill(pid, 'SIGKILL')
}
