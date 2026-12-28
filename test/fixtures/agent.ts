import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'

/** Call one tool as an agent does, through an MCP server of its own. */
export async function callTool(helper: string, env: NodeJS.ProcessEnv, name: string, input: object) {
  const server = spawn(helper, ['mcp'], { env, stdio: ['pipe', 'pipe', 'inherit'] })
  const params = { name, arguments: input }
  server.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params }) + '\n')
  for await (const line of createInterface({ input: server.stdout })) {
    server.stdin.end()
    const { result } = JSON.parse(line)
    assert.equal(result.isError, false, result.content[0].text)
    return result.content[0].text as string
  }
  throw Error('The MCP server ended without an answer.')
}
