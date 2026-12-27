// A handoff inserts two newlines between sources. Unified diff content lines
// (including empty ones) have a prefix, so an unprefixed blank line ends a
// patch. Git's binary format uses blank lines between its own payloads.
export function handoffParts(text: string) {
  const parts: { source: string; patch: boolean }[] = []
  let start = 0
  let patch = false
  for (const boundary of text.matchAll(/(?:^|\r?\n\r?\n)(?=[^\r\n])/g)) {
    const at = boundary.index + boundary[0].length
    const next = text.startsWith('diff --git ', at) && text.indexOf('\n', at) !== -1
    if (patch === next) continue
    if (patch && /^(?:literal|delta) \d+\r?\n/.test(text.slice(at, at + 40))) continue
    if (boundary.index > start) parts.push({ source: text.slice(start, boundary.index), patch })
    start = at
    patch = next
  }
  if (text.length > start) parts.push({ source: text.slice(start), patch })
  return parts
}
