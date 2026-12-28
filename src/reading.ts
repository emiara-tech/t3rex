// What an agent reads of a pane. It gets the lines that a program wrote, not the rows a terminal
// breaks them into, and the messages of a conversation without their markup.
import type { IBuffer, IMarker, Terminal } from '@xterm/xterm'
import type { Item } from './t3/types.ts'

export interface Ask {
  /** How many of the last lines. The default is what the person sees. */
  lines?: number | null
  /** The mark of the prompt at which a command was typed. Only what follows counts. */
  since?: number | null
  /** That command. The line with it is left out. */
  typed?: string
  /** Text to look for. */
  find?: string | null
}

/** A prompt at which an agent types a command. */
interface Mark {
  /** A line above the prompt, because a shell that draws its prompt again discards the markers
   * in it. Lines keep their distance when the terminal gets wider or narrower. */
  marker: IMarker
  /** How many lines below the marker the prompt is. */
  prompt: number
  /** The same for the first line on which the command can be. */
  first: number
  /** The program has cleared the screen. What it printed since starts in this row. */
  top?: number
}

export interface Passage {
  text: string
  /** How many lines come before and after the text. */
  above: number
  below: number
  /** A program has taken over the whole screen. */
  full: boolean
  found: boolean
}

/** Cells of one row. */
export interface Span {
  row: number
  x: number
  width: number
}

/** How many rows to look back for a text. A waiting agent asks again after every bit of output. */
const REACH = 5000
/** The most rows a prompt takes. Some shells draw it shorter when its command starts. */
const PROMPT = 8
const MESSAGES = 60

const bare = (text = '') => text.replace(/\s+/g, '')

/** The row where the line of a row starts. */
function start(buffer: IBuffer, row: number) {
  while (row > 0 && buffer.getLine(row)?.isWrapped) row--
  return row
}

/** The row after the line that starts here. */
function after(buffer: IBuffer, row: number) {
  do row++
  while (buffer.getLine(row)?.isWrapped)
  return row
}

function down(buffer: IBuffer, row: number, lines: number) {
  while (lines-- > 0) row = after(buffer, row)
  return row
}

function line(buffer: IBuffer, row: number) {
  const end = after(buffer, row)
  let text = ''
  for (; row < end; row++) text += buffer.getLine(row)?.translateToString(row === end - 1) ?? ''
  return text.trimEnd()
}

/** The row after the last one with text. */
function bottom(buffer: IBuffer) {
  let row = buffer.length
  while (row > 0 && !/\S/.test(buffer.getLine(row - 1)?.translateToString(true) ?? '')) row--
  return row
}

function count(buffer: IBuffer, from: number, to: number) {
  let lines = 0
  for (let row = from; row < to; row++) if (row === from || !buffer.getLine(row)?.isWrapped) lines++
  return lines
}

/** The last line between two rows that a test accepts. */
function last(buffer: IBuffer, from: number, to: number, accept: (row: number) => boolean) {
  for (let row = start(buffer, to - 1); row >= from; row = start(buffer, row - 1))
    if (accept(row)) return row
  return -1
}

/** Whether a line has a command on it. */
function holds(buffer: IBuffer, typed = '') {
  const command = bare(typed)
  return (row: number) => !!command && bare(line(buffer, row)).includes(command)
}

/** Reads a terminal. It can tell what a command printed from everything around it. */
export function reader(term: Terminal) {
  const marks = new Map<number, Mark>()

  // Erasing from the first cell on clears the screen, unless a shell draws its prompt again.
  term.parser.registerCsiHandler({ final: 'J' }, ([part]) => {
    const { active: buffer } = term.buffer
    const home = !part && !buffer.cursorX && !buffer.cursorY
    if (home && buffer.type === 'normal' && !term.modes.bracketedPasteMode)
      for (const mark of marks.values())
        if (down(buffer, mark.marker.line, mark.prompt) >= buffer.baseY) mark.top = buffer.baseY
    return false
  })

  /** Remember the prompt that is there now, at which a command is about to be typed. */
  function mark(typed?: string) {
    const { active: buffer } = term.buffer
    if (buffer.type === 'alternate') return null
    const cursor = buffer.baseY + buffer.cursorY
    const rows = [start(buffer, cursor)]
    while (rows[0] > 0 && cursor - rows[0] < PROMPT) rows.unshift(start(buffer, rows[0] - 1))
    const marker = term.registerMarker(rows[0] - cursor)
    const prompt = rows.length - 1
    // A line that has the same command already is an earlier one.
    const first = rows.slice(0, prompt).findLastIndex(holds(buffer, typed)) + 1
    marks.set(marker.id, { marker, prompt, first })
    if (marks.size > 8) {
      const [oldest] = marks.keys()
      marks.get(oldest)?.marker.dispose()
      marks.delete(oldest)
    }
    return marker.id
  }

  /** Where to read what came after a mark, and where that can be output at the earliest. */
  function since(id: number, typed?: string) {
    const { active: buffer } = term.buffer
    const mark = marks.get(id)
    if (mark?.top !== undefined) {
      const top = Math.min(mark.top, buffer.baseY)
      return [top, top]
    }
    // When the prompt is gone, everything that is left came after it.
    if (!mark || !term.markers.includes(mark.marker)) return [0, 0]
    const prompt = down(buffer, mark.marker.line, mark.prompt)
    const command = holds(buffer, typed)
    let row = down(buffer, mark.marker.line, mark.first)
    while (row < prompt + PROMPT) {
      const next = after(buffer, row)
      if (command(row)) return [next, next]
      row = next
    }
    // The command can still be on its way to the screen. Its line is never output.
    return [prompt, typed ? after(buffer, prompt) : prompt]
  }

  function read(ask: Ask): Passage {
    const { active: buffer } = term.buffer
    const full = buffer.type === 'alternate'
    const end = bottom(buffer)
    const { find } = ask
    const [from, output] = ask.since == null || full ? [0, 0] : since(ask.since, ask.typed)
    const found =
      !!find &&
      last(buffer, Math.max(output, end - REACH), end, (row) => line(buffer, row).includes(find)) >= 0
    let first = end
    let stop = end
    if (ask.lines || ask.since != null) {
      for (let left = ask.lines || Infinity; left > 0 && first > from; left--)
        first = Math.max(from, start(buffer, first - 1))
    } else {
      first = Math.min(end, start(buffer, buffer.viewportY))
      const edge = buffer.viewportY + term.rows
      if (edge < end) stop = after(buffer, start(buffer, edge - 1))
    }
    const text = []
    for (let row = first; row < stop; row = after(buffer, row)) text.push(line(buffer, row))
    return {
      text: text.join('\n').trimEnd(),
      above: count(buffer, from, first),
      below: count(buffer, stop, end),
      full,
      found,
    }
  }
  return { mark, read }
}

