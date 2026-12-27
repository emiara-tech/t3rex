// Optional revisioned updates for a single pane. The initial snapshot and a
// reconnect always stand alone. Only immutable display rows are shared.
export type DisplayRow = { id: string; text?: string }
export type Contents = {
  rows: DisplayRow[]
  history: unknown[]
  providers: unknown[]
}
type Change = {
  start: number
  remove: number
  insert: DisplayRow[]
  prefixLength?: number
}
export type Frame = Partial<Contents> & {
  frame: string
  base?: string
  change?: Change
}
export type Decoded = Contents & { frame: string }

function difference(before: DisplayRow[], after: DisplayRow[]): Change | undefined {
  let start = 0
  const both = Math.min(before.length, after.length)
  while (start < both && before[start] === after[start]) start++
  if (start === before.length && start === after.length) return
  let keep = 0
  while (keep < both - start && before[before.length - keep - 1] === after[after.length - keep - 1])
    keep++
  const remove = before.length - start - keep
  const insert = after.slice(start, after.length - keep)
  const previous = before[start]
  const next = insert[0]
  // The first changed row is usually a growing assistant message. Retain
  // its text prefix and transmit all its other fields, including final status.
  // If a chunk ended with half of a character, the desktop saw a replacement
  // character. Send the repaired row whole when the next chunk completes it.
  if (
    remove &&
    previous?.text &&
    next?.id === previous.id &&
    previous.text.isWellFormed() &&
    next.text?.startsWith(previous.text)
  ) {
    insert[0] = { ...next, text: next.text.slice(previous.text.length) }
    return { start, remove, insert, prefixLength: previous.text.length }
  }
  return { start, remove, insert }
}

export class FrameEncoder {
  #last?: { frame: string; rows: DisplayRow[]; history: string; providers: string }

  encode(frame: string, content: Contents): Frame {
    const before = this.#last
    const { rows, history, providers } = content
    this.#last = { frame, rows, history: JSON.stringify(history), providers: JSON.stringify(providers) }
    if (!before) return { frame, ...content }
    return {
      frame,
      base: before.frame,
      change: difference(before.rows, rows),
      history: before.history === this.#last.history ? undefined : history,
      providers: before.providers === this.#last.providers ? undefined : providers,
    }
  }
}

// On a missed frame the client requests a full snapshot. It never applies a
// splice to a different revision, even if the pane or thread id was reused.
export function decodeFrame(previous: Decoded | undefined, frame: Frame): Decoded | undefined {
  if (frame.base === undefined) {
    if (!frame.rows || !frame.history || !frame.providers) return
    return { frame: frame.frame, rows: frame.rows, history: frame.history, providers: frame.providers }
  }
  if (!previous || previous.frame !== frame.base) return
  let rows = previous.rows
  if (frame.change) {
    const { start, remove, insert, prefixLength } = frame.change
    if (
      !Number.isInteger(start) ||
      start < 0 ||
      !Number.isInteger(remove) ||
      remove < 0 ||
      start + remove > rows.length ||
      !Array.isArray(insert)
    )
      return
    const parts = insert.slice()
    if (prefixLength !== undefined) {
      const prior = rows[start],
        next = parts[0]
      if (
        !remove ||
        !prior?.text ||
        prior.id !== next?.id ||
        prior.text.length !== prefixLength ||
        typeof next.text !== 'string'
      )
        return
      parts[0] = { ...next, text: prior.text + next.text }
    }
    rows = rows.slice(0, start).concat(parts, rows.slice(start + remove))
  }
  return {
    frame: frame.frame,
    rows,
    history: frame.history ?? previous.history,
    providers: frame.providers ?? previous.providers,
  }
}
