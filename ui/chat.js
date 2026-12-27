import { markdown } from './markdown.js'
const $ = (id) => document.getElementById(id)
const post = (data) => window.webkit.messageHandlers.agent.postMessage(data)
const node = (tag, text = '', className = '') => {
  const el = document.createElement(tag)
  el.className = className
  el.textContent = text
  return el
}
function button(label, action) {
  const b = node('button', label)
  b.onclick = action
  return b
}
const edit = $('prompt'),
  scroll = $('scroll')
const modes = {
  'approval-required': 'Ask first',
  'auto-accept-edits': 'Accept edits',
  auto: 'Auto',
  'full-access': 'Full access',
}
let state,
  selection,
  runtime,
  interaction,
  pending,
  online = false,
  modelKey = '',
  listKey = '',
  loadingOlder = false
let number = 0
const currentProvider = () => state?.providers.find((x) => x.id === selection?.instanceId)
const currentModel = () => currentProvider()?.models.find((x) => x.slug === selection?.model)
const openThread = (thread) => {
  $('history').hidden = true
  post({ kind: 'openThread', thread })
}
function notice(text, retry = false) {
  const el = $('notice')
  el.replaceChildren(node('div', text))
  el.append(
    button(retry ? 'Reconnect' : 'Dismiss', () => {
      el.hidden = true
      if (retry) post({ kind: 'retry' })
    }),
  )
  el.hidden = false
}
function update() {
  const ready = !!(online && state?.ready && state?.project && !pending)
  const canSend =
    ready && !!edit.value.trim() && !!(state.thread || (currentProvider()?.ready && currentModel()))
  $('send').disabled = !canSend
  $('send').textContent = state?.working ? '↗' : '↑'
  $('send').title = state?.working ? 'Queue after the current turn' : 'Send message'
  for (const id of ['stop', 'delegate', 'steer']) {
    $(id).hidden = !state?.working
    $(id).disabled = id === 'stop' ? !ready : !canSend
  }
  $('keys').hidden = !!state?.working
  for (const id of ['model', 'mode', 'effort', 'runtime', 'fork'])
    $(id).disabled = !ready || !!state?.working
  $('register').disabled = !online || !!pending
  $('status').textContent = !online
    ? 'Disconnected'
    : pending
      ? 'Sending…'
      : (state?.status || '') + (state?.working ? '  ·  Return queues a message' : '')
}
function dispatch(kind, extra = {}) {
  if (pending || !online) return
  const nonce = String(++number)
  const text = edit.value
  pending = { nonce, kind, text }
  $('notice').hidden = true
  if (kind === 'older') loadingOlder = true
  post({ kind, nonce, thread: state.thread, selection, runtime, interaction, text, ...extra })
  update()
}
function renderModels() {
  const key = JSON.stringify([state.providers, selection, runtime, interaction])
  if (key === modelKey) return
  modelKey = key
  const picker = $('model')
  picker.replaceChildren()
  for (const p of state.providers) {
    const group = node('optgroup')
    group.label = p.name + (p.ready ? '' : ' · Unavailable')
    group.disabled = !p.ready
    for (const model of p.models) {
      const option = new Option(
        p.name + '  ·  ' + model.name,
        JSON.stringify({ instanceId: p.id, model: model.slug }),
      )
      option.selected = p.id === selection.instanceId && model.slug === selection.model
      group.append(option)
    }
    picker.append(group)
  }
  if (!currentModel()) picker.add(new Option(selection.model || 'No provider available', '', true, true))
  picker.title = picker.selectedOptions[0]?.textContent || 'Provider and model'
  $('mode').value = interaction
  const supported = currentProvider()?.modes
  const access = $('runtime')
  access.replaceChildren()
  for (const k of Object.keys(modes)) {
    if (!supported?.length || supported.includes(k) || runtime === k) access.add(new Option(modes[k], k))
  }
  access.value = runtime
  access.dataset.access = runtime
  access.title = 'Agent permissions · ' + (modes[runtime] || runtime)
  const descriptor = currentModel()?.options?.find((o) => o.type === 'select' && o.role === 'reasoning')
  const effort = $('effort')
  effort.hidden = !descriptor?.options?.length
  if (!effort.hidden) {
    effort.dataset.key = descriptor.id
    effort.replaceChildren(...descriptor.options.map((o) => new Option(o.label, o.id)))
    const value =
      selection.options?.find((o) => o.id === descriptor.id)?.value ??
      descriptor.currentValue ??
      descriptor.options.find((o) => o.isDefault)?.id
    if (value) effort.value = value
  }
}
function changed(kind) {
  renderModels()
  update()
  if (state.thread) dispatch(kind)
}
$('model').onchange = () => {
  if (!$('model').value) return
  selection = JSON.parse($('model').value)
  const supported = currentProvider()?.modes
  if (!state.thread && supported?.length && !supported.includes(runtime)) runtime = supported[0]
  changed('model')
}
$('effort').onchange = () => {
  const e = $('effort'),
    id = e.dataset.key
  selection = {
    ...selection,
    options: [...(selection.options || []).filter((x) => x.id !== id), { id, value: e.value }],
  }
  changed('model')
}
$('mode').onchange = () => {
  interaction = $('mode').value
  changed('mode')
}
$('runtime').onchange = () => {
  runtime = $('runtime').value
  changed('runtime')
}

