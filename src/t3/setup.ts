// Shared by the guide, the shell helper and MCP. Only the explicit Start
// action can launch a server. No setup action has settings or send access.
import { homedir } from 'node:os'
import { bindFolder, conversationContext } from './checkout.ts'
import { T3 } from './client.ts'
import {
  Connection,
  usableCli,
  localOptions,
  runtime,
  ServerMissing,
  startServer,
} from './connection.ts'
import { available, Directory } from './state.ts'
import type { Provider } from './types.ts'

export type Check = 'inspect' | 'connect' | 'start' | 'refresh'

function health(p: Provider, enabled: boolean) {
  if (!enabled || p.status === 'disabled') return 'disabled'
  if (p.installed === false) return 'missing'
  if (p.auth?.status === 'unauthenticated') return 'signin'
  if (available(p)) return 'ready'
  if (p.status === 'error' || p.availability === 'unavailable') return 'unavailable'
  return 'empty'
}

// The configuration includes credentials, account details, provider commands
// and arbitrary diagnostic text. Project only fields used to make a choice.
export function choices(directory: Directory, folder?: string) {
  const bound = folder && bindFolder(folder)
  const context = bound
    ? conversationContext(directory, { folder: bound.canonical, checkout: bound.git })
    : undefined
  const enabled = directory.providers(context?.project?.id ?? '', context?.path)
  const preferred = (context?.draft ?? directory.draft()).modelSelection
  const providers = directory.config.providers.map((item) => {
    const active = enabled.find((p) => p.instanceId === item.instanceId)
    const p = active ?? item
    const status = health(p, !!active)
    return {
      id: p.instanceId,
      name: p.displayName || p.instanceId,
      driver: p.driver,
      askFirst:
        !p.supportedRuntimeModes?.length || p.supportedRuntimeModes.includes('approval-required'),
      status,
      models: status === 'ready' ? p.models.map((m) => ({ slug: m.slug, name: m.name })) : [],
      preferred: p.models.find((m) => m.isDefault)?.slug,
    }
  })
  return {
    providers,
    preferred: { instanceId: preferred.instanceId, model: preferred.model },
    registered: context ? !!context.project : undefined,
    checkout: context?.project ? context.path : undefined,
  }
}

export async function diagnose(check: Check, folder?: string, options = localOptions()) {
  const cli = usableCli(options.cli) ? options.cli : undefined
  const tools = { node: process.versions.node, cli, override: !!process.env.T3REX_CLI }
  let server
  try {
    server = await runtime(options)
  } catch (error) {
    if (!(error instanceof ServerMissing)) return { ...tools, state: 'invalid' }
    if (check !== 'start' || !cli) return { ...tools, state: 'stopped' }
    try {
      server = await startServer(options, homedir())
    } catch {
      return { ...tools, state: 'startFailed' }
    }
  }
  const running = { ...tools, version: server.version, state: 'running' }
  if (check === 'inspect' || !cli) return running
  let connection: Connection | undefined
  let reader: T3 | undefined
  let timeout: NodeJS.Timeout | undefined
  try {
    connection = await Connection.connect({ ...options, readOnly: true })
    // An old server can accept a socket without sending a snapshot. Closing
    // fails outstanding reads and revokes the session before we return.
    timeout = setTimeout(() => void connection?.close(), 15_000)
    reader = new T3(connection, undefined, true)
    // With no selected project, don't even subscribe to thread summaries.
    if (folder) await reader.start()
    else await reader.refreshConfig()
    if (check === 'refresh') {
      const { providers } = await connection.call<{ providers: Provider[] }>('server.refreshProviders', {
        workspaceSnapshotsOnDemand: true,
        fresh: true,
      })
      reader.directory.config.providers = providers
    }
    return {
      ...tools,
      state: 'connected',
      version: connection.server.version,
      settingsUrl: new URL('/settings/providers', connection.server.origin).href,
      ...choices(reader.directory, folder),
    }
  } catch {
    // RPC failures and malformed server records can contain sensitive text.
    return { ...running, state: 'failed' }
  } finally {
    clearTimeout(timeout)
    reader?.stop()
    await connection?.close()
  }
}
