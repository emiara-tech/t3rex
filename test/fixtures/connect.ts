import { setTimeout as delay } from 'node:timers/promises'
import { Connection } from '../../src/t3/connection.ts'
import { T3 } from '../../src/t3/client.ts'
import { fixture } from './server.ts'

export async function until(label: string, check: () => boolean | Promise<boolean>, timeout = 15_000) {
  const end = Date.now() + timeout
  do {
    if (await check()) return
    await delay(75)
  } while (Date.now() < end)
  throw new Error('Timed out waiting for ' + label)
}

export async function isolated() {
  const server = await fixture()
  let connection: Connection | undefined
  let client: T3 | undefined
  const close = async () => {
    client?.stop()
    await connection?.close()
    await server.cleanup()
  }
  try {
    connection = await Connection.connect(server.options)
    if (connection.server.pid !== server.server.pid) throw new Error('Unexpected T3 runtime.')
    const t3 = new T3(connection)
    client = t3
    await t3.start()
    const project = t3.directory.findProject(server.cwd) ?? (await t3.addProject(server.cwd))
    await until('the local fixture provider', async () => {
      if (t3.directory.draft(project).modelSelection.instanceId === server.instanceId) return true
      await t3.refreshConfig()
      return false
    })
    const draft = t3.directory.draft(project)
    if (draft.modelSelection.instanceId !== server.instanceId)
      throw new Error('Refusing to use a real provider.')
    return { ...server, t3, project, draft, connection, close }
  } catch (err) {
    await close()
    throw err
  }
}
