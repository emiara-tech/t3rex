import { agentView } from './agents.js'
import { createAgent } from './chat.js'
import { desktopJson } from '../src/desktop.ts'
import { createTerminal } from './terminal.js'
import { el, icon, button } from './icons.js'
import { panels } from './panels.js'
import { onboarding } from './setup.js'
import { composing } from './keyboard.js'
import { commitCharacter, editShortcut, installEditing } from './editing.js'

const $ = (id) => document.getElementById(id)
const desk = $('desk')
const tiles = new Map(),
  images = new Map(),
  dividers = new Map()
let book,
  geometry,
  mac,
  home,
  remote,
  currentTab,
  session,
  prefix = false,
  repeat = false,
  prefixTimer
let toastTimer,
  dragging,
  requestFocus,
  focusFrame,
  pasteTarget,
  tabDrag,
  tabKey = '',
  waiting = false,
  fatalMessage = '',
  openingKind = 'shell',
  lastStatus = '',
  lastName = ''
const native = (raw) => window.webkit.messageHandlers.studio.postMessage(raw)
const reconnect = () => native(book ? 'reattach' : 'retry')
const send = (message) => {
  if (waiting) {
    dialogs.busy(fatalMessage || 'Workspace disconnected.', reconnect)
    return false
  }
  const line = desktopJson(message)
  // Allow both versions of a full, JSON-escaped draft. PTYs have a
  // separate 2 MB framing limit and can survive desktop app upgrades.
  const limit = message.op === 'input' || message.op === 'binary' ? 2000000 : 8 * 1024 * 1024
  if (new TextEncoder().encode(line).length >= limit) {
    toast('This action exceeds the desktop message limit. Shorten the text.')
    return false
  }
  native(line)
  return true
}
const action = (action, extra = {}) => {
  if (action === 'close' && tiles.get(extra.id)?.view.draft?.dirty)
    return toast('Save the draft before closing this pane.')
  return send({ op: 'edit', edit: { action, ...extra } })
}
const active = () => tiles.get(currentTab?.focus)
const focus = () => {
  if (!dialogs.active) active()?.view.focus()
}
const dialogs = panels(focus)
const setup = onboarding({
  dialogs,
  uid,
  native,
  send,
  focus,
  toast,
  label,
  context: () => ({
    session,
    home,
    remote,
    book,
    tiles,
    active: currentTab?.focus,
    activate(id) {
      if (currentTab?.focus === id) return focus()
      requestFocus = tiles.get(id)
      setFocus(id)
    },
  }),
  pick() {
    openingKind = 'setup'
    native('open')
  },
})
const getStarted = () => setup.open({ source: active()?.kind === 'agent' ? active().id : undefined })
const newProject = () => setup.open({ project: true })
const agents = agentView({
  tiles,
  paneOf: (id) => book.panes[id],
  send: (message) => !waiting && send(message),
  changed: () => refreshActivity(),
})
const titleOf = (t) => t.name || book.panes[t.focus]?.title || 'Workspace'
const allIds = (tree) =>
  tree.type === 'pane' ? [tree.id] : [...allIds(tree.first), ...allIds(tree.second)]
function toast(text) {
  $('notice').textContent = text
  $('notice').hidden = false
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => ($('notice').hidden = true), 5500)
}
$('notice').onclick = () => ($('notice').hidden = true)
function uid() {
  if (crypto.randomUUID) return crypto.randomUUID()
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  bytes[6] = (bytes[6] & 15) | 64
  bytes[8] = (bytes[8] & 63) | 128
  return [...bytes]
    .map((v, i) => ([4, 6, 8, 10].includes(i) ? '-' : '') + v.toString(16).padStart(2, '0'))
    .join('')
}
function label(path) {
  return path === home ? '~' : path?.startsWith(home + '/') ? '~' + path.slice(home.length) : path || ''
}
function add(kind, place = 'tab', source = currentTab?.focus, text = '') {
  if (!source) return chooseFolder(kind)
  send({ op: 'add', source, kind, place, text })
}
function opposite(id = currentTab?.focus) {
  const tile = tiles.get(id)
  if (!tile) return
  if (tile.kind === 'shell') {
    const text = tile.view.selection
    add('agent', text ? 'here' : 'split', id, text)
  } else add('shell', 'split', id)
}
function openFolder() {
  return chooseFolder('shell')
}
let projectPicker
function t3Projects() {
  if (!book || waiting) return
  projectPicker = dialogs.loading('T3 projects', 'Reading projects and worktrees…')
  send({ op: 'projects' })
}
async function showProjects({ locations, message }) {
  const finish = projectPicker
  projectPicker = undefined
  if (!finish?.()) return
  if (message) {
    if (await dialogs.confirm('Cannot load T3 projects', message, 'Set up T3Rex')) getStarted()
    return
  }
  if (!locations?.length) {
    const open = await dialogs.confirm(
      'No T3 projects yet',
      'Use setup to create or choose a project folder and prepare your first draft.',
      'Set up T3Rex',
    )
    if (open) getStarted()
    return
  }
  const open = new Map(book.sessions.map((s) => [s.root, s]))
  if (session) open.set(session.root, session)
  dialogs.choose(
    'T3 projects',
    locations.map(({ title, path, branch, worktree, count }) => {
      const existing = open.get(path)
      const name = worktree ? title + ' · ' + (branch || path.split('/').at(-1)) : title
      const description = [label(path), count + (count === 1 ? ' conversation' : ' conversations')].join(
        ' · ',
      )
      const select = existing
        ? () => action('session', { id: existing.id })
        : () => send({ op: 'open', folder: path, kind: 'agent' })
      return {
        ...item(
          name,
          worktree ? 'branch' : 'project',
          select,
          existing ? 'Resume' : 'Open',
          '',
          description,
        ),
        active: session && session.id === existing?.id,
      }
    }),
  )
}
async function chooseFolder(kind) {
  if (!book || waiting) return
  if (!remote) {
    openingKind = kind
    return native('open')
  }
  const path = await dialogs.edit('Open folder on ' + remote, session?.root || home, false, 'Open')
  if (!path) return
  const folder = path === '~' ? home : path.startsWith('~/') ? home + path.slice(1) : path
  if (!folder.startsWith('/')) return toast('Enter an absolute path on the remote host.')
  send({ op: 'open', folder, kind })
}
function openHome() {
  send({ op: 'open', folder: home })
}
function bounds() {
  if (!waiting) send({ op: 'bounds', width: desk.clientWidth, height: desk.clientHeight })
}
function openShellInProject() {
  if (session) send({ op: 'open', folder: session.root, duplicate: true })
  else openFolder()
}
function setFocus(id) {
  if (id && currentTab?.focus !== id) action('focus', { id })
}
async function browse(url) {
  if (remote) return copyRemote('Copy this link?', url)
  if (await dialogs.confirm('Open in your browser?', url, 'Open link')) send({ op: 'browse', url })
}
async function copyRemote(title, text) {
  if (await dialogs.confirm(title, text, 'Copy')) native('copy:' + text)
}