/** Find a text to point at. What the person has in view comes first, then what came last. */
export function locate(buffer: IBuffer, rows: number, text: string): Span[] {
  const end = bottom(buffer)
  const view = buffer.viewportY
  const shows = (row: number) => line(buffer, row).includes(text)
  let row = last(buffer, start(buffer, view), Math.min(end, view + rows), shows)
  if (row < 0) row = last(buffer, Math.max(0, end - REACH), end, shows)
  if (row < 0) return []
  const from = line(buffer, row).indexOf(text)
  const to = from + text.length
  const spans: Span[] = []
  // A wide character takes two cells, and some take several code units.
  let index = 0
  for (const stop = after(buffer, row); row < stop; row++) {
    const cells = buffer.getLine(row)
    let left = -1
    let right = 0
    for (let x = 0; cells && x < cells.length;) {
      const cell = cells.getCell(x)
      const size = cell?.getChars().length || 1
      const width = cell?.getWidth() || 1
      if (index + size > from && index < to) {
        if (left < 0) left = x
        right = x + width
      }
      index += size
      x += width
    }
    if (left >= 0) spans.push({ row, x: left, width: right - left })
  }
  return spans
}

/** The column after the last text in some rows. */
export function reach(buffer: IBuffer, from: number, to: number) {
  let end = 0
  for (let row = from; row < to; row++) {
    const cells = buffer.getLine(row)
    for (let x = cells?.length ?? 0; x-- > end;) {
      const cell = cells?.getCell(x)
      if (cell?.getChars().trim()) end = x + cell.getWidth()
    }
  }
  return end
}

type Row = Partial<Omit<Item, 'type' | 'input' | 'attachments'>> & {
  type: string
  input?: string
  error?: string
  attachments?: (string | undefined)[]
}

/** Name a tool call or another event in a few words. */
export function heading(row: Row) {
  return (
    row.title ||
    row.fileName ||
    row.toolName ||
    row.description ||
    (row.type === 'command_execution' && row.input?.split('\n', 1)[0].slice(0, 160)) ||
    row.type.replaceAll('_', ' ')
  )
}

function said(row: Row): string {
  const text = (row.text || row.markdown || '').trim()
  switch (row.type) {
    case 'user_message':
      return ['Person: ' + text, ...(row.attachments ?? [])].filter(Boolean).join('\n')
    case 'assistant_message':
    case 'assistant_text':
    case 'agent_message':
    case 'proposed_plan':
      return text && 'Agent: ' + text
    case 'todo_list':
      return (row.steps ?? [])
        .map((step) => (step.status === 'completed' ? '[x] ' : '[ ] ') + step.text)
        .join('\n')
    case 'notification':
    case 'system_notice':
    case 'error':
      return 'T3: ' + (row.message || row.error || row.title || '')
    case 'command_execution':
    case 'dynamic_tool':
    case 'file_change':
    case 'web_search':
    case 'file_search':
    case 'thread_created':
    case 'fork':
    case 'subagent':
      return `(${heading(row)}${row.status === 'failed' ? ', failed' : ''})`
    default:
      // Reasoning, and rows the person does not see either.
      return ''
  }
}

/** Read a conversation. The latest messages say how far it is. */
export function recall(rows: Row[], ask: Ask): Passage {
  let text = ''
  let before = ''
  for (const row of rows) {
    const next = said(row)
    if (!next) continue
    // What an agent did between two messages stays together.
    text += (before[0] === '(' && next[0] === '(' ? '\n' : '\n\n') + next
    before = next
  }
  const lines = text.trim().split('\n')
  const above = Math.max(0, lines.length - (ask.lines || MESSAGES))
  return {
    text: lines.slice(above).join('\n'),
    above,
    below: 0,
    full: false,
    found: !!ask.find && text.includes(ask.find),
  }
}
