#!/usr/bin/env node
// Only staged into the temporary test bundle. The product has no test command
// channel. Filter assertions from the fixture page before forwarding normal IPC.
const { appendFileSync } = require('node:fs')
const { join } = require('node:path')
const { spawn } = require('node:child_process')
const { createInterface } = require('node:readline')
const child = spawn(join(__dirname, 'real-core'), process.argv.slice(2), {
  stdio: ['pipe', 'inherit', 'inherit'],
})
const record = (info) => appendFileSync(process.env.T3REX_OBSERVATIONS, JSON.stringify(info) + '\n')
record({ name: 'started', pid: child.pid })
const lines = createInterface({ input: process.stdin })
lines.on('line', (line) => {
  if (line.startsWith('{"observation":')) {
    const observation = JSON.parse(line).observation
    record(observation)
    if (observation.name === 'interrupt') child.kill('SIGKILL')
  } else child.stdin.write(line + '\n')
})
lines.on('close', () => child.stdin.end())
child.stdin.on('error', () => {})
child.on('exit', (code) => process.exit(code || 0))
