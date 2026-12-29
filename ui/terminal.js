import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { SearchAddon } from '@xterm/addon-search'
import { UnicodeGraphemesAddon } from '@xterm/addon-unicode-graphemes'
import { awaitCharacter, composing, onReturn } from './keyboard.js'
import { locate, reach, reader } from '../src/reading.ts'

function node(tag, name, text) {
  const el = document.createElement(tag)
  el.className = name
  if (text) el.textContent = text
  return el
}

const theme = {
  background: getComputedStyle(document.documentElement).getPropertyValue('--terminal').trim(),
  foreground: '#dce4ef',
  cursor: '#9aebcf',
  cursorAccent: '#122120',
  selectionBackground: '#416071',
  selectionInactiveBackground: '#3b4758',
  black: '#292d38',
  red: '#ff9297',
  green: '#8de1b8',
  yellow: '#ebc385',
  blue: '#90baff',
  magenta: '#ccb0ff',
  cyan: '#86d8ec',
  white: '#dce4ef',
  brightBlack: '#7d899e',
  brightRed: '#ffacb4',
  brightGreen: '#b2f3d4',
  brightYellow: '#ffdfab',
  brightBlue: '#b4ceff',
  brightMagenta: '#e0c7ff',
  brightCyan: '#b4f4ff',
  brightWhite: '#fbfcff',
}

