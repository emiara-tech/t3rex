import { el, icon, button } from './icons.js'
import { onReturn } from './keyboard.js'

export function panels(focus) {
  const shade = el('div', 'shade')
  shade.hidden = true
  document.body.append(shade)
  let finish, keys
  function close(value = null, restore = true) {
    const previous = finish
    finish = null
    keys = null
    shade.hidden = true
    shade.replaceChildren()
    if (restore) focus()
    previous?.(value)
  }
  shade.onmousedown = (e) => {
    if (e.target === shade) close()
  }
  function show(title, type = '', pos) {
    if (finish) close(null, false)
    const panel = el('div', 'panel ' + type)
    panel.setAttribute('role', 'dialog')
    panel.setAttribute('aria-label', title)
    panel.setAttribute('aria-modal', 'true')
    panel.tabIndex = -1
    shade.replaceChildren(panel)
    shade.classList.toggle('anchored', !!pos)
    shade.hidden = false
    if (!pos) {
      const top = el('div', 'panel-head')
      top.append(
        el('h2', '', title),
        button('close', 'Close', () => close()),
      )
      panel.append(top)
    }
    const promise = new Promise((resolve) => (finish = resolve))
    if (pos)
      requestAnimationFrame(() => {
        if (!panel.isConnected) return
        panel.style.left = Math.max(6, Math.min(innerWidth - panel.offsetWidth - 6, pos.x)) + 'px'
        panel.style.top = Math.max(6, Math.min(innerHeight - panel.offsetHeight - 6, pos.y)) + 'px'
      })
    panel.focus()
    return { panel, promise }
  }
  function controls(panel, cancel, affirm, action, danger = false) {
    const toolbar = el('div', 'panel-foot')
    const no = el('button', 'secondary', cancel),
      yes = el('button', danger ? 'danger' : 'primary', affirm)
    no.onclick = () => close(null)
    yes.onclick = action
    toolbar.append(no, yes)
    panel.append(toolbar)
    return yes
  }
  function confirm(title, description, affirm = 'Continue') {
    const { panel, promise } = show(title, 'small')
    panel.append(el('p', 'explanation', description))
    controls(panel, 'Cancel', affirm, () => close(true), /stop|delete|forget|terminate/i.test(affirm))
    return promise
  }
  function paste(text) {
    const { panel, promise } = show('Paste into the shell?', 'small')
    const message =
      'This text includes line breaks or control characters. The shell may run it immediately.'
    const preview =
      text.length > 4096 ? text.slice(0, 3072) + '\n… shortened preview …\n' + text.slice(-1024) : text
    const visible = preview.replace(
      /[\x00-\x1f\x7f-\x9f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g,
      (ch) => {
        if (ch === '\n') return '↵\n'
        if (ch === '\r') return '␍'
        if (ch === '\t') return '⇥'
        return '\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0')
      },
    )
    panel.append(el('p', 'explanation', message), el('pre', 'paste-preview', visible))
    controls(panel, 'Cancel', 'Paste', () => close(true))
    return promise
  }
  function edit(title, initial, multi = false, affirm = 'Save') {
    const { panel, promise } = show(title, 'small')
    const input = el(multi ? 'textarea' : 'input', 'form-input')
    input.value = initial
    input.setAttribute('aria-label', title)
    input.spellcheck = false
    onReturn(input, (e) => {
      if (!multi || e.metaKey || e.ctrlKey) {
        e.preventDefault()
        close(input.value)
      }
    })
    panel.append(input)
    controls(panel, 'Cancel', affirm, () => close(input.value))
    input.focus()
    input.select()
    return promise
  }
  function inspect(title, copy) {
    const { panel } = show(title, 'changes')
    const status = el('p', 'explanation', 'Loading from T3…')
    panel.append(status)
    return (result) => {
      if (!panel.isConnected) return
      if (!result) return close()
      const { text, truncated, diff } = result
      const pre = el('pre', diff ? 'full-diff' : 'full-output')
      pre.tabIndex = 0
      status.remove()
      if (diff && text.split('\n', 12001).length <= 12000) renderDiff(pre, text)
      else pre.textContent = text || 'No changes recorded.'
      panel.append(pre)
      if (truncated)
        panel.append(
          el('div', 'explanation', 'This result is long. Only the displayed portion will be copied.'),
        )
      const toolbar = el('div', 'panel-foot')
      const wrap = el('button', 'secondary', 'Wrap lines')
      wrap.setAttribute('aria-pressed', 'false')
      wrap.onclick = () => wrap.setAttribute('aria-pressed', String(pre.classList.toggle('wrap')))
      const copyText = el('button', 'secondary', 'Copy')
      copyText.disabled = !text
      copyText.onclick = (event) => {
        if (event.isTrusted) {
          copy(text)
          copyText.textContent = 'Copied'
        }
      }
      toolbar.append(wrap, copyText)
      panel.append(toolbar)
      pre.focus()
    }
  }
  function renderDiff(pre, text) {
    for (const line of (text || 'No changes recorded.').split('\n')) {
      const type =
        line.startsWith('+++') || line.startsWith('---') || line.startsWith('diff ')
          ? 'file'
          : line.startsWith('@@')
            ? 'hunk'
            : line.startsWith('+')
              ? 'add'
              : line.startsWith('-')
                ? 'del'
                : ''
      pre.append(el('span', type, line + '\n'))
    }
  }
  async function choose(title, items, position) {
    const { panel, promise } = show(title, position ? 'pop' : 'choices', position)
    const input = el('input', 'form-input')
    input.type = 'search'
    input.placeholder = 'Filter ' + title.toLowerCase() + '…'
    input.spellcheck = false
    input.autocomplete = 'off'
    input.setAttribute('aria-label', input.placeholder)
    const list = el('div', 'menu-list')
    list.setAttribute('role', 'menu')
    if (!position) panel.append(input)
    panel.append(list)
    let index = 0,
      current = [],
      rows = []
    function mark(next, scroll) {
      rows[index]?.classList.remove('picked')
      index = (next + rows.length) % Math.max(1, rows.length)
      rows[index]?.classList.add('picked')
      if (scroll) rows[index]?.scrollIntoView({ block: 'nearest' })
    }
    function render() {
      const query = input.value.trim().toLowerCase().split(/\s+/)
      current = items
        .filter(Boolean)
        .filter((item) =>
          query.every((part) =>
            [item.name, item.detail, item.key, item.group].join(' ').toLowerCase().includes(part),
          ),
        )
      list.replaceChildren()
      let last
      rows = current.map((item, i) => {
        if (item.group !== last && item.group) {
          list.append(el('div', 'menu-group', item.group))
        }
        last = item.group
        const row = el('button', 'choice' + (item.danger ? ' destructive' : ''))
        row.setAttribute('role', 'menuitem')
        const label = el('span', 'item-main')
        label.append(el('span', '', item.name))
        if (item.detail) label.append(el('small', '', item.detail))
        row.append(icon(item.icon || 'enter'), label)
        if (item.key) row.append(el('kbd', '', item.key))
        if (item.active) row.append(el('span', 'dot'))
        row.title = item.detail || item.name
        row.onmousemove = () => mark(i, false)
        row.onclick = () => close(item, false)
        list.append(row)
        return row
      })
      if (!rows.length) list.append(el('p', 'explanation', 'No matches'))
      mark(0, false)
    }
    onReturn(input, (e) => {
      e.preventDefault()
      if (current[index]) close(current[index], false)
    })
    keys = (e) => {
      if (e.key === 'ArrowDown') mark(index + 1, true)
      else if (e.key === 'ArrowUp') mark(index - 1, true)
      else if (e.key === 'Enter' && e.target !== input) {
        if (current[index]) close(current[index], false)
      } else return false
      return true
    }
    render()
    input.oninput = render
    if (!position) input.focus()
    const choice = await promise
    if (choice) {
      focus()
      choice.run()
    }
  }
  function key(e) {
    if (shade.hidden) return false
    if (e.key === 'Escape') {
      close()
      return true
    }
    if (e.key === 'Tab') {
      const targets = [
        ...shade.querySelectorAll('input,textarea,button,select,summary,[tabindex="0"]'),
      ].filter((el) => !el.disabled && el.getClientRects().length)
      const i = targets.indexOf(document.activeElement)
      if (targets.length)
        targets[
          i < 0
            ? e.shiftKey
              ? targets.length - 1
              : 0
            : (i + (e.shiftKey ? -1 : 1) + targets.length) % targets.length
        ].focus()
      return true
    }
    if (e.target?.closest?.('button') && e.key === 'Enter') return false
    return keys?.(e) || false
  }
  function busy(message, retry) {
    const { panel } = show('Connection interrupted', 'small')
    panel.append(el('p', 'explanation', message))
    controls(panel, 'Dismiss', 'Reconnect', () => {
      close(null, false)
      retry()
    })
  }
  function loading(title, message) {
    const { panel } = show(title, 'small')
    const text = el('p', 'explanation', message)
    text.setAttribute('role', 'status')
    panel.append(text)
    return (error) => {
      if (!panel.isConnected) return false
      if (error) {
        text.textContent = error
        return false
      }
      close(null, false)
      return true
    }
  }
  return {
    show,
    key,
    choose,
    edit,
    inspect,
    confirm,
    paste,
    close,
    busy,
    loading,
    get active() {
      return !shade.hidden
    },
  }
}