function renderHistory() {
  const query = $('find').value.trim().toLowerCase()
  const list = state.history.filter((x) => x.id !== state.thread)
  function row(x) {
    const b = button('', () => openThread(x.id))
    b.className = 'thread'
    b.title = x.title + ' · ' + x.model
    b.append(
      node('span', x.title),
      node('small', ['Working', 'Review', 'Question'].includes(x.status) ? x.status : x.model),
    )
    return b
  }
  $('suggestions').replaceChildren(
    ...(list.length ? [node('div', 'Resume in a tab', 'label'), ...list.slice(0, 4).map(row)] : []),
  )
  const result = list.filter((x) => (x.title + ' ' + x.model).toLowerCase().includes(query))
  $('matches').replaceChildren(
    ...(result.length ? result.map(row) : [node('p', 'No matching threads in this checkout.')]),
  )
}
$('recent').onclick = () => {
  if (!state) return
  $('history').hidden = !$('history').hidden
  if (!$('history').hidden) {
    $('find').value = ''
    renderHistory()
    $('find').focus()
  }
}
$('find').oninput = renderHistory
$('find').onkeydown = (e) => {
  if (e.key === 'Enter') $('matches').querySelector('button')?.click()
}
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    $('history').hidden = true
    edit.focus()
  }
})
document.addEventListener('mousedown', (e) => {
  if (!e.target.closest('#history,#recent')) $('history').hidden = true
})

function renderRow(row, previous) {
  switch (row.type) {
    case 'user_message':
      return markdown([row.text, ...(row.attachments || [])].filter(Boolean).join('\n'), true, previous)
    case 'assistant_message':
    case 'proposed_plan':
      return markdown(row.text || row.markdown || '', false, previous)
    case 'todo_list': {
      const plan = node('article')
      for (const s of row.steps || [])
        plan.append(node('div', (s.status === 'completed' ? '✓  ' : '○  ') + s.text))
      return plan
    }
    case 'thread_created':
    case 'fork':
    case 'subagent': {
      const child = row.childThreadId || row.targetThreadId
      if (child) return button('↗ ' + (row.title || 'Open related agent'), () => openThread(child))
      break
    }
    case 'notification':
    case 'system_notice':
    case 'error':
      return node('p', row.message || row.error || row.title, 'warn')
    case 'command_execution':
    case 'dynamic_tool':
    case 'file_change':
    case 'web_search':
    case 'file_search':
    case 'reasoning': {
      const detail = node('details')
      detail.append(
        node(
          'summary',
          (row.status === 'failed' ? '! ' : '') +
            (row.title || row.fileName || row.toolName || row.description || row.type.replaceAll('_', ' ')),
        ),
      )
      const text = [
        row.input,
        row.diffStr,
        row.output,
        row.text,
        row.error,
        row.outputOmitted ? 'Full output available in T3 Code.' : '',
      ]
        .filter(Boolean)
        .join('\n')
      if (text) detail.append(node('pre', text))
      return detail
    }
  }
  return null
}
const cache = new Map()
function renderMessages() {
  const stick = scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop < 85
  const oldHeight = scroll.scrollHeight
  const rows = $('rows'),
    ids = new Set()
  let before = rows.firstChild
  for (const r of state.rows || []) {
    ids.add(r.id)
    const signature = JSON.stringify(r)
    let prev = cache.get(r.id)
    if (!prev || prev.signature !== signature) {
      const el = renderRow(r, prev?.el)
      if (prev?.el?.open && el) el.open = true
      if (prev?.el !== el) {
        if (prev?.el === before && before) before = before.nextSibling
        prev?.el?.remove()
      }
      prev = { el, signature }
      cache.set(r.id, prev)
    }
    if (!prev.el) continue
    if (before !== prev.el) rows.insertBefore(prev.el, before)
    before = prev.el.nextSibling
  }
  for (const [id, r] of cache)
    if (!ids.has(id)) {
      r.el?.remove()
      cache.delete(id)
    }
  $('older').hidden = !state.older
  $('activity').textContent = state.working
    ? state.status + '…'
    : state.lastError || (!state.ready ? 'Loading thread…' : '')
  $('tasks').hidden = !state.tasks?.length
  $('tasks').replaceChildren(
    ...(state.tasks || []).map((task) =>
      task.id
        ? button('↗ ' + task.title.slice(0, 52) + ' · ' + task.status, () => openThread(task.id))
        : node('span', task.status),
    ),
  )
  $('queue').hidden = !state.queued?.length
  $('queue').textContent = state.queued?.map((q) => 'Queued  ·  ' + (q || 'Message')).join('\n') || ''
  if (loadingOlder && scroll.scrollHeight > oldHeight) {
    scroll.scrollTop += scroll.scrollHeight - oldHeight
    loadingOlder = false
  } else if (stick) scroll.scrollTop = scroll.scrollHeight
}
function review() {
  const panel = $('review'),
    q = state.pending?.[0]
  panel.hidden = !q
  if (!q) return
  if (q.type !== 'approval') {
    panel.textContent = 'This request needs your attention in T3 Code. Return here after answering it.'
    return
  }
  panel.replaceChildren(
    node('strong', 'Approval requested'),
    node(
      'div',
      [q.prompt, q.reason, ...(q.hooks?.files || []), ...(q.hooks?.commands || []).map((c) => c.command)]
        .filter(Boolean)
        .join('\n'),
    ),
  )
  for (const o of q.options ?? [
    { decision: 'decline', label: 'Decline' },
    { decision: 'accept', label: 'Allow once' },
  ]) {
    if (o.decision === 'accept' && !q.prompt?.trim()) continue
    const b = button(o.label, () => dispatch('approve', { decision: o.decision, request: q.request }))
    if (o.warning) b.title = o.warning
    panel.append(b)
  }
}
function resize() {
  edit.style.height = 'auto'
  edit.style.height = Math.max(44, edit.scrollHeight) + 'px'
  update()
}
edit.oninput = () => {
  resize()
  post({ kind: 'draft', hasText: !!edit.value })
}
edit.onkeydown = (e) => {
  if (e.key === 'Enter' && !e.isComposing && !e.shiftKey && !e.altKey) {
    e.preventDefault()
    if (!$('send').disabled) dispatch('send')
  }
}
for (const kind of ['send', 'register', 'steer', 'delegate', 'fork', 'older'])
  $(kind).onclick = () => dispatch(kind)
