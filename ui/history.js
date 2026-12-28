import { composing, onReturn } from './keyboard.js'
import { icon } from './icons.js'

// Queries only read the adapter's T3 directory. A keystroke must not interrupt
// a pending submission or replace a newer search with an older response.
export function threadHistory(root, post, openThread) {
  const $ = (id) => root.getElementById(id)
  const field = $('find'),
    panel = $('history'),
    matches = $('matches')
  let state,
    online = false,
    page = 0,
    sequence = 0,
    timer,
    listKey
  function row(thread) {
    const button = document.createElement('button')
    button.className = 'thread'
    const title = document.createElement('span')
    title.textContent = thread.title || 'Untitled'
    const detail = document.createElement('small')
    const active = ['Working', 'Review', 'Question'].includes(thread.status)
    detail.textContent = active ? thread.status : thread.model
    if (active) detail.className = 'active'
    button.append(title, detail)
    if (thread.pinned) {
      const star = document.createElement('small')
      star.textContent = '★'
      star.className = 'pinned'
      star.setAttribute('aria-label', 'Pinned')
      button.prepend(star)
    } else button.prepend(icon('agent'))
    button.title = [
      'Open in a new tab',
      title.textContent,
      thread.model,
      new Date(thread.updated).toLocaleString(),
    ].join(' · ')
    button.onclick = () => openThread(thread.id)
    return button
  }
  function show(items, index, size, total) {
    page = index
    matches.replaceChildren(...items.map(row))
    if (!items.length) matches.textContent = 'No matching threads in this checkout.'
    matches.scrollTop = 0
    $('history-nav').hidden = total <= size
    $('previous-page').disabled = !page
    $('next-page').disabled = (page + 1) * size >= total
    $('history-count').textContent =
      page * size + 1 + '–' + (page * size + items.length) + ' of ' + total
  }
  function search(index = 0, defer = false) {
    clearTimeout(timer)
    const nonce = ++sequence
    if (panel.hidden || !state) return
    const text = field.value.trim()
    const recent = state.history.filter((t) => t.id !== state.thread)
    if (!online || state.historyTotal == null || (!text && !index)) {
      const parts = text.toLowerCase().split(/\s+/)
      const items = recent.filter((t) => {
        const label = (t.title + ' ' + t.model).toLowerCase()
        return parts.every((part) => label.includes(part))
      })
      show(
        items,
        0,
        Math.max(1, recent.length),
        online && !text ? (state.historyTotal ?? items.length) : items.length,
      )
      return
    }
    matches.textContent = 'Searching…'
    $('history-nav').hidden = true
    timer = setTimeout(
      () => {
        if (
          !post({
            kind: 'historyPage',
            checkout: state.path,
            thread: state.thread,
            text,
            page: index,
            nonce: String(nonce),
          })
        )
          matches.textContent = 'Reconnect to search history.'
      },
      defer ? 100 : 0,
    )
  }
  function change(index) {
    field.focus()
    search(index)
  }
  $('previous-page').onclick = () => change(page - 1)
  $('next-page').onclick = () => change(page + 1)
  function close() {
    panel.hidden = true
    $('recent').setAttribute('aria-expanded', 'false')
  }
  $('recent').onclick = () => {
    if (!state) return
    if (!panel.hidden) return close()
    panel.hidden = false
    $('recent').setAttribute('aria-expanded', 'true')
    field.value = ''
    search()
    field.focus()
  }
  field.oninput = () => search(0, true)
  onReturn(field, (e) => {
    e.preventDefault()
    matches.querySelector('button')?.click()
  })
  panel.addEventListener('keydown', (e) => {
    if (composing(e) || panel.hidden) return
    if (e.key === 'Escape') {
      e.preventDefault()
      close()
      $('prompt').focus()
    } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      const buttons = [...matches.querySelectorAll('button')]
      const next = buttons.indexOf(e.target) + (e.key === 'ArrowDown' ? 1 : -1)
      e.preventDefault()
      if (next < 0) field.focus()
      else buttons[next]?.focus()
    }
  })
  function dismissOutside(e) {
    if (!panel.hidden && !e.target.closest('#history,#recent')) close()
  }
  root.addEventListener('mousedown', dismissOutside)
  root.addEventListener('focusin', dismissOutside)
  return {
    close,
    update(next, live) {
      const key = JSON.stringify([next.thread, next.path, next.history, next.historyTotal, live])
      state = next
      online = live
      if (key === listKey) return
      listKey = key
      const recent = state.history.filter((t) => t.id !== state.thread).slice(0, 4)
      const label = document.createElement('div')
      label.textContent = 'Resume in a new tab'
      label.className = 'label'
      $('suggestions').replaceChildren(...(recent.length ? [label, ...recent.map(row)] : []))
      search(page)
    },
    receive(m) {
      if (!online || m.nonce !== String(sequence) || panel.hidden) return
      if (m.stale) matches.textContent = 'The checkout changed. Reopen History to refresh.'
      else show(m.history, m.page, m.size, m.total)
    },
    dispose() {
      clearTimeout(timer)
    },
  }
}
