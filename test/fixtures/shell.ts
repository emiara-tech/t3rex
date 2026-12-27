import { existsSync } from 'node:fs'
import { createConnection } from 'node:net'

export async function stopShell(id: string) {
  const path = '/tmp/t3rex-exact-' + process.getuid!() + '/' + id
  if (!existsSync(path)) return
  await new Promise<void>((resolve) => {
    const socket = createConnection(path)
    socket.on('error', () => {})
    socket.on('close', () => resolve())
    socket.on('connect', () => socket.write('{"type":"stop"}\n'))
    socket.resume()
    socket.setTimeout(2000, () => socket.destroy())
  })
}