$('stop').onclick = () => {
  if (confirm('Stop this turn and its delegated work?')) dispatch('stop')
}
$('shell').onclick = () => post({ kind: 'shell' })
window.receive = (m) => {
  if (m.kind === 'focus') {
    edit.focus()
    return
  }
  if (m.kind === 'insert') {
    edit.value += (edit.value ? '\n\n' : '') + m.text
    edit.oninput()
    edit.focus()
    return
  }
  if (m.kind === 'history') {
    $('recent').click()
    return
  }
  if (m.kind === 'offline') {
    online = false
    pending = null
    notice(m.message, true)
    update()
    return
  }
  if (m.kind === 'ok' || m.kind === 'error') {
    if (m.kind === 'error') notice(m.message)
    if (pending && m.nonce === pending.nonce) {
      if (
        m.kind === 'ok' &&
        ['send', 'steer', 'delegate'].includes(pending.kind) &&
        edit.value === pending.text
      ) {
        edit.value = ''
        edit.oninput()
      }
      if (m.kind === 'error' && state.thread) {
        selection = state.selection
        runtime = state.runtime
        interaction = state.interaction
        renderModels()
      }
      pending = null
      loadingOlder = false
      update()
    }
    return
  }
  if (m.kind !== 'state') return
  const fresh = !state || m.thread !== state.thread
  if (!online) $('notice').hidden = true
  online = true
  state = m
  if (fresh || m.thread || !currentModel()) {
    selection = m.selection
    runtime = m.runtime
    interaction = m.interaction
  }
  $('location').textContent = m.path.split('/').filter(Boolean).slice(-2).join(' / ')
  $('location').title = m.path
  $('heading').textContent = 'New agent'
  $('hint').textContent = m.project
    ? m.providers.some((p) => p.ready)
      ? 'Working in ' + m.path
      : 'No provider is ready. Check Providers in T3 Code.'
    : 'Add ' + m.path + ' as a project to start a conversation here.'
  $('register').hidden = !!m.project
  $('fork').hidden = !m.thread
  $('transcript').hidden = !m.thread
  $('empty').hidden = !!m.thread
  const list = JSON.stringify(m.history)
  if (list !== listKey || fresh) {
    renderHistory()
    listKey = list
  }
  renderModels()
  review()
  renderMessages()
  update()
}
post({ kind: 'ready' })
