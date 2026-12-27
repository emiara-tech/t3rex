import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { isolated, until } from '../fixtures/connect.ts'

const f = await isolated()
try {
  const id = await f.t3.launch(f.draft, 'Verify the shared workspace')
  f.t3.open(id)
  await until('local reply', () => !!f.t3.timeline?.lastAnswer?.includes('const connected'))
  const child = spawn('bash', ['test/native/run.sh'], {
    env: { ...process.env, T3CODE_HOME: f.options.home },
    stdio: 'inherit',
  })
  const [code] = await once(child, 'exit')
  if (code !== 0) throw Error('Native trial failed.')
} finally {
  await f.close()
}
