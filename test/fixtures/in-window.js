// Runs after the application in the isolated test copy of the offline page.
;(async () => {
  const mac = navigator.platform.startsWith('Mac')
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  const report = (name, info = {}) =>
    window.webkit.messageHandlers.studio.postMessage(JSON.stringify({ observation: { name, ...info } }))
  const tile = (kind) => document.querySelector('.tile[data-kind="' + kind + '"]:not([hidden])')
  const agent = () => tile('agent')?.querySelector('.surface')?.shadowRoot
  const find = (selector) => agent()?.querySelector(selector)
  const failed = (reason) => {
    const info = [document.getElementById('notice'), find('#notice'), find('#status'), find('#activity')]
      .filter((n) => n && !n.hidden)
      .map((n) => n.textContent.slice(0, 180))
    report('failure', { message: String(reason).slice(0, 180), info })
  }
  window.addEventListener('error', (e) => failed(e.message))
  window.addEventListener('unhandledrejection', (e) => failed(e.reason))
  async function until(label, check, timeout = 16000) {
    const end = Date.now() + timeout
    do {
      if (check()) return
      await wait(45)
    } while (Date.now() < end)
    throw Error('Missing ' + label)
  }
  function input(value) {
    const field = find('#prompt')
    field.focus()
    field.value = value
    field.dispatchEvent(new Event('input', { bubbles: true }))
  }
  const key = (key, options = {}) =>
    window.dispatchEvent(
      new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options }),
    )
  const prefix = (k) => {
    key('b', { ctrlKey: true })
    key(k)
  }
  const point = (el) => {
    const { left, top, width, height } = el.getBoundingClientRect()
    return { left, top, width, height, innerWidth, innerHeight }
  }
  try {
    await until('rendered terminal', () =>
      tile('shell')?.querySelector('.xterm-rows')?.textContent.includes('shell-ready'),
    )
    report('terminal')
    await until(
      'agent draft',
      () => find('#prompt')?.value.includes('Review this output') && !find('#send').disabled,
    )
    if (!find('#model').value.includes('acpRegistry_rexfixture')) throw Error('Unexpected provider')
    if (!find('#prompt').value.includes('+piped-context')) throw Error('Missing Git patch')
    await until('provider controls', () => !find('#effort').hidden)
    const change = (control, value) => {
      control.value = value
      control.dispatchEvent(new Event('change', { bubbles: true }))
    }
    change(find('#effort'), 'high')
    find('#options').click()
    find('#model-options input[type="checkbox"]').click()
    change(find('#model-options select'), 'review')
    await until('provider mode confirmation', () => document.querySelector('.panel-foot .secondary'))
    document.querySelector('.panel-foot .secondary').click()
    await until('cancelled mode change', () => find('#model-options select').value === 'ask')
    if (find('#effort').value !== 'high' || !find('#model-options input[type="checkbox"]').checked)
      throw Error('Model controls changed after cancelling a provider mode')
    find('#options').click()
    report('options')
    const root = agent(),
      pane = tile('agent')
    report('draft')
    if (mac) key('p', { metaKey: true })
    await until('palette', () => document.querySelector('[role="dialog"][aria-label="Commands"]'))
    report('palette')
    if (mac) {
      key('Escape')
      prefix('z')
    }
    await until('zoom', () => !tile('shell') && tile('agent'))
    report('zoom')
    if (mac) prefix('z')
    await until('restore', () => tile('shell'))
    if (root !== agent()) throw Error('Remounted after zoom')
    find('#prompt').focus()
    report('ready')
    if (mac) find('#send').click()
    await until('first content', () => find('article.answer strong')?.textContent === 'Both clients')
    if (!find('article.user .patch code')?.textContent.includes('\n+piped-context'))
      throw Error('Piped patch lost its original formatting')
    if (!find('#activity').textContent) throw Error('No active stream')
    const before = pane.getBoundingClientRect().x
    const selection = document.getSelection()
    const strong = find('article.answer strong')
    if (mac) {
      find('#prompt').blur()
      selection.setBaseAndExtent(strong.firstChild, 0, strong.firstChild, strong.textContent.length)
    } else {
      strong.scrollIntoView({ block: 'center' })
      await new Promise(requestAnimationFrame)
      report('drag', point(strong))
    }
    await until('selected reply', () => selection.toString() === 'Both clients', 3500)
    report('stream')
    if (mac) prefix('s')
    await until('swap during stream', () => pane.getBoundingClientRect().x < before - 20)
    if (!find('#activity').textContent) throw Error('Swap after stream ended')
    report('swapped')
    await until('completed response', () => !find('#activity').textContent)
    if (
      root !== agent() ||
      strong !== find('article.answer strong') ||
      selection.toString() !== 'Both clients'
    )
      throw Error('Selected text lost during swap or stream')
    await until(
      'local media and rich response',
      () =>
        find('article.answer img')?.naturalWidth > 0 &&
        find('article.answer table') &&
        find('article.answer .hljs') &&
        find('article.answer svg') &&
        find('article.answer .local') &&
        find('article.answer input:checked') &&
        find('article.answer .language-diff'),
    )
    if (find('#prompt').value) throw Error('Acknowledged prompt remained in editor')
    if (find('#effort').value !== 'high') throw Error('Lost selected reasoning level')
    report('selection', point(find('#prompt')))
    if (!mac) await until('selected text copied', () => !selection.toString())
    selection.removeAllRanges()
    input('check-approval')
    const prompt = find('#prompt')
    prompt.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, isComposing: true }),
    )
    await wait(300)
    if (find('#prompt').value !== 'check-approval' || find('#activity').textContent)
      throw Error('IME submitted a turn')
    find('#send').click()
    await until('approval', () => find('#review button.approve'))
    report('approval', point(find('#review button.approve')))
    if (mac) find('#review button.approve').click()
    await until('provider permission response', () =>
      find('#rows').textContent.includes('Permission response was allow.'),
    )
    await until('idle after approval', () => !find('#activity').textContent)
    if (!find('#review').hidden) throw Error('Stale approval')
    find('#shell').click()
    await until(
      'additional terminal',
      () => document.querySelectorAll('.tile[data-kind="shell"] .xterm-rows').length === 2,
    )
    report('checkout')
    prefix('x')
    await until('close', () => document.querySelectorAll('.tile[data-kind="shell"]').length === 1)
    prefix('u')
    await until(
      'reopened shell',
      () => document.querySelectorAll('.tile[data-kind="shell"] .xterm-rows').length === 2,
    )
    input('Saved, unsent ✓')
    await until('draft acknowledgement', () => find('#prompt').getAttribute('aria-busy') === 'false')
    report('interrupt')
    await until('workspace disconnect', () =>
      document.querySelector('[aria-label="Connection interrupted"] button.primary'),
    )
    document.querySelector('[aria-label="Connection interrupted"] button.primary').click()
    await until(
      'live after reconnect',
      () => find('#send') && !find('#send').disabled && find('#prompt').value === 'Saved, unsent ✓',
    )
    if (agent() !== root || !find('#rows').textContent.includes('Permission response was allow.'))
      throw Error('Conversation lost on reconnect')
    report('reconnected')
    for (const [driver, name, label] of [
      ['codex', 'Codex', 'codex'],
      ['claudeAgent', 'Claude', 'claude'],
    ]) {
      const old = agent()
      prefix('t')
      const model = JSON.stringify({ instanceId: driver, model: 't3rex-' + label + '-fixture' })
      await until(
        'new agent for ' + driver,
        () =>
          agent() &&
          agent() !== old &&
          [...find('#model').options].some((o) => !o.parentElement.disabled && o.value === model),
      )
      change(find('#model'), model)
      if (find('#model').value !== model || find('#runtime').value !== 'approval-required')
        throw Error('Unexpected provider settings')
      input('fixture-' + label)
      find('#send').click()
      await until(
        'graphical ' + driver + ' reply',
        () => find('article.answer strong')?.textContent === name && !find('#activity').textContent,
      )
      if (find('#model').value !== model) throw Error('Provider changed after sending')
      report(label)
    }
    prefix('b')
    await until('previous tab', () => find('article.answer strong')?.textContent === 'Codex')
    prefix('b')
    await until('original tab', () => agent() === root && find('#prompt').value === 'Saved, unsent ✓')
    report('done')
  } catch (error) {
    const reply = find('article.answer')
    if (reply)
      report('elements', {
        tags: Array.from(
          reply.querySelectorAll('*'),
          (n) => n.tagName + '.' + (n.className?.baseVal || n.className),
        ).slice(-60),
      })
    failed(error)
  }
})()