export function createTerminal(host, id, api) {
  const term = new Terminal({
    allowProposedApi: true,
    allowTransparency: false,
    screenReaderMode: false,
    fontFamily: '"SF Mono", Menlo, "JetBrains Mono", "DejaVu Sans Mono", monospace',
    fontSize: 14,
    lineHeight: 1.21,
    letterSpacing: 0,
    cursorBlink: true,
    cursorStyle: 'block',
    cursorInactiveStyle: 'outline',
    scrollback: 30000,
    fastScrollModifier: 'alt',
    smoothScrollDuration: 0,
    macOptionIsMeta: false,
    theme,
    windowsMode: false,
    scrollOnUserInput: true,
    scrollOnEraseInDisplay: true,
    linkHandler: {
      activate(event, uri) {
        event.preventDefault()
        if (event.isTrusted && /^https?:\/\//i.test(uri)) api.browse(uri)
      },
    },
  })
  host.classList.add('shell')
  const surface = node('div', 'terminal')
  // WebKit can deliver a paste through the Edit menu, middle button or
  // Shift+Insert without going through a workspace accelerator. Intercept it
  // before xterm normalizes newlines and forwards them as carriage returns.
  surface.addEventListener(
    'paste',
    (event) => {
      event.preventDefault()
      event.stopImmediatePropagation()
      if (event.isTrusted) api.paste(event.clipboardData?.getData('text/plain') || '')
    },
    true,
  )
  surface.addEventListener(
    'beforeinput',
    (event) => {
      if (
        ['insertFromPaste', 'insertFromDrop', 'insertFromPasteAsQuotation'].includes(event.inputType)
      ) {
        event.preventDefault()
        event.stopImmediatePropagation()
      }
    },
    true,
  )
  surface.addEventListener('drop', (event) => event.preventDefault())
  const fit = new FitAddon(),
    search = new SearchAddon()
  term.loadAddon(fit)
  term.loadAddon(search)
  term.loadAddon(new UnicodeGraphemesAddon())
  // An application in a PTY must not set/read the OS clipboard or resize the app.
  term.parser.registerOscHandler(52, () => true)
  term.parser.registerOscHandler(1337, () => true)
  const bar = node('div', 'term-find')
  const query = node('input', 'query')
  query.type = 'search'
  query.placeholder = 'Find in terminal'
  query.setAttribute('aria-label', query.placeholder)
  const closeFind = () => {
    bar.hidden = true
    search.clearDecorations()
    term.focus()
  }
  const find = (up = false) => {
    if (!query.value) {
      search.clearDecorations()
      return
    }
    const style = {
      decorations: {
        matchBackground: '#514b3d',
        matchBorder: '#76694d',
        matchOverviewRuler: '#998351',
        activeMatchBackground: '#83672f',
        activeMatchBorder: '#f6cd87',
        activeMatchColorOverviewRuler: '#f6cd87',
      },
    }
    if (up) search.findPrevious(query.value, style)
    else search.findNext(query.value, style)
  }
  bar.append(
    query,
    api.button('up', 'Previous match', () => find(true)),
    api.button('down', 'Next match', () => find()),
    api.button('close', 'Close search', closeFind),
  )
  onReturn(query, (e) => {
    e.preventDefault()
    find(e.shiftKey)
  })
  query.onkeydown = (e) => {
    if (e.key === 'Escape' && !composing(e)) closeFind()
  }
  query.oninput = () => find()
  bar.hidden = true
  const stopped = node('div', 'stopped')
  const reason = node('span', '')
  const restart = node('button', 'primary', 'New shell')
  stopped.append(reason, restart)
  stopped.hidden = true
  host.append(surface, bar, stopped)
  let disposed = false,
    mounted = false,
    live = false,
    width = 0,
    height = 0,
    opening = false
  let pending = 0,
    flushing = [],
    generation = 0
  const post = (data) => api.send({ ...data, id })
  const size = () => ({ cols: term.cols, rows: term.rows })
  term.onData((text) => {
    if (live) post({ op: 'input', text })
  })
  term.onBinary((text) => {
    if (live) post({ op: 'binary', data: btoa(text) })
  })
  term.onTitleChange((title) => api.title(title.replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, 140)))
  term.onBell(() => api.bell())
  term.onSelectionChange(() => api.selected(term.hasSelection()))
  term.attachCustomKeyEventHandler((event) => {
    if (event.defaultPrevented || api.reserved(event)) return false
    // xterm handles the resulting keypress, including the normal carriage return.
    return event.type !== 'keydown' || composing(event) || !awaitCharacter(event)
  })
  term.onResize(({ cols, rows }) => {
    if (mounted && live) post({ op: 'size', size: { cols, rows } })
  })
  // The DOM renderer rounds its canvas to whole pixels. Near a cell
  // boundary a fit can differ by one column depending on the previous
  // grid. Restore the same columns after a split, zoom or window resize.
  const columns = new Map()
  function layout() {
    if (disposed || host.clientWidth < 6 || host.clientHeight < 6 || !host.getClientRects().length)
      return
    if (!opening) {
      opening = true
      term.open(surface)
    }
    if (width !== surface.clientWidth || height !== surface.clientHeight) {
      width = surface.clientWidth
      height = surface.clientHeight
      const key = width + '/' + devicePixelRatio
      const previous = columns.get(key)
      const proposed = previous && fit.proposeDimensions()
      if (previous && proposed && Math.abs(proposed.cols - previous) === 1) {
        term.resize(previous, proposed.rows)
      } else {
        fit.fit()
        columns.set(key, term.cols)
        if (columns.size > 32) columns.delete(columns.keys().next().value)
      }
    }
    if (!mounted) {
      mounted = true
      post({ op: 'mount', size: size() })
    }
  }
  restart.onclick = () => {
    stopped.hidden = true
    live = false
    generation++
    post({ op: 'mount', size: size(), restart: true })
    term.focus()
  }
  const observer = new ResizeObserver(layout)
  observer.observe(surface)
  const passages = reader(term)
  /** The cells of the terminal in pixels, from the corner of the pane. */
  function grid() {
    const screen = surface.querySelector('.xterm-screen')?.getBoundingClientRect()
    if (!screen?.width) return
    const { left, top } = host.getBoundingClientRect()
    return {
      left: screen.left - left,
      top: screen.top - top,
      width: screen.width / term.cols,
      height: screen.height / term.rows,
    }
  }
  /** Where some rows are, in pixels below the top of the pane. Null when they are out of view. */
  function place(row, count) {
    const cells = grid()
    const first = row - term.buffer.active.viewportY
    if (!cells || first < 0 || first + count > term.rows) return null
    const top = cells.top + first * cells.height
    return { top, bottom: top + count * cells.height }
  }
  // Texts that agents point at. A new width moves them to other cells.
  const pointers = new Set()
  const point = () => pointers.forEach((pointer) => pointer.draw())
  term.onResize(point)
  term.buffer.onBufferChange(point)
  function receive(event) {
    switch (event.type) {
      case 'attached':
      case 'reset':
        live = false
        generation++
        stopped.hidden = true
        // Parse queued bytes before resetting. A late callback from an older
        // stream must never put the emulator into interactive mode during replay.
        term.write('', () => {
          if (!disposed) term.reset()
        })
        api.status('Restoring')
        break
      case 'output': {
        const decoded = atob(event.data)
        const data = Uint8Array.from(decoded, (c) => c.charCodeAt(0))
        pending += data.byteLength
        term.write(data, () => {
          pending -= data.byteLength
          if (pending < 128 * 1024) {
            for (const fn of flushing) fn()
            flushing = []
          }
        })
        break
      }
      case 'live': {
        const current = generation
        term.write('', () => {
          if (disposed || current !== generation) return
          live = true
          post({ op: 'size', size: size() })
          api.status('Running')
          point()
        })
        break
      }
      case 'exit':
        live = false
        generation++
        reason.textContent = event.status === 'Success' ? 'Shell exited' : event.status
        restart.textContent = event.status.startsWith('Connection lost') ? 'Reattach' : 'New shell'
        stopped.hidden = false
        api.status('Exited')
        break
    }
  }
  return {
    term,
    setTextSize(size) {
      if (term.options.fontSize === size) return
      term.options.fontSize = size
      // The pane's bounding box did not change. Force the next layout to
      // remeasure cells and propagate its new columns and rows to the PTY.
      columns.clear()
      width = height = 0
    },
    layout,
    receive,
    get live() {
      return live
    },
    get generation() {
      return generation
    },
    get selection() {
      return term.getSelection()
    },
    get pending() {
      return pending
    },
    wait() {
      return pending < 512 * 1024 ? null : new Promise((resolve) => flushing.push(resolve))
    },
    paste(text) {
      if (live) {
        term.focus()
        term.paste(text)
      }
    },
    focus() {
      layout()
      term.focus()
    },
    find() {
      bar.hidden = false
      query.focus()
      query.select()
    },
    clear() {
      term.clear()
    },
    /** What an agent reads here, once everything that arrived is on the screen. */
    read({ mark, ...ask }) {
      return new Promise((resolve) =>
        term.write('', () => {
          if (disposed) return resolve(undefined)
          resolve({
            ...passages.read(ask),
            bracketed: term.modes.bracketedPasteMode,
            appKeys: term.modes.applicationCursorKeysMode,
            mark: mark ? passages.mark(ask.typed) : null,
          })
        }),
      )
    },
    /** Set off a text. The highlight stays with it while the terminal scrolls. */
    point(text) {
      let rows = []
      const erase = () => rows.forEach((row) => row.dispose())
      const pointer = {
        draw() {
          erase()
          const buffer = term.buffer.active
          rows = locate(buffer, term.rows, text).map(({ row, x, width }) => {
            const marker = term.registerMarker(row - buffer.baseY - buffer.cursorY)
            const color = { backgroundColor: '#51478a', foregroundColor: '#ffffff' }
            term.registerDecoration({ marker, x, width, ...color })
            return marker
          })
        },
        /** Whether the text is still in the terminal. */
        get found() {
          return rows.length > 0 && !rows[0].isDisposed
        },
        place: () => (pointer.found ? place(rows[0].line, rows.length) : null),
        reveal() {
          const top = Math.max(0, rows[0].line - Math.floor(term.rows / 3))
          // After a resize xterm counts one scroll from where the view was before. That puts it
          // right, so the second one arrives.
          term.scrollToLine(top)
          term.scrollToLine(top)
        },
        dispose() {
          pointers.delete(pointer)
          erase()
        },
      }
      pointers.add(pointer)
      pointer.draw()
      return pointer
    },
    /** Where the person types. */
    prompt() {
      const { baseY, cursorY } = term.buffer.active
      return place(baseY + cursorY, 1)
    },
    /** Where the text between two heights ends, in pixels from the left of the pane. */
    edge(top, bottom) {
      const cells = grid()
      const { active: buffer } = term.buffer
      const row = (y) => buffer.viewportY + Math.max(0, (y - cells.top) / cells.height)
      const from = Math.floor(row(top)),
        to = Math.ceil(row(bottom)),
        cursor = buffer.baseY + buffer.cursorY
      const typed = cursor >= from && cursor < to ? buffer.cursorX + 1 : 0
      return cells.left + Math.max(reach(buffer, from, to), typed) * cells.width
    },
    drawn: (then) => term.onRender(then),
    reconnect() {
      mounted = false
      live = false
      generation++
      layout()
    },
    dispose() {
      disposed = true
      observer.disconnect()
      for (const fn of flushing) fn()
      term.dispose()
    },
  }
}