function agentMessage(tile, m) {
  const id = tile.id
  switch (m.kind) {
    case 'copy':
      native('copy:' + m.text)
      break
    case 'browse':
      browse(m.url)
      break
    case 'image': {
      if (images.size >= 100 || waiting) return m.done(null)
      const ticket = uid()
      images.set(ticket, { id, done: m.done })
      if (!send({ op: 'image', id, ticket, path: filePath(m.path) })) {
        images.delete(ticket)
        m.done(null)
      }
      break
    }
    case 'reveal':
      if (remote) return copyRemote('Copy the path on ' + remote + '?', filePath(m.path))
      send({ op: 'reveal', id, path: filePath(m.path) })
      break
    case 'openThread':
      send({ op: 'resume', id, thread: m.thread })
      break
    case 'shell':
      add('shell', 'split', id)
      break
    case 'projects':
      t3Projects()
      break
    case 'setup':
      setup.open({ source: id })
      break
    case 'draft':
      return send({ op: 'draft', id, text: m.text, base: m.base })
    case 'draftStatus':
      return refreshStatus()
    case 'reviewed':
      return send({ op: 'reviewed', id })
    case 'retry':
      if (waiting) return reconnect()
      return send({ op: 'action', id, data: m })
    case 'preferences':
      send({ op: 'preferences', id, value: m.value })
      break
    default:
      return send({ op: 'action', id, data: m })
  }
}
function filePath(input) {
  try {
    return decodeURIComponent(input.replace(/[?#].*$/, '').replace(/:\d+(?::\d+)?$/, ''))
  } catch {
    return input
  }
}
function styleRect(node, r) {
  node.style.left = r.x + 'px'
  node.style.top = r.y + 'px'
  node.style.width = r.w + 'px'
  node.style.height = r.h + 'px'
}
function refreshStatus() {
  const tile = active()
  const title = session?.name || (remote ? 'SSH · ' + remote : 'Workspace')
  // Leave the toolbar actions reachable when a long session name is open.
  const length = Math.max(6, Math.min(32, Math.floor((innerWidth - 378) / 9)))
  const name = [...title].length > length ? [...title].slice(0, length - 1).join('') + '…' : title
  if (name !== lastName) {
    native('session:' + name)
    lastName = name
  }
  let status = tile
    ? [
        tile.kind === 'shell' ? 'Shell' : 'Agent',
        tile.status === 'Running' || tile.status === 'Draft' ? null : tile.status,
        tile.view.draft?.failure
          ? 'Draft not saved'
          : tile.view.draft?.dirty
            ? 'Saving…'
            : tile.view.draft?.value
              ? 'Draft saved'
              : null,
        currentTab.zoom ? 'Zoomed' : null,
        label(book.panes[tile.id]?.folder),
      ]
        .filter(Boolean)
        .join('   ·   ')
    : 'Choose a folder or reopen a pane'
  if (remote) status = 'SSH ' + remote + '   ·   ' + status
  status = status.replace(/[\n\r\t]/g, ' ')
  if (status !== lastStatus) {
    native('status:' + status)
    lastStatus = status
  }
}
function renderHead(t) {
  const pane = book.panes[t.id]
  if (!pane) return
  const selected = t.id === currentTab?.focus
  t.root.classList.toggle('active', selected)
  t.root.classList.toggle('solo', selected && currentTab.tree.type === 'pane')
  const name = t.kind === 'shell' && t.title ? t.title : pane.title
  t.name.textContent = name
  t.name.title = pane.folder
  t.statusEl.textContent = ['Running', 'Draft', 'Idle', 'Done'].includes(t.status) ? '' : t.status
  t.statusEl.classList.toggle('busy', ['Working', 'Queued', 'Preparing', 'Waiting'].includes(t.status))
  t.statusEl.classList.toggle('request', !!t.request)
  t.zoom.hidden = currentTab?.tree.type === 'pane'
  const zoomed = selected && currentTab?.zoom
  if (t.zoomed !== zoomed) {
    t.zoom.replaceChildren(icon(zoomed ? 'restore' : 'zoom'))
    t.zoom.title = zoomed ? 'Restore layout' : 'Zoom pane'
    t.zoom.setAttribute('aria-label', t.zoom.title)
    t.zoomed = zoomed
  }
}
function createTile(pane) {
  const { id, kind } = pane
  const root = el('section', 'tile'),
    head = el('div', 'tile-head'),
    surface = el('div', 'surface')
  root.dataset.id = id
  root.dataset.kind = kind
  root.setAttribute('aria-label', kind === 'shell' ? 'Terminal pane' : 'Agent pane')
  const name = el('span', 'name ellipsis'),
    statusEl = el('span', 'signal-label')
  const t = {
    id,
    kind,
    root,
    head,
    surface,
    name,
    statusEl,
    status: '',
  }
  const actions = el('span', 'actions')
  const zoom = (t.zoom = button('zoom', 'Zoom pane', () => {
    setFocus(id)
    action('zoom')
  }))
  zoom.classList.add('shrink')
  const more = button('more', 'Pane actions', (e) => paneMenu(t, e))
  actions.append(
    zoom,
    more,
    button('close', 'Close pane and keep it available to reopen', () => action('close', { id })),
  )
  head.append(icon(kind), name, statusEl)
  root.append(surface)
  root.onpointerdown = (e) => {
    if (e.button === 0 && !e.target.closest('button')) setFocus(id)
  }
  root.onfocusin = () => {
    if (root.offsetWidth > 0) setFocus(id)
  }
  head.onpointerdown = (e) => {
    if (!e.target.closest('button')) beginMove(t, e)
  }
  head.ondblclick = (e) => {
    if (!e.target.closest('button')) {
      setFocus(id)
      action('zoom')
    }
  }
  head.oncontextmenu = (e) => {
    e.preventDefault()
    paneMenu(t, e)
  }
  root.hidden = true
  desk.append(root)
  tiles.set(id, t)
  if (kind === 'shell') {
    const other = button('agent', 'Split with an agent', () => opposite(id))
    const split = button('split', 'Split right with a shell', () => add('shell', 'split', id))
    other.classList.add('extra')
    split.classList.add('extra')
    actions.prepend(other, split)
    head.append(actions)
    root.prepend(head)
    t.view = createTerminal(surface, id, {
      send,
      button,
      browse,
      paste: (text) => pasteText(t, t.view.generation, text),
      reserved,
      title: (title) => {
        t.title = title
        renderHead(t)
      },
      bell: () => {
        root.classList.add('signal')
        setTimeout(() => root.classList.remove('signal'), 420)
      },
      selected: (has) => {
        other.title = has ? 'Add selection to an agent draft' : 'Split with an agent'
        other.setAttribute('aria-label', other.title)
        other.classList.toggle('selected-text', has)
      },
      status: (value) => {
        t.status = value
        renderHead(t)
        refreshStatus()
      },
    })
    surface.oncontextmenu = (e) => {
      e.preventDefault()
      paneMenu(t, e)
    }
  } else {
    // Share a single row with the conversation controls while keeping the pane's drag handle.
    head.slot = 'title'
    actions.slot = 'actions'
    surface.append(head, actions)
    t.view = createAgent(surface, pane, (m) => agentMessage(t, m), dialogs, { remote, home, mac })
  }
  return t
}

function renderBook(message) {
  const reconnected = waiting
  waiting = false
  fatalMessage = ''
  const oldSize = book?.font_size
  book = message.book
  const fontSize = book.font_size ?? 14
  if (oldSize !== fontSize) {
    document.documentElement.style.setProperty('--reading-size', fontSize + 'px')
  }
  mac = message.platform === 'macos'
  home = message.home
  remote = message.remote
  $('remote').hidden = !remote
  $('remote').textContent = remote ? 'SSH ' + remote : ''
  $('remote').title = remote ? 'Shells, T3 and saved drafts live on ' + remote : ''
  $('choose-project').querySelector('span').textContent = remote ? 'Open remote folder…' : 'Open folder…'
  session = book.sessions.find((s) => s.id === book.active)
  currentTab = session?.tabs.find((t) => t.id === session.active)
  setup.sync()
  const mounted = new Set()
  for (const s of book.sessions)
    for (const tab of s.tabs) for (const id of allIds(tab.tree)) mounted.add(id)
  for (const [id, tile] of tiles) {
    if (!mounted.has(id)) {
      tile.view.dispose()
      tile.root.remove()
      tiles.delete(id)
      for (const [ticket, item] of images) if (item.id === id) images.delete(ticket)
    }
  }
  for (const id of mounted) {
    const p = book.panes[id]
    const t = tiles.get(id) || createTile(p)
    if (t.kind === 'agent') t.view.restore(p, message.sending?.includes(id), reconnected)
    else t.view.setTextSize(fontSize)
    renderHead(t)
    agents.render(t)
  }
  $('boot').hidden = true
  $('paused').hidden = !book.paused
  $('blank').hidden = !!currentTab
  $('recover').hidden = !book.closed.length
  $('tabs').hidden = !session
  renderTabs()
  place(message.geometry)
  refreshActivity()
  if (reconnected) {
    bounds()
    for (const t of tiles.values()) if (t.kind === 'shell') t.view.reconnect()
  }
  refreshStatus()
  if (requestFocus && requestFocus === active()) {
    const target = requestFocus
    requestFocus = undefined
    if (!dialogs.active) {
      if (wants(target)) review(target)
      else focus()
    }
  } else if (message.focus && !dialogs.active && !dragging) focusFrame = requestAnimationFrame(focus)
}

function place(map) {
  geometry = map
  const rects = map?.panes || {}
  for (const [id, t] of tiles) {
    const r = rects[id]
    t.root.hidden = !r
    if (!r) continue
    t.unread = false
    styleRect(t.root, r)
    t.root.classList.toggle('narrow', r.w < 410)
    t.root.classList.toggle('tiny', r.w < 240)
    if (t.kind === 'shell') t.view.layout()
    else t.view.resize()
    agents.settle(t)
  }
  const specs = map?.dividers || {}
  for (const [id, node] of dividers)
    if (!specs[id]) {
      node.remove()
      dividers.delete(id)
    }
  for (const [id, d] of Object.entries(specs)) {
    let node = dividers.get(id)
    if (!node) {
      node = el('div', 'divider ' + d.axis)
      node.setAttribute('role', 'separator')
      node.setAttribute('aria-orientation', d.axis === 'x' ? 'vertical' : 'horizontal')
      node.setAttribute('aria-label', 'Resize panes')
      node.onpointerdown = (e) => beginResize(id, e)
      node.ondblclick = () => action('resize', { id, ratio: 0.5 })
      desk.append(node)
      dividers.set(id, node)
    }
    styleRect(node, d.rect)
  }
}

/** Start a shell in a hidden tab. A terminal has to be laid out once to learn its size. */
function attach({ id, rect }) {
  const t = tiles.get(id)
  if (t?.kind !== 'shell' || !t.root.hidden) return
  styleRect(t.root, rect)
  t.root.style.visibility = 'hidden'
  t.root.hidden = false
  t.view.layout()
  t.root.hidden = true
  t.root.style.visibility = ''
}

function tabIndex(id) {
  return session.tabs.findIndex((t) => t.id === id)
}
/** What a pane waits for: T3's own requests first, then what agents ask in the window. */
const wants = (t) => t.request || agents.wants(t)?.word
function review(t) {
  // A late frame from an earlier change would take the keyboard back to the composer.
  cancelAnimationFrame(focusFrame)
  if (t.request) t.view.review()
  else agents.review(t)
}
function requests() {
  return [...tiles.values()].filter(wants)
}
function showRequest(target) {
  if (!tiles.has(target.id) || !wants(target)) return toast('That request is no longer pending.')
  if (target === active()) return review(target)
  requestFocus = target
  setFocus(target.id)
}
function nextRequest() {
  const waiting = requests()
  if (!waiting.length) return toast('No pending agent requests.')
  const next = waiting[(waiting.indexOf(active()) + 1) % waiting.length]
  showRequest(next)
}
const badges = new Map()
function tabActivity(tab) {
  const members = allIds(tab.tree).map((id) => tiles.get(id))
  const pending = members.find((t) => t && wants(t))
  if (pending) return ['request', wants(pending)]
  if (members.some((t) => t?.status === 'Failed')) return ['failed', 'Failed']
  if (members.some((t) => t?.unread)) return ['done', 'New reply']
  if (members.some((t) => t?.working)) return ['working', 'Working']
  return ['', '']
}
function refreshActivity() {
  // A status change must not replace tab controls during a drag or steal focus.
  for (const tab of session?.tabs || []) {
    const badge = badges.get(tab.id)
    if (!badge) continue
    const [state, label] = tabActivity(tab)
    if (badge.dataset.state === state && badge.title === label) continue
    badge.dataset.state = state
    badge.title = label
    badge.hidden = !state
    badge.textContent = state === 'request' ? label : state === 'failed' ? '!' : ''
    badge.setAttribute('aria-label', label)
  }
  const count = requests().filter((t) => t !== active()).length
  const button = $('requests')
  button.hidden = !count
  const text = count + (count === 1 ? ' request' : ' requests')
  if (button.textContent !== text) button.textContent = text
}
function renderTabs() {
  const key = JSON.stringify([
    session?.id,
    currentTab?.id,
    session?.tabs.map((t) => [t.id, titleOf(t), t.focus, t.zoom, allIds(t.tree).length]),
  ])
  if (tabKey === key) return
  tabKey = key
  const list = $('tabs-list')
  list.replaceChildren()
  badges.clear()
  for (const tab of session?.tabs || []) {
    const active = currentTab.id === tab.id
    const node = el('div', 'tab')
    node.setAttribute('role', 'tab')
    node.setAttribute('aria-selected', active)
    node.tabIndex = active ? 0 : -1
    node.draggable = true
    node.title = titleOf(tab) + ' · ' + label(book.panes[tab.focus].folder)
    node.append(icon(book.panes[tab.focus].kind), el('span', 'ellipsis', titleOf(tab)))
    const count = allIds(tab.tree).length
    if (count > 1) node.append(el('small', 'count', String(count)))
    const badge = el('span', 'tab-activity')
    badge.setAttribute('role', 'status')
    badge.hidden = true
    badges.set(tab.id, badge)
    node.append(badge)
    node.append(
      button('close', count > 1 ? 'Close focused pane' : 'Close tab', () =>
        action('close', { id: tab.focus }),
      ),
    )
    node.onclick = (e) => {
      if (!e.target.closest('button')) action('tab', { id: tab.id })
    }
    node.onkeydown = (e) => {
      if (e.target !== node) return
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault()
        action('tab', { id: tab.id })
      } else if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) {
        e.preventDefault()
        const target =
          e.key === 'Home'
            ? list.firstElementChild
            : e.key === 'End'
              ? list.lastElementChild
              : e.key === 'ArrowLeft'
                ? node.previousElementSibling || list.lastElementChild
                : node.nextElementSibling || list.firstElementChild
        target?.focus()
      }
    }
    node.ondblclick = () => rename(false, tab)
    node.oncontextmenu = (e) => {
      e.preventDefault()
      dialogs.choose(
        'Tab',
        [
          item('Rename tab', 'edit', () => rename(false, tab)),
          item('Close focused pane', 'close', () => action('close', { id: tab.focus })),
          !active &&
            item('Move current pane into this tab', 'move', () => action('join', { tab: tab.id })),
        ],
        coords(e),
      )
    }
    node.ondragstart = (e) => {
      tabDrag = tab.id
      e.dataTransfer.effectAllowed = 'move'
      e.dataTransfer.setData('text/plain', tab.id)
      node.classList.add('dragging')
    }
    const clear = () => node.classList.remove('before', 'after')
    node.ondragover = (e) => {
      if (!tabDrag || tab.id === tabDrag) return
      e.preventDefault()
      clear()
      node.classList.add(
        e.clientX < node.getBoundingClientRect().x + node.clientWidth / 2 ? 'before' : 'after',
      )
    }
    node.ondragleave = clear
    node.ondrop = (e) => {
      e.preventDefault()
      if (tabDrag && tab.id !== tabDrag) {
        const pos = tabIndex(tab.id) + (node.classList.contains('after') ? 1 : 0)
        action('reorder', { tab: tabDrag, index: pos - (tabIndex(tabDrag) < pos ? 1 : 0) })
      }
      clear()
    }
    node.ondragend = () => {
      tabDrag = null
      node.classList.remove('dragging')
      clear()
    }
    list.append(node)
  }
  list.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
}

function beginResize(id, e) {
  if (e.button !== 0) return
  e.preventDefault()
  const d = geometry.dividers[id]
  const root = desk.getBoundingClientRect(),
    x = d.axis === 'x'
  const anchor = x ? e.clientX : e.clientY
  const span = x ? d.bounds.w : d.bounds.h
  const gap = x ? d.rect.w : d.rect.h
  const start = x ? d.rect.x - d.bounds.x : d.rect.y - d.bounds.y
  const node = dividers.get(id)
  node.setPointerCapture(e.pointerId)
  node.classList.add('dragging')
  document.body.classList.add('drag-' + d.axis)
  let last = 0
  const move = (evt) => {
    const delta = (x ? evt.clientX : evt.clientY) - anchor
    const ratio = Math.max(d.min, Math.min(d.max, (start + delta) / Math.max(1, span - gap)))
    if (last !== ratio) {
      last = ratio
      action('resize', { id, ratio })
    }
  }
  dragging = {
    move,
    end: () => {
      document.body.classList.remove('drag-' + d.axis)
      node.classList.remove('dragging')
      focus()
    },
  }
}
function beginMove(t, e) {
  if (e.button !== 0) return
  e.preventDefault()
  const { clientX: x, clientY: y } = e
  const overlay = $('landing')
  let drop
  t.head.setPointerCapture(e.pointerId)
  dragging = {
    move: (evt) => {
      if (Math.hypot(evt.clientX - x, evt.clientY - y) < 6) return
      document.body.classList.add('drag-move')
      const root = desk.getBoundingClientRect()
      const tx = evt.clientX - root.x,
        ty = evt.clientY - root.y
      drop = null
      overlay.hidden = true
      for (const [id, r] of Object.entries(geometry?.panes || {})) {
        if (id === t.id || tx < r.x || ty < r.y || tx > r.x + r.w || ty > r.y + r.h) continue
        const u = (tx - r.x) / r.w,
          v = (ty - r.y) / r.h
        const distances = { left: u, right: 1 - u, up: v, down: 1 - v }
        const edge = Object.keys(distances).sort((a, b) => distances[a] - distances[b])[0]
        let rect = { ...r }
        if (distances[edge] > 0.28) {
          drop = { action: 'swap', target: id }
        } else {
          drop = { action: 'move', id: t.id, target: id, edge }
          if (edge === 'left' || edge === 'right') {
            rect.w /= 2
            if (edge === 'right') rect.x += rect.w
          } else {
            rect.h /= 2
            if (edge === 'down') rect.y += rect.h
          }
        }
        styleRect(overlay, rect)
        overlay.hidden = false
        break
      }
    },
    end: (cancel) => {
      overlay.hidden = true
      document.body.classList.remove('drag-move')
      if (!cancel && drop) send({ op: 'edit', edit: drop })
      else t.view.focus()
    },
  }
}
let queuedPointer
window.addEventListener('pointermove', (e) => {
  if (!dragging) return
  queuedPointer = e
  const op = dragging
  if (!op.tick)
    op.tick = requestAnimationFrame(() => {
      op.tick = 0
      if (dragging === op) op.move(queuedPointer)
    })
})
function finishDrag(e, cancel) {
  if (!dragging) return
  if (dragging.tick) {
    cancelAnimationFrame(dragging.tick)
    if (!cancel) dragging.move(e)
  }
  const op = dragging
  dragging = null
  op.end(cancel)
}
window.addEventListener('pointerup', (e) => finishDrag(e, false))
window.addEventListener('pointercancel', (e) => finishDrag(e, true))
window.addEventListener('blur', () => {
  finishDrag(null, true)
  clearPrefix()
})

function item(name, icon, run, key = '', group = '', detail = '') {
  return { name, icon, run, key, group, detail }
}
const coords = (e) => ({ x: e.clientX, y: e.clientY })
function prefixName() {
  return 'Ctrl B'
}
async function rename(project, tab = currentTab) {
  if (!session || !tab) return
  if (tab.id !== currentTab.id) action('tab', { id: tab.id })
  const name = await dialogs.edit(
    project ? 'Rename session' : 'Rename tab',
    project ? session.name : titleOf(tab),
  )
  if (name != null) action('rename', { name, session: project })
}
function sessions() {
  dialogs.choose('Sessions', [
    item('New project…', 'plus', newProject),
    item('Open project folder…', 'folder', openFolder, mac ? '⌘O' : 'Ctrl Shift O'),
    item('T3 projects and worktrees…', 'project', t3Projects, 'Ctrl B  D'),
    item('New session in this folder', 'plus', openShellInProject),
    ...book.sessions.map((s) => ({
      ...item(
        s.name,
        'project',
        () => action('session', { id: s.id }),
        '',
        'Workspaces',
        [
          label(s.root),
          s.tabs.length + (s.tabs.length === 1 ? ' tab' : ' tabs'),
          ...new Set(s.tabs.map((t) => tabActivity(t)[1]).filter(Boolean)),
        ].join(' · '),
      ),
      active: session?.id === s.id,
    })),
    session && item('Rename this session…', 'edit', () => rename(true), '', 'Session'),
    book.closed.length && item('Closed panes', 'history', closedPanes),
  ])
}
async function forget(id) {
  const p = book.panes[id]
  if (!p) return
  const warning =
    p.kind === 'shell'
      ? 'This terminates the shell and any running foreground job.'
      : 'This removes the local draft and pane. Its T3 conversation stays on the server.'
  if (await dialogs.confirm('Remove ' + p.title + '?', warning, 'Remove permanently'))
    send({ op: 'forget', id })
}
const restore = (id) => action('reopen', { id })
function closedPanes() {
  if (!book.closed.length) return toast('No closed panes to reopen.')
  dialogs.choose(
    'Closed panes',
    book.closed
      .slice()
      .reverse()
      .flatMap(({ pane: id }) => {
        const p = book.panes[id]
        return [
          item(
            'Reopen ' + p.title,
            p.kind,
            () => restore(id),
            '',
            label(p.folder),
            p.draft ? 'Unsent draft saved' : '',
          ),
          item(p.kind === 'shell' ? 'End shell and remove' : 'Remove local pane', 'trash', () =>
            forget(id),
          ),
        ]
      }),
  )
}
function history() {
  if (active()?.kind === 'agent') active().view.history()
  else if (currentTab) {
    const peer = allIds(currentTab.tree).find((id) => tiles.get(id)?.kind === 'agent')
    if (peer) {
      setFocus(peer)
      tiles.get(peer).view.history()
    } else add('agent', 'tab')
  } else closedPanes()
}
function copy(t) {
  const text = t?.view.selection || document.getSelection()?.toString()
  if (text) native('copy:' + text)
}
function paste(t) {
  if (!t || t.kind !== 'shell' || !t.view.live) return
  pasteTarget = { tile: t, generation: t.view.generation, ticket: uid() }
  native('paste:' + pasteTarget.ticket)
}
async function pasteText(tile, generation, text) {
  const ready = () =>
    active() === tile &&
    tile.view.live &&
    generation === tile.view.generation &&
    !waiting &&
    !dialogs.active
  if (!text || !ready()) return
  if (/[\x00-\x1f\x7f-\x9f\u2028\u2029]/.test(text)) {
    const ok = await dialogs.paste(text)
    if (!ok || !ready()) return
  }
  tile.view.paste(text)
}
function paneItems(t) {
  const id = t.id
  const shell = t.kind === 'shell',
    multi = currentTab?.tree.type === 'split'
  const prefix = prefixName() + '  '
  return [
    shell &&
      t.view.selection &&
      item('Add selection to agent draft', 'agent', () => opposite(id), prefix + 'A', 'Selection'),
    shell && t.view.selection && item('Copy', 'copy', () => copy(t), mac ? '⌘C' : 'Ctrl Shift C'),
    shell && item('Paste', 'enter', () => paste(t), mac ? '⌘V' : 'Ctrl Shift V', 'Terminal'),
    shell && item('Find in terminal', 'search', () => t.view.find(), mac ? '⌘F' : 'Ctrl Shift F'),
    shell && item('Clear scrollback', 'back', () => t.view.clear()),
    !shell && item('Resume a conversation', 'history', () => t.view.history()),
    item('Shell on the right', 'split', () => add('shell', 'split', id), prefix + '_', 'Split'),
    item('Shell below', 'below', () => add('shell', 'below', id), prefix + '−'),
    item('Agent on the right', 'agent', () => add('agent', 'split', id), prefix + 'A'),
    item('Agent below', 'below', () => add('agent', 'below', id)),
    multi &&
      item(
        currentTab.zoom ? 'Restore layout' : 'Zoom pane',
        'zoom',
        () => action('zoom'),
        prefix + 'Z',
        'Layout',
      ),
    multi && item('Swap sides', 'move', () => action('swap'), prefix + 'S'),
    multi && item('Rotate split', 'split', () => action('rotate'), prefix + 'O'),
    multi && item('Lift pane to new tab', 'lift', () => action('lift'), prefix + 'M'),
    session?.tabs.length > 1 && item('Join previous tab', 'move', () => action('join'), prefix + 'G'),
    ...accessItems(t),
    item('Close and keep for reopening', 'close', () => action('close', { id }), prefix + 'X', 'Pane'),
    {
      ...item(shell ? 'Terminate shell…' : 'Remove local pane…', 'trash', () => forget(id)),
      danger: true,
    },
  ]
}
/** What agents may do in a pane. */
function accessItems({ id, kind }) {
  const { agents: access } = book.panes[id]
  const change = (access) => () => action('agents', { id, access })
  return [
    kind === 'shell' &&
      (access === 'run'
        ? item('Keep this shell to yourself', 'agent', change('suggest'), '', 'Agents')
        : item('Let agents run commands here', 'agent', change('run'), '', 'Agents')),
    access === 'hidden'
      ? item('Show to agents', 'eye', change('suggest'), '', 'Agents')
      : item('Hide from agents', 'hide', change('hidden'), '', 'Agents'),
  ]
}
const pauseAgents = () => action('pause', { on: !book.paused })
function agentItems() {
  const source = currentTab?.focus
  return [
    item(
      book.paused ? 'Let agents back in' : 'Pause agents',
      book.paused ? 'play' : 'pause',
      pauseAgents,
      'Ctrl B  .',
      'Agents',
      book.paused ? '' : 'They leave this window alone until you let them back in',
    ),
    source &&
      item(
        'Connect agents to this window…',
        'link',
        () => send({ op: 'connect', source }),
        '',
        'Agents',
        'Lets Claude Code, Codex and Vibe look here and work beside you',
      ),
  ]
}
function paneMenu(t, e) {
  setFocus(t.id)
  dialogs.choose('Pane actions', paneItems(t), coords(e))
}
function tabItems() {
  return [
    item('New shell tab', 'shell', () => add('shell'), prefixName() + '  E', 'Create'),
    item('New agent tab', 'agent', () => add('agent'), prefixName() + '  T'),
    currentTab && item('Rename tab…', 'edit', () => rename(false), '', 'Tabs'),
    item('Reopen last closed pane', 'back', () => restore(), mac ? '⌘⇧T' : 'Ctrl Shift R'),
    item('Closed panes…', 'history', closedPanes),
  ]
}
function splitMenu() {
  if (!active()) return openFolder()
  dialogs.choose(
    'Split pane',
    paneItems(active()).filter((i) => i && /on the right|below/.test(i.name)),
  )
}
function textControls() {
  const mod = mac ? '⌘' : 'Ctrl '
  const change = (delta) => () => action('textSize', { delta })
  return [
    item('Increase text size', 'plus', change(1), mod + '+', 'Text size'),
    item('Decrease text size', 'minus', change(-1), mod + '−'),
    item(
      'Reset text size',
      'back',
      change(0),
      mod + '0',
      '',
      'Current size ' + (book.font_size ?? 14) + ' px',
    ),
  ]
}
function palette() {
  dialogs.choose('Commands', [
    item('Open a project…', 'folder', openFolder, mac ? '⌘O' : 'Ctrl Shift O', 'Workspace'),
    item('New project…', 'plus', newProject),
    item(
      'Set up T3Rex…',
      'link',
      getStarted,
      '',
      '',
      'Check dependencies, connect providers and start a project',
    ),
    item('T3 projects and worktrees…', 'project', t3Projects, 'Ctrl B  D'),
    item('Switch sessions…', 'project', sessions, 'Ctrl B  W'),
    item(
      'Work together',
      'agent',
      setup.together,
      '',
      '',
      'Hand off text, share the window and pause agents',
    ),
    ...requests().map((t) =>
      item(
        wants(t) + ' · ' + book.panes[t.id].title,
        t.kind,
        () => showRequest(t),
        '',
        'Agent requests',
        (!t.request && agents.wants(t).about) || label(book.panes[t.id].folder),
      ),
    ),
    item('Keyboard shortcuts', 'keys', guide, 'Ctrl B  ?'),
    ...(session
      ? [...tabItems(), ...paneItems(active())]
      : [
          item('Shell in home folder', 'shell', openHome),
          book.closed.length && item('Restore a closed pane', 'history', closedPanes),
        ]),
    ...agentItems(),
    ...textControls(),
    ...book.sessions.map((s) =>
      item(
        'Switch to ' + s.name,
        'folder',
        () => action('session', { id: s.id }),
        '',
        'Sessions',
        label(s.root),
      ),
    ),
    ...(session?.tabs || []).map((t, i) =>
      item(
        'Go to ' + titleOf(t),
        'list',
        () => action('tab', { id: t.id }),
        i < 9 ? (mac ? '⌘' : 'Alt ') + (i + 1) : '',
        'Tabs',
      ),
    ),
  ])
}
function guide() {
  dialogs.choose('Keyboard shortcuts', [
    item('Begin a prefix command', 'keys', prefixMode, 'Ctrl B', 'Keyboard'),
    item(
      'Repeat commands until Esc or Return',
      'keys',
      () => {
        prefixMode()
        repeat = true
        showPrefix()
      },
      'Ctrl B  R',
    ),
    item('Open the command palette', 'list', palette, mac ? '⌘⇧P' : 'Ctrl Shift P'),
    item('Switch session', 'folder', sessions, 'Ctrl B  W'),
    item('T3 projects and worktrees', 'project', t3Projects, 'Ctrl B  D'),
    item('Next agent request', 'agent', nextRequest, 'Ctrl B  I'),
    ...agentItems(),
    ...textControls(),
    ...['left', 'down', 'up', 'right'].map((edge, i) =>
      item(
        'Focus ' + edge,
        edge,
        () => action('navigate', { edge }),
        'Ctrl B  ' + 'HJKL'[i],
        'Navigate',
      ),
    ),
    ...['left', 'down', 'up', 'right'].map((edge, i) =>
      item(
        'Resize ' + edge,
        edge,
        () => action('navigate', { edge, resize: true }),
        'Ctrl B  Shift ' + 'HJKL'[i],
        'Resize',
      ),
    ),
    ...tabItems(),
    ...(active() ? paneItems(active()) : []),
  ])
}
let commandHandlers = {
  shell: () => add('shell'),
  agent: () => add('agent'),
  split: splitMenu,
  open: openFolder,
  history,
  zoom: () => action('zoom'),
  palette,
  sessions,
  keys: guide,
}
$('get-started').onclick = getStarted
$('get-started').append(icon('forward'))
$('new-project').onclick = newProject
$('new-project').prepend(icon('plus'))
$('choose-project').onclick = openFolder
$('choose-project').prepend(icon('folder'))
$('t3-projects').onclick = t3Projects
$('t3-projects').prepend(icon('project'))
$('home-shell').onclick = openHome
$('home-shell').prepend(icon('shell'))
$('recover').onclick = closedPanes
$('requests').onclick = nextRequest
$('paused').onclick = pauseAgents
$('tabs-end').append(
  button('plus', 'Add tab', (e) => dialogs.choose('New tab', tabItems(), coords(e))),
  button('down', 'Switch tabs', (e) =>
    dialogs.choose(
      'Tabs',
      session.tabs.map((t) => ({
        ...item(
          titleOf(t),
          book.panes[t.focus].kind,
          () => action('tab', { id: t.id }),
          '',
          '',
          tabActivity(t)[1],
        ),
        active: t.id === session.active,
      })),
      coords(e),
    ),
  ),
  button('back', 'Reopen closed panes', closedPanes),
)
function showPrefix() {
  native(
    'mode:' +
      (repeat ? 'Repeat   ·   Esc to stop' : prefix ? 'Prefix   ·   ? Help' : 'Ctrl B   ·   Prefix'),
  )
  $('prefix').hidden = !prefix && !repeat
  $('prefix').textContent =
    (repeat ? 'Repeat   ' : '') +
    'H J K L  Move    ⇧  Resize    E  Shell    T  Agent    A  Ask    Z  Zoom    ?  Help'
}
function clearPrefix() {
  clearTimeout(prefixTimer)
  repeat = false
  prefix = false
  showPrefix()
}
function prefixMode() {
  prefix = true
  showPrefix()
  clearTimeout(prefixTimer)
  prefixTimer = setTimeout(() => {
    if (!repeat) clearPrefix()
  }, 4500)
}
function handlePrefix(e, k) {
  if (['Shift', 'Control', 'Meta', 'Alt', 'CapsLock'].includes(e.key)) return true
  if (k === 'escape' || k === 'enter') {
    clearPrefix()
    return true
  }
  if (k === 'r') {
    repeat = true
    prefix = false
    showPrefix()
    return true
  }
  if (!repeat) clearPrefix()
  const direction = {
    h: 'left',
    j: 'down',
    k: 'up',
    l: 'right',
    arrowleft: 'left',
    arrowright: 'right',
    arrowup: 'up',
    arrowdown: 'down',
  }[k]
  if (e.ctrlKey) {
    if (k === 'h' || k === 'l') action('cycle', { tabs: true, delta: k === 'h' ? -1 : 1 })
    else if (k === 'c') openFolder()
    else if ((k === 'b' || k === 'a') && active()?.kind === 'shell')
      send({ op: 'input', id: currentTab.focus, text: '\x02' })
  } else if (direction) action('navigate', { edge: direction, resize: e.shiftKey })
  else {
    const map = {
      e: () => add('shell'),
      t: () => add('agent'),
      a: () => (active()?.kind === 'shell' ? opposite() : add('agent', 'split')),
      z: () => action('zoom'),
      w: sessions,
      d: t3Projects,
      i: nextRequest,
      '.': pauseAgents,
      '-': () => add('shell', e.shiftKey ? 'split' : 'below'),
      _: () => add('shell', 'split'),
      '|': () => add('shell', 'split'),
      m: () => action('lift'),
      s: () => action('swap'),
      o: () => action('rotate'),
      u: () => restore(),
      g: () => action('join'),
      x: () => currentTab && action('close', { id: currentTab.focus }),
      '/': guide,
      '?': guide,
      p: palette,
      n: () => action('cycle', { delta: 1, tabs: true }),
      b: () => action('cycle', { delta: -1, tabs: true }),
    }
    if (map[k]) map[k]()
    else toast('Unknown prefix key. Ctrl B then ? shows shortcuts.')
  }
  return true
}
function keyAction(e, predict = false) {
  if (composing(e)) return false
  if (!predict && !prefix && !repeat && editShortcut(e, mac)) return true
  const k = e.key.toLowerCase()
  if (dialogs.active) return predict || dialogs.key(e)
  if (prefix || repeat) return predict || handlePrefix(e, k)
  const invoke = (fn) => {
    if (!predict) fn()
    return true
  }
  if (e.ctrlKey && !e.metaKey && !e.shiftKey && k === 'b') return invoke(prefixMode)
  if (e.ctrlKey && k === 'tab')
    return invoke(() => action('cycle', { tabs: true, delta: e.shiftKey ? -1 : 1 }))
  if (!e.altKey && (mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey)) {
    if (k === '+' || k === '=') return invoke(() => action('textSize', { delta: 1 }))
    if (k === '-') return invoke(() => action('textSize', { delta: -1 }))
    if (k === '0') return invoke(() => action('textSize', { delta: 0 }))
  }
  if ((mac ? e.metaKey : e.altKey) && /^[1-9]$/.test(k)) {
    return invoke(() => {
      const tab = session?.tabs[Number(k) - 1]
      if (tab) action('tab', { id: tab.id })
    })
  }
  if (mac ? e.metaKey : e.ctrlKey && e.shiftKey) {
    if (k === 'p' || k === 'k') return invoke(palette)
    if (k === 'o') return invoke(openFolder)
    if (k === 'd') return invoke(() => add('shell', mac && e.shiftKey ? 'below' : 'split'))
    if (k === 'e') return invoke(() => add('shell', 'below'))
    if (k === 't') return invoke(() => (mac && e.shiftKey ? restore() : add('shell')))
    if (k === 'r' && !mac) return invoke(() => restore())
    if (k === 'n') return invoke(() => add('agent'))
    if (k === 'w') return invoke(() => currentTab && action('close', { id: currentTab.focus }))
    if (k === 'enter') return invoke(() => opposite())
    if (k === 'z' && e.shiftKey) return invoke(() => action('zoom'))
    if (active()?.kind === 'shell' && !e.target?.closest?.('.term-find')) {
      if (k === 'c') return invoke(() => copy(active()))
      if (k === 'v') return invoke(() => paste(active()))
      if (k === 'f') return invoke(() => active().view.find())
      if (k === 'a') return invoke(() => active().view.term.selectAll())
    }
  }
  return false
}
function reserved(e) {
  if (e.type === 'keyup') return false
  return keyAction(e, true)
}
installEditing()
window.addEventListener('keypress', commitCharacter, true)
window.addEventListener(
  'keydown',
  (e) => {
    if (keyAction(e)) {
      e.preventDefault()
      e.stopImmediatePropagation()
    }
  },
  true,
)

let partial = '',
  decoder = new TextDecoder()
function receive(event) {
  switch (event.op) {
    case 'book':
      return renderBook(event)
    case 'setup':
    case 'project':
      return setup.receive(event)
    case 'projects':
      return showProjects(event)
    case 'geometry':
      return place(event.geometry)
    case 'notice':
      return toast(event.message)
    case 'fatal':
      fatalMessage = event.message
      break
    case 'agents':
      return agents.show(event)
    case 'look':
      return agents.look(event)
    case 'attach':
      return attach(event)
    case 'saveFailed':
    case 'saved':
      return tiles.get(event.id)?.view.saved(event)
    case 'terminal': {
      const t = tiles.get(event.id)
      if (t?.kind === 'shell') t.view.receive(event.event)
      break
    }
    case 'agent': {
      const t = tiles.get(event.id)
      if (t?.kind !== 'agent') break
      if (event.data.kind === 'state' || event.data.kind === 'offline') {
        t.status = event.data.status || 'Offline'
        const prompt = event.data.pending?.[0]
        t.request = prompt
          ? prompt.type === 'question'
            ? 'Question'
            : prompt.type === 'private'
              ? 'Private'
              : 'Review'
          : ''
        if (event.data.ready && t.working && !event.data.working && t.root.hidden && t.status === 'Done')
          t.unread = true
        if (event.data.ready || event.data.kind === 'offline') t.working = !!event.data.working
        renderHead(t)
        refreshActivity()
      }
      t.view.receive(event.data)
      refreshStatus()
      break
    }
    case 'image': {
      const pending = images.get(event.ticket)
      images.delete(event.ticket)
      pending?.done(event.url)
      break
    }
  }
}
function decode(text) {
  const binary = atob(text)
  return Uint8Array.from(binary, (c) => c.charCodeAt(0))
}
window.__native = (channel, value) => {
  if (channel === 'data') {
    partial += decoder.decode(decode(value), { stream: true })
    let index
    while ((index = partial.indexOf('\n')) !== -1) {
      const line = partial.slice(0, index)
      partial = partial.slice(index + 1)
      try {
        receive(JSON.parse(line))
      } catch (err) {
        toast('Workspace event failed. ' + err.message)
      }
    }
    const pending = [...tiles.values()]
      .filter((t) => t.kind === 'shell')
      .map((t) => t.view.wait())
      .filter(Boolean)
    if (pending.length) return Promise.all(pending)
  }
  if (channel === 'folder' && value) {
    if (openingKind === 'setup') setup.picked(value)
    else send({ op: 'open', folder: value, kind: openingKind })
  }
  if (channel === 'paste' && pasteTarget && value.startsWith(pasteTarget.ticket + ':')) {
    const { tile, generation, ticket } = pasteTarget
    pasteTarget = null
    pasteText(tile, generation, value.slice(ticket.length + 1))
  }
  if (channel === 'command' && commandHandlers[value]) {
    if (dialogs.active) dialogs.close()
    commandHandlers[value]()
  }
  if (channel === 'stopped') {
    pasteTarget = null
    projectPicker = undefined
    for (const pending of images.values()) pending.done(null)
    images.clear()
    $('boot').hidden = true
    waiting = true
    partial = ''
    decoder = new TextDecoder()
    for (const t of tiles.values()) {
      if (t.kind === 'agent') t.view.detach()
      else t.view.receive({ type: 'exit', status: 'Connection lost. Reconnect the workspace.' })
    }
    const reason = remote
      ? 'Connection to ' + remote + ' lost. Reconnect to restore the workspace.'
      : value
    dialogs.busy(fatalMessage || reason, reconnect)
  }
}
window.__packet = (channel, value) => {
  try {
    const result = window.__native(
      channel,
      channel === 'data' ? value : new TextDecoder().decode(decode(value)),
    )
    if (channel === 'data') {
      if (result) result.finally(() => native('consumed'))
      else native('consumed')
    }
  } catch (error) {
    if (channel === 'data') native('consumed')
    toast('Could not read the workspace event. ' + error.message)
  }
}
window.addEventListener('error', (e) => {
  toast(e.message || 'A workspace error occurred.')
})
new ResizeObserver(() => {
  bounds()
  if (book) refreshStatus()
}).observe(desk)
native('ready')
bounds()
