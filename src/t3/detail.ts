import type { Item } from './types.ts'

const tools = new Set([
  'command_execution',
  'dynamic_tool',
  'file_change',
  'web_search',
  'file_search',
  'reasoning',
])

export function inspectable(row: Item) {
  return tools.has(row.type) && !row.outputExpired
}

function format(value: unknown) {
  if (typeof value === 'string') return value
  if (value === undefined) return undefined
  return JSON.stringify(value, null, 2)
}

// Project only fields a visible tool row can show. Never forward the raw
// protocol object, which may also refer to provider sessions and requests.
export function preview(row: Item) {
  if (!tools.has(row.type)) return {}
  const input = format(row.input ?? row.pattern ?? row.patterns?.join('\n'))
  const output = format(row.output ?? row.results)
  return {
    input: input?.slice(0, 8000).toWellFormed(),
    output: row.outputExpired ? undefined : output?.slice(0, 16000).toWellFormed(),
    diffStr: row.diffStr?.slice(0, 32000).toWellFormed(),
    outputExpired: row.outputExpired,
    more:
      !row.outputExpired &&
      (!!row.outputOmitted ||
        !!row.textOmitted ||
        (input?.length ?? 0) > 8000 ||
        (output?.length ?? 0) > 16000 ||
        (row.diffStr?.length ?? 0) > 32000),
  }
}

export function itemBody(row: Item) {
  if (!inspectable(row) || row.outputOmitted || row.textOmitted)
    throw Error('This result is unavailable in the current history.')
  const text = [
    format(row.input ?? row.pattern ?? row.patterns?.join('\n')),
    row.diffStr,
    format(row.output ?? row.results),
    row.text,
    row.failure?.message,
    row.exitCode == null ? undefined : 'Exit ' + row.exitCode,
  ]
    .filter(Boolean)
    .join('\n\n')
  if (!text) throw Error('T3 has no saved result for this item.')
  // Preserve both the start and outcome of a large command. The desktop
  // protocol accepts Unicode scalars, including at a preview boundary.
  const half = 512 * 1024
  const truncated = text.length > half * 2
  return {
    text: truncated
      ? text.slice(0, half).toWellFormed() +
        '\n\n… middle omitted …\n\n' +
        text.slice(-half).toWellFormed()
      : text,
    truncated,
    diff: row.type === 'file_change',
  }
}
