// Where the person sees what agents do. An agent shows up in the panes it works in: a label in
// the head of the pane, a highlight on text it points at and a note beside that. Notes wait for
// the person and never take the keyboard by themselves.
import { button, el } from './icons.js'

const GAP = 6

export function agentView({ tiles, paneOf, send, changed }) {
  let panes = {},
    notes = [],
    touched = 0
  // Notes that are answered here but not yet gone from the workspace.
  const answered = new Set()
  for (const type of ['keydown', 'pointerdown'])
    window.addEventListener(type, () => (touched = performance.now()), true)

  const open = (t) => notes.filter((note) => note.pane === t.id && !answered.has(note.id))

  /** What the head of a pane says about agents, with a detail and a style. */
  function label(t) {
    const { by, doing, asks } = panes[t.id] ?? {}
    const { agents: access } = paneOf(t.id)
    if (asks === 'run')
      return [by + ' suggests a command', 'Return runs it. Ctrl C clears it.', 'waiting']
    if (asks === 'secret')
      return ['Password needed', doing + ' asks for it. ' + by + ' ran it.', 'waiting']
    if (doing) return [by + ' · ' + doing, by + ' is working here. You can type too.', 'busy']
    if (access === 'hidden') return ['Hidden from agents', '', 'plain']
    if (t.kind === 'agent') return by ? ['Opened by ' + by] : []
    if (access !== 'run') return []
    if (by) return [by + '’s shell', by + ' opened this shell and runs commands in it.']
    return ['Open to agents', 'Agents can run commands in this shell.']
  }

  /** A word for what a pane wants from the person, and the thing itself. */
  function wants(t) {
    const { asks, doing } = panes[t.id] ?? {}
    if (asks) return { word: asks === 'run' ? 'Command' : 'Password', about: doing }
    const note = open(t).find((note) => note.choices.length)
    return note && { word: 'Question', about: note.text }
  }

  function answer(t, note, choice) {
    answered.add(note.id)
    send({ op: 'answer', note: note.id, choice })
    render(t)
    changed()
  }

  function press(text, action) {
    const node = el('button', '', text)
    // A click leaves the keyboard where it is.
    node.onmousedown = (e) => e.preventDefault()
    node.onclick = action
    return node
  }

  function create(t, note) {
    const node = el('div', note.hint ? 'note hint' : 'note')
    if (note.hint) {
      node.textContent = note.hint
      return { node, note }
    }
    const pointer = note.find ? t.view.point?.(note.find) : undefined
    const show = press('Show it', () => pointer.reveal())
    show.className = 'note-show'
    node.tabIndex = -1
    node.setAttribute('role', 'group')
    node.setAttribute('aria-label', 'Note from ' + note.by)
    const head = el('div', 'note-head')
    const close = button('close', 'Close note', () => answer(t, note, null))
    head.append(el('strong', 'ellipsis', note.by), show, close)
    node.append(head)
    if (note.text) node.append(el('p', '', note.text))
    if (note.choices.length) {
      const list = el('div', 'note-choices')
      note.choices.forEach((choice, i) => {
        const option = press('', () => answer(t, note, i))
        option.append(el('kbd', '', String(i + 1)), el('span', '', choice))
        list.append(option)
      })
      node.append(list)
    }
    node.onkeydown = (e) => {
      if (e.repeat || e.ctrlKey || e.altKey || e.metaKey) return
      if (e.key === 'Escape') t.view.focus()
      else if (note.choices[e.key - 1]) answer(t, note, e.key - 1)
      else return
      e.preventDefault()
      e.stopPropagation()
    }
    return { node, note, pointer, show }
  }

  /** Bring the label and the notes of a pane up to date. */
  function render(t) {
    if (!t.by) t.name.after((t.by = el('span')))
    const [text = '', detail = '', style = ''] = label(t)
    t.by.className = 'by ellipsis ' + style
    t.by.textContent = text
    t.by.title = detail || text
    t.by.hidden = !text
    t.root.classList.toggle('shared', !!panes[t.id])
    t.root.classList.toggle('waiting', style === 'waiting')
    const wanted = new Map(open(t).map((note) => [note.id, note]))
    const { by, doing, asks } = panes[t.id] ?? {}
    if (asks === 'run')
      wanted.set(asks, { hint: 'Return runs this command from ' + by + '. Ctrl C clears it.' })
    if (asks === 'secret') wanted.set(asks, { hint: doing + ' asks for this. ' + by + ' ran it.' })
    t.notes ??= new Map()
    for (const [id, { node, pointer }] of t.notes) {
      if (wanted.has(id)) continue
      const focused = node.contains(document.activeElement)
      pointer?.dispose()
      node.remove()
      t.notes.delete(id)
      if (focused) t.view.focus()
    }
    for (const [id, note] of wanted) {
      if (t.notes.has(id)) continue
      const card = create(t, note)
      t.root.append(card.node)
      t.notes.set(id, card)
    }
    if (t.notes.size) t.follow ??= t.view.drawn?.(() => settle(t))
    else {
      t.follow?.dispose()
      t.follow = undefined
    }
    settle(t)
  }

  /** Put each note beside what it is about without covering text. A note about something that is
   * out of view, or about the whole pane, goes into the corner. */
  function settle(t) {
    if (!t.notes?.size || t.root.hidden) return
    const top = t.surface.offsetTop
    let corner = t.head.offsetHeight + GAP
    for (const { node, note, pointer, show } of t.notes.values()) {
      const at = note.hint ? t.view.prompt() : pointer?.place()
      const height = node.offsetHeight,
        right = t.root.clientWidth - node.offsetWidth - 10,
        end = t.root.clientHeight - (note.hint ? 1 : GAP)
      let x = right,
        y = corner
      if (at) {
        const level = note.hint ? (at.top + at.bottom - height) / 2 : at.top - 7
        y = Math.max(corner, Math.min(end - height, top + level))
        // A hint is a little higher than its line, which is the only one it has to clear.
        const [above, below] = note.hint ? [at.top + 1, at.bottom - 1] : [y - top, y - top + height]
        x = t.view.edge(above, below) + 14
        if (x > right) {
          // The lines are long. Keep at least the highlight and the prompt free.
          const keep = [at, t.view.prompt()].filter(Boolean)
          const free = (y) =>
            y >= corner &&
            y + height <= end &&
            keep.every((row) => y > top + row.bottom || y + height < top + row.top)
          const spots = keep.flatMap((row) => [top + row.bottom + GAP, top + row.top - GAP - height])
          y = spots.find(free) ?? corner
          x = right
        }
      } else corner += height + GAP
      node.style.top = y + 'px'
      node.style.left = Math.max(10, x) + 'px'
      if (show) show.hidden = !!at || !pointer?.found
    }
  }

  /** Let the person notice that an agent read a pane. */
  function glance(t, by) {
    const now = performance.now()
    if (!by || panes[t.id]?.doing || now - t.glanced < 5000) return
    t.glanced = now
    t.root.classList.add('glanced')
    setTimeout(() => t.root.classList.remove('glanced'), 900)
  }

  return {
    /** Take over what the workspace says about agents. */
    show(event) {
      ;({ panes, notes } = event)
      for (const id of answered) if (!notes.some((note) => note.id === id)) answered.delete(id)
      for (const t of tiles.values()) render(t)
      changed()
    },
    /** Read the window for an agent. */
    async look({ ticket, by, panes: asked }) {
      const screens = {}
      await Promise.all(
        asked.map(async ({ id, ...ask }) => {
          const t = tiles.get(id)
          if (!t) return
          glance(t, by)
          screens[id] = await t.view.read(ask)
        }),
      )
      const all = {}
      for (const [id, t] of tiles) {
        const selection = (t.view.selected?.() ?? t.view.selection).slice(0, 5000)
        all[id] = { status: t.status, working: !!t.working, selection }
      }
      const idle = (performance.now() - touched) / 1000
      send({ op: 'seen', ticket, seen: { focused: document.hasFocus(), idle, tiles: all, screens } })
    },
    render,
    settle,
    wants,
    /** Put the keyboard where a pane waits for the person. No choice is made for them. */
    review(t) {
      const card = [...t.notes.values()].find(({ note }) => note.choices?.length)
      if (card) card.node.focus({ preventScroll: true })
      else t.view.focus()
    },
  }
}
