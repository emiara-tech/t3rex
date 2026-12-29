import { markdown } from './markdown.js'
import { onReturn } from './keyboard.js'
import { resetEditing } from './editing.js'
import { threadHistory } from './history.js'
import { DraftBuffer } from '../src/draft.ts'
import { heading, recall } from '../src/reading.ts'
import { decodeFrame } from '../src/t3/frames.ts'
import { runtimeNames as modes, initialMode, supportedMode, validOptions } from '../src/t3/policy.ts'
import template from './chat.html'
import style from './chat.css'
import highlight from 'highlight.js/styles/github-dark.css'
import {
  buildPendingUserInputAnswers,
  togglePendingUserInputOptionSelection,
  setPendingUserInputCustomAnswer,
  isPendingUserInputOptionSelected,
} from '../vendor/t3/pendingUserInput.ts'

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
export function createAgent(host, initial, post, dialogs, { remote, home, mac }) {
  const root = host.attachShadow({ mode: 'open' })
  const sheet = node('style', highlight + '\n' + style)
  const body = node('div', '', 'conversation')
  body.innerHTML = template
  root.append(sheet, body)
  const $ = (id) => root.getElementById(id)
  const edit = $('prompt'),
    scroll = $('scroll')
  const enter = mac ? 'Return' : 'Enter'
  $('keys').textContent = 'Shift + ' + enter + ' for a new line'
  const atHome = initial.folder === home
  if (atHome) {
    $('setup').prepend($('projects'))
    $('register').textContent = 'Add home folder to T3'
  }
  function showThread(thread) {
    $('timeline').hidden = !thread
    $('empty').hidden = !!thread
    $('suggestions').hidden = !!thread
  }
  showThread(initial.thread)
  if (initial.thread) $('activity').textContent = 'Loading conversation…'
  let state,
    selection,
    runtime,
    interaction,
    pending,
    requestingFrames = false,
    online = false,
    modelKey = '',
    optionsKey = '',
    loadingOlder = false
  let prefs = initial.preferences,
    acceptedCheckout
  edit.value = initial.draft
  const shortPath = (path) =>
    path === home ? '~' : home && path.startsWith(home + '/') ? '~' + path.slice(home.length) : path
  function showPath(path) {
    if ($('location').title === path) return
    $('folder').textContent = shortPath(path)
    $('location').title = path
  }
  showPath(initial.folder)
  const draft = new DraftBuffer(initial.draft)
  let afterSave,
    sending = false,
    detached = false
  const submits = (kind) => ['send', 'steer', 'delegate'].includes(kind)
  let questionKey = '',
    queueKey = '',
    taskKey = ''
  const id = initial.id
  const currentProvider = () => state?.providers.find((x) => x.id === selection?.instanceId)
  const currentModel = () => currentProvider()?.models.find((x) => x.slug === selection?.model)
  const openThread = (thread) => {
    history.close()
    post({ kind: 'openThread', thread })
  }
  function notice(text, retry = false, canStart = false) {
    const el = $('notice')
    el.replaceChildren(node('div', text))
    el.append(
      button(retry ? 'Reconnect' : 'Dismiss', () => {
        el.hidden = true
        if (retry) post({ kind: 'retry' })
      }),
    )
    if (canStart)
      el.append(
        button(remote ? 'Start T3 on ' + remote : 'Start local server', () =>
          post({ kind: 'startServer' }),
        ),
      )
    el.hidden = false
  }
  function composerStatus(issue) {
    if (!online) return state ? 'Disconnected' : ''
    if (pending?.kind === 'catalog') return 'Refreshing models…'
    if (pending?.kind === 'register') return 'Adding folder…'
    if (sending || submits(pending?.kind)) return 'Sending…'
    if (state.project && issue) return issue
    return state.working ? enter + ' queues a message' : ''
  }
  function update() {
    const ready = !!(online && state?.ready && state?.project && !pending && !sending)
    const different =
      state?.project && !state.thread && !state.unavailable && state.path !== initial.folder
    const review = different && state.path !== acceptedCheckout
    $('use-checkout').hidden = !review
    $('use-checkout').disabled = !ready
    if (different)
      $('heading').textContent = review ? 'Check the agent’s working folder' : 'What should we work on?'
    const issue = !state
      ? ''
      : state.unavailable
        ? 'Checkout unavailable. Reconnect to check it again.'
        : !currentProvider()?.ready
          ? 'Choose an available provider'
          : !state.thread && !currentModel()
            ? 'Choose an available model'
            : !supportedMode(runtime, currentProvider()?.modes)
              ? 'Choose permissions for this provider'
              : !state.thread && !validOptions(currentModel()?.options, selection)
                ? 'Model options changed. Reset them in Options.'
                : ''
    const canSend =
      ready &&
      !issue &&
      !review &&
      !draft.failure &&
      $('delivery').hidden &&
      !!edit.value.trim() &&
      !!(state.thread || (currentProvider()?.ready && currentModel()))
    $('send').disabled = !canSend
    $('send').classList.toggle('queue', !!state?.working)
    $('send').title = state?.working ? 'Queue after the current turn' : 'Send message'
    $('send').setAttribute('aria-label', $('send').title)
    for (const id of ['stop', 'delegate', 'steer']) {
      const visible = state?.active || (id === 'stop' && state?.background)
      $(id).hidden = !visible
      $(id).disabled = !visible || (id === 'stop' ? !ready : !canSend)
    }
    $('recent').disabled = !state
    $('tools').hidden = !state?.project && !state?.thread
    $('setup').hidden = !online || !!state?.project || !!state?.thread || !!state?.unavailable
    $('setup-guide').hidden = online && !!currentProvider()?.ready && !!currentModel()
    edit.placeholder = $('tools').hidden ? 'Write a draft…' : 'Ask about this checkout…'
    for (const id of ['model', 'mode', 'effort', 'runtime', 'fork', 'options'])
      $(id).disabled = !ready || !!state?.working
    $('diff').disabled = !ready
    for (const control of $('model-options').querySelectorAll('select,input,button'))
      control.disabled = !ready || !!state?.working
    for (const control of $('review').querySelectorAll('button')) control.disabled = !ready
    for (const control of $('queue').querySelectorAll('button'))
      control.disabled = !ready || (control.classList.contains('release') && !!issue)
    $('register').disabled = !online || !!pending || !!state?.unavailable
    const status = composerStatus(review ? 'Review the agent checkout above' : issue)
    if ($('status').textContent !== status) {
      $('status').textContent = status
      $('status').title = status
    }
    $('keys').hidden = !!status || !!state?.active || $('tools').hidden
    $('location').hidden = !!status || !$('setup').hidden
    $('composer-info').hidden = !status && !$('setup').hidden
  }
  function dispatch(kind, extra = {}) {
    if (pending || sending || !online || (submits(kind) && $('send').disabled)) return
    const nonce = crypto.randomUUID ? crypto.randomUUID() : Date.now() + '-' + Math.random()
    const text = edit.value
    pending = { nonce, kind, text }
    if (kind === 'item' || kind === 'diff') {
      pending.inspect = dialogs.inspect(
        kind === 'item' ? 'Activity details' : 'Changes in this conversation',
        (text) => post({ kind: 'copy', text }),
      )
    }
    $('notice').hidden = true
    if (kind === 'older') loadingOlder = true
    const message = {
      kind,
      nonce,
      thread: state.thread,
      target: state.active,
      checkout: state.path,
      selection,
      runtime,
      interaction,
      text: submits(kind) ? text : '',
      ...extra,
    }
    if (submits(kind) && draft.dirty) afterSave = message
    else forward(message)
    update()
  }
  function forward(message) {
    if (!post(message)) {
      pending?.inspect?.()
      pending = null
      loadingOlder = false
      notice('The request did not reach the workspace. Your draft is still here.')
    }
  }
  function syncDraft() {
    if (draft.value !== edit.value) {
      const start = edit.selectionStart,
        end = edit.selectionEnd
      const appending = edit.value && draft.value.startsWith(edit.value)
      resetEditing(edit)
      edit.value = draft.value
      if (appending) edit.setSelectionRange(start, end)
      resize()
    }
    const change = !detached && draft.next()
    if (change && !post({ kind: 'draft', ...change }))
      draft.failed('This draft exceeds the message limit. Shorten it and try again.')
    const banner = $('storage')
    banner.hidden = !draft.failure
    if (draft.failure) {
      banner.replaceChildren(node('div', 'Unsaved changes. ' + draft.failure))
      if (draft.stored) {
        const details = node('details')
        details.append(node('summary', 'View saved text'), node('div', draft.stored))
        banner.append(details)
      }
      banner.append(
        button('Save editor text', () => {
          draft.failure = undefined
          syncDraft()
        }),
      )
    }
    if (afterSave) {
      if (draft.failure || draft.value !== afterSave.text) {
        afterSave = pending = null
        notice('The draft changed before delivery. Review the text and send again.')
      } else if (!draft.dirty) {
        const message = afterSave
        afterSave = null
        forward(message)
      }
    }
    edit.setAttribute('aria-busy', String(draft.dirty))
    post({ kind: 'draftStatus' })
    update()
  }
  $('reviewed').onclick = () => post({ kind: 'reviewed' })
  function renderModels() {
    const key = JSON.stringify([state.providers, selection, runtime, interaction])
    if (key === modelKey) return
    modelKey = key
    const picker = $('model')
    picker.hidden = false
    $('runtime').hidden = false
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
    if (!currentModel()) {
      const missing = new Option(
        selection.model
          ? selection.instanceId + ' · ' + selection.model + ' (unavailable)'
          : 'Choose a provider',
        '',
        true,
        true,
      )
      missing.disabled = true
      picker.add(missing)
    }
    picker.title = picker.selectedOptions[0]?.textContent || 'Provider and model'
    $('mode').value = interaction
    $('mode').hidden = currentProvider()?.interaction === false
    const supported = currentProvider()?.modes
    const access = $('runtime')
    access.replaceChildren()
    for (const k of Object.keys(modes)) {
      if (supportedMode(k, supported)) access.add(new Option(modes[k], k))
    }
    if (supportedMode(runtime, supported)) access.value = runtime
    else {
      const missing = new Option('Choose permissions', '', true, true)
      missing.disabled = true
      access.add(missing)
    }
    access.dataset.access = runtime
    access.title = 'Agent permissions · ' + (modes[runtime] || runtime)
    const descriptor = currentModel()?.options?.find(
      (o) => o.type === 'select' && o.role === 'reasoning',
    )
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
  function renderOptions() {
    const container = $('model-options')
    const key = JSON.stringify([
      selection,
      currentModel()?.options,
      currentProvider()?.id,
      state.thread,
      state.project,
    ])
    if (optionsKey === key) return
    optionsKey = key
    container.replaceChildren()
    const descriptors = (currentModel()?.options || []).filter(
      (o) =>
        o.role !== 'reasoning' && (o.type === 'boolean' || (o.type === 'select' && o.options?.length)),
    )
    $('options').hidden = !currentProvider()
    if ($('options').hidden || !state.project) {
      container.hidden = true
      $('options').setAttribute('aria-expanded', 'false')
    }
    for (const descriptor of descriptors) {
      const label = node('label', descriptor.label)
      label.title = descriptor.description || descriptor.label
      const value =
        selection.options?.find((o) => o.id === descriptor.id)?.value ?? descriptor.currentValue
      const control = node(descriptor.type === 'boolean' ? 'input' : 'select')
      if (descriptor.type === 'boolean') {
        control.type = 'checkbox'
        control.checked = value === true
      } else {
        for (const option of descriptor.options)
          control.add(
            new Option(
              option.label,
              option.id,
              false,
              option.id === value || (value == null && option.isDefault),
            ),
          )
      }
      control.onchange = async () => {
        const next = control.type === 'checkbox' ? control.checked : control.value
        if (descriptor.role === 'mode') {
          const description = control.selectedOptions?.[0]?.textContent ?? String(next)
          const allowed = await dialogs.confirm(
            'Change the agent’s own mode?',
            descriptor.label +
              ' · ' +
              description +
              '\nThis option can change which actions the provider asks you to approve.',
            'Change mode',
          )
          if (!control.isConnected) return
          if (!allowed || !online || pending || state.working) {
            optionsKey = ''
            renderOptions()
            update()
            return
          }
        }
        selection = {
          ...selection,
          options: [
            ...(selection.options || []).filter((o) => o.id !== descriptor.id),
            { id: descriptor.id, value: next },
          ],
        }
        changed('model')
      }
      label.append(control)
      container.append(label)
    }
    if (selection.options?.length) {
      container.append(
        button('Reset options', () => {
          selection = { instanceId: selection.instanceId, model: selection.model }
          changed('model')
        }),
      )
    }
    if (currentProvider())
      container.append(button('Refresh models for this checkout', () => dispatch('catalog')))
  }
  $('options').onclick = () => {
    $('model-options').hidden = !$('model-options').hidden
    $('options').setAttribute('aria-expanded', String(!$('model-options').hidden))
  }
  function changed(kind) {
    renderModels()
    renderOptions()
    update()
    if (state.thread) dispatch(kind)
    else {
      prefs = { selection, runtime, interaction }
      post({ kind: 'preferences', value: prefs })
    }
  }
  $('model').onchange = () => {
    if (!$('model').value) return
    selection = JSON.parse($('model').value)
    if (!state.thread) {
      runtime = initialMode(runtime, currentProvider()?.modes)
      if (currentProvider()?.interaction === false) interaction = 'default'
    }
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
  $('runtime').onchange = async () => {
    const next = $('runtime').value
    const previous = runtime
    const rank = Object.keys(modes)
    if (!supportedMode(next, currentProvider()?.modes)) return
    if (rank.indexOf(next) > rank.indexOf(previous)) {
      $('runtime').value = previous
      const message =
        next === 'full-access'
          ? 'Full access can run commands and change files without asking. Provider checks and your own ask rules may still apply.'
          : 'T3 may approve more actions automatically for this conversation.'
      if (
        !(await dialogs.confirm('Use ' + modes[next] + '?', message, 'Change permissions')) ||
        runtime !== previous ||
        !online ||
        pending ||
        state.working ||
        !supportedMode(next, currentProvider()?.modes)
      )
        return
    }
    runtime = next
    changed('runtime')
  }

  const history = threadHistory(root, post, openThread)

  function renderRow(row, previous, selected) {
    switch (row.type) {
      case 'user_message':
        return markdown(
          [row.text, ...(row.attachments || [])].filter(Boolean).join('\n'),
          true,
          previous,
          post,
          selected,
        )
      case 'assistant_message':
      case 'proposed_plan':
        return markdown(row.text || row.markdown || '', false, previous, post, selected)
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
      case 'agent_message':
      case 'assistant_text':
        return markdown(row.text || row.markdown || '', false, previous, post, selected)
      case 'command_execution':
      case 'dynamic_tool':
      case 'file_change':
      case 'web_search':
      case 'file_search':
      case 'reasoning': {
        const detail = node('details')
        detail.append(node('summary', (row.status === 'failed' ? '! ' : '') + heading(row)))
        const text = [
          row.input,
          row.diffStr,
          row.output,
          row.text,
          row.error,
          row.outputExpired ? 'Result removed from T3 history.' : '',
        ]
          .filter(Boolean)
          .join('\n')
        if (row.additions != null || row.deletions != null)
          detail.firstChild.append(
            node('small', '  +' + (row.additions || 0) + ' −' + (row.deletions || 0)),
          )
        if (text) {
          const pre = node('pre')
          if (row.diffStr) {
            for (const line of text.split('\n'))
              pre.append(
                node(
                  'span',
                  line + '\n',
                  line.startsWith('+') ? 'add' : line.startsWith('-') ? 'del' : '',
                ),
              )
          } else pre.textContent = text
          detail.append(pre)
        }
        if (row.exitCode != null) detail.append(node('small', 'Exit ' + row.exitCode))
        if (row.more) {
          const more = button('View details', () => dispatch('item', { item: row.id }))
          more.className = 'inspect'
          detail.append(more)
        }
        return detail
      }
    }
    return null
  }
  const cache = new Map()
  // WebKit can expose a collapsed range on the host while the user has
  // selected text inside its shadow tree. Inspect the composed endpoints.
  function selectedRange() {
    const selection = document.getSelection()
    if (!selection?.rangeCount) return null
    let selected = selection.getRangeAt(0)
    if (selection.getComposedRanges) {
      try {
        selected = selection.getComposedRanges({ shadowRoots: [root] })[0] || selected
      } catch {
        // Safari 17 takes shadow roots as positional arguments.
        selected = selection.getComposedRanges(root)[0] || selected
      }
    }
    if (
      root.contains(selected.startContainer) &&
      root.contains(selected.endContainer) &&
      !selected.collapsed
    ) {
      const range = new Range()
      range.setStart(selected.startContainer, selected.startOffset)
      range.setEnd(selected.endContainer, selected.endOffset)
      // WebKit also reports a non-collapsed range around a focused textarea,
      // even for an empty caret. It must not pause a growing reply.
      return range.intersectsNode($('rows')) ? range : null
    }
    // Earlier WebKit versions expose only the boundary around the host.
    if (
      selection.toString() &&
      (selection.anchorNode === host || selection.anchorNode === host.parentNode)
    ) {
      const range = new Range()
      range.selectNodeContents($('rows'))
      return range
    }
    return null
  }
  let deferred = false,
    following = true
  const atEnd = () => scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop < 48
  const trackScroll = () => {
    if (!scroll.clientHeight) return
    following = atEnd()
    $('latest').hidden = !state?.thread || following
  }
  function latest() {
    scroll.scrollTop = scroll.scrollHeight
    trackScroll()
  }
  $('latest').onclick = latest
  scroll.onscroll = trackScroll
  // Images, a growing composer and pane resizes can change the viewport
  // independently of a reply. Keep following only while reading the end.
  const watch = new ResizeObserver(() => {
    if (!scroll.clientHeight) return
    if (following && !loadingOlder && !selectedRange()) latest()
    else trackScroll()
  })
  watch.observe(scroll)
  watch.observe($('transcript'))
  function renderMessages() {
    const selecting = selectedRange()
    deferred = false
    const stick = !selecting && following
    const oldHeight = scroll.scrollHeight
    const rows = $('rows'),
      ids = new Set()
    let before = rows.firstChild
    for (const r of state.rows || []) {
      ids.add(r.id)
      let prev = cache.get(r.id)
      const signature = prev?.row === r && prev.signature ? prev.signature : JSON.stringify(r)
      if (!prev || prev.signature !== signature) {
        // Keep a selected range in an actively changing paragraph until selection ends.
        const selected = prev?.el && selecting?.intersectsNode(prev.el)
        if (selected && !prev.el.matches('article.answer,article.user')) {
          deferred = true
          before = prev.el.nextSibling
          continue
        }
        const el = renderRow(r, prev?.el, selected ? selecting : null)
        if (prev?.el?.open && el) el.open = true
        if (prev?.el !== el) {
          if (prev?.el === before && before) before = before.nextSibling
          prev?.el?.remove()
        }
        if (selected) deferred = true
        prev = { el, row: r, signature: selected ? null : signature }
        cache.set(r.id, prev)
      } else prev.row = r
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
    const nextTasks = JSON.stringify(state.tasks)
    if (taskKey !== nextTasks) {
      taskKey = nextTasks
      $('tasks').hidden = !state.tasks?.length
      $('tasks').replaceChildren(
        ...(state.tasks || []).map((task) => {
          const b = task.id
            ? button('↗ ' + (task.title || 'Child').slice(0, 52) + ' · ' + task.status, () =>
                openThread(task.id),
              )
            : node('span', task.status)
          b.title = task.progress || task.result || task.title || ''
          return b
        }),
      )
    }
    const nextQueue = JSON.stringify([state.queued, state.active, state.canStartQueued])
    if (nextQueue !== queueKey) {
      queueKey = nextQueue
      $('queue').hidden = !state.queued?.length
      $('queue').replaceChildren(
        ...(state.queued || []).map((q) => {
          const row = node('div')
          const label = q.held ? 'Paused' : q.steering ? 'Steering' : 'Queued'
          const summary = node('span', label + '  ·  ' + (q.text || 'Message'))
          summary.title = q.model + '\n' + (q.text || '')
          row.append(summary)
          if (!q.manual) return row
          const target = state.active
          const item = { item: q.id, revision: q.revision, target }
          if (state.canStartQueued || (target && q.canSteer)) {
            const release = button(target ? 'Send now' : 'Start', async () => {
              const delivery = {
                ...item,
                thread: state.thread,
                selection,
                runtime,
                interaction,
                checkout: state.path,
              }
              if (
                target &&
                !(await dialogs.confirm(
                  'Send this message now?',
                  'T3 will try to steer the current turn. This may interrupt active work.\n\n' + q.text,
                  'Send now',
                ))
              )
                return
              dispatch(target ? 'promoteQueued' : 'startQueued', delivery)
            })
            release.className = 'release'
            row.append(release)
          }
          row.append(
            button('Edit', async () => {
              const text = await dialogs.edit('Edit queued message', q.text || '', true)
              if (text?.trim() && text !== q.text) dispatch('editQueued', { ...item, text })
            }),
            button('Cancel', () => dispatch('removeQueued', item)),
          )
          return row
        }),
      )
    }
    if (loadingOlder && scroll.scrollHeight > oldHeight) {
      scroll.scrollTop += scroll.scrollHeight - oldHeight
      loadingOlder = false
    } else if (stick) latest()
    trackScroll()
  }
  function review() {
    const panel = $('review'),
      q = state.pending?.[0]
    const key = JSON.stringify(q)
    if (key === questionKey) return
    questionKey = key
    panel.hidden = !q
    panel.replaceChildren()
    if (!q) return
    if (q.type === 'question') {
      const answers = Object.create(null)
      const checks = []
      for (const question of q.questions) {
        const field = node('fieldset')
        field.append(node('legend', question.header), node('div', question.question))
        const custom = node('input')
        custom.type = 'text'
        custom.placeholder = 'Your answer'
        custom.autocomplete = 'off'
        if (question.initialAnswer !== undefined) {
          custom.value = question.initialAnswer
          answers[question.id] = { customAnswer: custom.value }
        }
        for (const option of question.options) {
          const value = option.value ?? option.label
          const label = node('label'),
            check = node('input')
          check.type = question.multiSelect ? 'checkbox' : 'radio'
          check.name = 'answer-' + question.id
          label.append(check, node('span', option.label))
          label.title = option.description || ''
          field.append(label)
          checks.push(
            () =>
              (check.checked = isPendingUserInputOptionSelected(question, answers[question.id], value)),
          )
          check.onchange = () => {
            answers[question.id] = togglePendingUserInputOptionSelection(
              question,
              answers[question.id],
              value,
            )
            custom.value = ''
            for (const refresh of checks) refresh()
          }
        }
        if (question.allowCustomAnswer !== false) {
          custom.oninput = () => {
            answers[question.id] = setPendingUserInputCustomAnswer(
              question,
              answers[question.id],
              custom.value,
            )
            for (const refresh of checks) refresh()
          }
          field.append(custom)
        }
        panel.append(field)
      }
      panel.append(
        button('Submit answers', () => {
          if (!buildPendingUserInputAnswers(q.questions, answers))
            return notice('Answer the required questions first.')
          dispatch('answer', { request: q.request, answers })
        }),
      )
      return
    }
    if (q.type !== 'approval') {
      panel.textContent = q.reason || 'This private request requires the original T3 Code client.'
      return
    }
    panel.append(
      node('strong', q.app ? 'Approval requested by ' + q.app : 'Approval requested'),
      node(
        'div',
        [
          q.prompt,
          q.reason,
          q.override === 'ask_rule'
            ? 'Your approval rule applies.'
            : q.override === 'provider_check'
              ? 'Required by the provider.'
              : '',
          q.hooks?.branch,
          ...(q.hooks?.files || []),
          ...(q.hooks?.commands || []).map((c) => c.command),
        ]
          .filter(Boolean)
          .join('\n'),
        'detail',
      ),
    )
    if (q.settingsRequired)
      panel.append(node('div', 'Project-wide permissions require settings access in T3 Code.', 'detail'))
    if (!q.options?.length) panel.append(node('div', 'There is no available response in this session.'))
    for (const o of q.options ?? []) {
      const b = button(o.label, async () => {
        if (o.decision === 'acceptForSession' || o.decision === 'acceptAlways' || o.warning) {
          if (
            !(await dialogs.confirm(
              o.label,
              o.warning ||
                (o.decision === 'acceptAlways'
                  ? 'This provider can remember the permission for future sessions.'
                  : 'This permission may apply to later actions in this session.'),
              'Confirm',
            ))
          )
            return
        }
        if (state.pending?.[0]?.request === q.request)
          dispatch('approve', { decision: o.decision, request: q.request })
      })
      if (o.decision === 'accept') b.className = 'approve'
      b.title = o.warning || ''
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
    if (edit.value !== draft.value) {
      draft.edit(edit.value)
      syncDraft()
    }
  }
  onReturn(edit, (e) => {
    if (!e.shiftKey && !e.altKey) {
      e.preventDefault()
      // Holding Enter on "Add folder" must not also send the draft when focus returns.
      if (!e.repeat && !$('send').disabled) dispatch('send')
    }
  })
  for (const kind of ['send', 'steer', 'delegate', 'fork', 'older'])
    $(kind).onclick = () => dispatch(kind)
  $('register').onclick = () => {
    // Hand focus back before disabling the button. A later response could steal it from another pane.
    edit.focus()
    dispatch('register')
  }
  $('use-checkout').onclick = () => {
    acceptedCheckout = state.path
    update()
    edit.focus()
  }
  $('stop').onclick = () => {
    const target = state.active
    dialogs.confirm('Stop this turn?', 'T3 will also stop its delegated work.', 'Stop').then((yes) => {
      if (yes) dispatch('stop', { target })
    })
  }
  $('shell').onclick = () => post({ kind: 'shell' })
  $('projects').onclick = () => post({ kind: 'projects' })
  $('setup-guide').onclick = () => post({ kind: 'setup' })
  $('diff').onclick = () => dispatch('diff')
  const receive = (m) => {
    if (m.kind === 'diff' || m.kind === 'item') {
      if (pending?.nonce === m.nonce) pending.inspect?.({ ...m, diff: m.kind === 'diff' || m.diff })
      return
    }
    if (m.kind === 'focus') {
      edit.focus()
      return
    }
    if (m.kind === 'insert') {
      resetEditing(edit)
      edit.value += (edit.value ? '\n\n' : '') + m.text
      edit.oninput()
      edit.focus()
      return
    }
    if (m.kind === 'historyResult') return history.receive(m)
    if (m.kind === 'history') {
      $('recent').click()
      return
    }
    if (m.kind === 'offline') {
      online = false
      if (state) history.update(state, false)
      requestingFrames = false
      pending?.inspect?.()
      pending = afterSave = null
      loadingOlder = false
      if (!state && initial.thread) $('activity').textContent = ''
      if (!$('empty').hidden) {
        $('heading').textContent = 'T3 Code is offline'
        $('hint').textContent = remote
          ? 'Drafts are saved on ' + remote + '. Reconnect to T3 there to send.'
          : 'You can keep writing. Your draft is saved in this workspace until you reconnect.'
      }
      notice(m.message, true, m.canStart)
      update()
      return
    }
    if (m.kind === 'ok' || m.kind === 'error') {
      if (m.kind === 'error') notice(m.message)
      if (pending && m.nonce === pending.nonce) {
        if (m.kind === 'error') pending.inspect?.()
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
    if (m.frame) {
      const content = decodeFrame(state, m)
      if (!content) {
        if (!requestingFrames) requestingFrames = post({ kind: 'stream' })
        return
      }
      m = { ...m, ...content, change: undefined }
      requestingFrames = false
    } else if (m.framesAvailable === 1 && !requestingFrames) {
      requestingFrames = post({ kind: 'stream' })
    }
    const fresh = !state || m.thread !== state.thread
    if (fresh) following = true
    if (!online) $('notice').hidden = true
    online = true
    if (state?.path !== m.path || state?.project !== m.project) acceptedCheckout = undefined
    state = m
    if (fresh || m.thread || !selection?.instanceId) {
      selection = m.selection
      runtime = m.runtime
      interaction = m.interaction
    }
    if (fresh && !m.thread && prefs?.selection) {
      selection = prefs.selection
      runtime = prefs.runtime
      interaction = prefs.interaction
    }
    if (m.unavailable && fresh)
      notice('The workspace folder is unavailable. Restore the original checkout, then reconnect.', true)
    $('diff').hidden = !m.changes
    showPath(m.path)
    if (!m.thread) {
      const heading = $('heading')
      const hint = $('hint')
      if (m.unavailable) {
        heading.textContent = 'Folder unavailable'
        hint.textContent = 'Restore the folder and reconnect to send messages.'
      } else if (!m.project && atHome) {
        heading.textContent = 'Choose a project'
        hint.replaceChildren('You’re in your home folder, ', node('bdi', m.path), '.')
      } else if (!m.project) {
        heading.textContent = 'Start a conversation'
        hint.replaceChildren('Add ', node('bdi', shortPath(m.path)), ' to T3 to send messages.')
      } else if (m.path !== initial.folder) {
        hint.replaceChildren(
          'You opened ',
          node('bdi', shortPath(initial.folder)),
          '. T3 will run the agent in ',
          node('bdi', shortPath(m.path)),
          '.',
        )
      } else {
        heading.textContent = 'What should we work on?'
        hint.textContent = m.providers.some((p) => p.ready)
          ? ''
          : 'No provider is ready. Check Providers in T3 Code.'
      }
    }
    $('fork').hidden = !m.thread
    showThread(m.thread)
    history.update(m, true)
    renderModels()
    renderOptions()
    review()
    renderMessages()
    update()
  }
  const onSelection = () => {
    if (state && deferred && !selectedRange()) renderMessages()
  }
  document.addEventListener('selectionchange', onSelection)
  resize()
  return {
    id,
    receive,
    selectModel(choice) {
      if (state?.thread || pending || sending) return
      selection = choice
      runtime = 'approval-required'
      interaction = 'default'
      prefs = { selection, runtime, interaction }
      post({ kind: 'preferences', value: prefs })
      if (state) {
        renderModels()
        renderOptions()
        update()
      }
    },
    focus() {
      if (!selectedRange()) edit.focus({ preventScroll: true })
    },
    resize,
    history() {
      $('recent').click()
    },
    review() {
      const review = $('review')
      // Jumping to a card must never preselect an approval.
      review.focus({ preventScroll: true })
      review.scrollIntoView({ block: 'nearest' })
    },
    draft,
    /** The latest messages, for an agent in another pane. A draft is not one of them. */
    read: async (ask) => recall(state?.rows ?? [], ask),
    selected() {
      const range = selectedRange()
      return range ? document.getSelection().toString() || range.toString() : ''
    },
    detach() {
      detached = true
      receive({ kind: 'offline', message: 'Disconnected from workspace.' })
    },
    saved(event) {
      if (event.op === 'saved') draft.saved(event.merged)
      else draft.failed(event.message, event.stored)
      syncDraft()
    },
    restore(pane, inFlight, reconnected) {
      detached = false
      sending = inFlight
      $('delivery').hidden = !pane.unconfirmed || inFlight
      draft.refresh(pane.draft, reconnected)
      syncDraft()
    },
    dispose() {
      history.dispose()
      watch.disconnect()
      document.removeEventListener('selectionchange', onSelection)
    },
  }
}
