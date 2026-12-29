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
  const blockedRequests = []
  document.addEventListener('securitypolicyviolation', (e) => {
    if (/^https?:/i.test(e.blockedURI)) blockedRequests.push(e.violatedDirective)
  })
  async function until(label, check, timeout = 16000) {
    const end = Date.now() + timeout
    do {
      if (check()) return
      if (!mac) {
        await wait(45)
        continue
      }
      // Background WebKit throttles timers. Wake on UI changes as well.
      await new Promise((resolve) => {
        const wake = () => {
          observer.disconnect()
          clearTimeout(timer)
          resolve()
        }
        const observer = new MutationObserver(wake)
        const options = { subtree: true, childList: true, attributes: true, characterData: true }
        observer.observe(document, options)
        const root = agent()
        if (root) observer.observe(root, options)
        const timer = setTimeout(wake, 45)
      })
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
  const terminalRow = (word) =>
    Array.from(tile('shell').querySelectorAll('.xterm-rows > div')).find((row) =>
      row.textContent.includes(word),
    )
  async function terminal() {
    await until('composed characters in shell', () => terminalRow('composition=λé🌱λ'))
    report('terminal-compose')
    for (const name of ['raw-ready', 'raw-keys', 'raw-smaller', 'sgr-ready', 'binary-ready']) {
      await until(name, () => terminalRow(name))
      report(name, point(tile('shell').querySelector('.xterm-screen')))
    }
    await until('normal screen', () => terminalRow('raw-finished') && terminalRow('composition=λé🌱λ'))
    report('raw-finished')
    const preview = () => document.querySelector('.paste-preview')?.textContent
    await until('clipboard review', () => preview()?.includes('never') && preview().includes('↵'))
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    const cancel = document.querySelector('.panel-foot .secondary')
    const button = point(cancel)
    if (document.elementFromPoint(button.left + 6, button.top + 6) !== cancel)
      throw Error('Paste preview controls are obscured')
    report('confirm')
    await until('paste dismissal', () => !preview())
    report('cancelled')
    await until('confirmed paste', () => preview()?.includes('rows'))
    report('paste', point(document.querySelector('.panel-foot .primary')))
    await until(
      'readline bracketed paste',
      () => terminalRow('$HOME/rows') && document.activeElement.closest('.xterm'),
    )
    report('bracket')
    await until(
      'tail of long output',
      () => terminalRow('Selected λ漢字 🌱') && terminalRow('scroll-row-31000'),
    )
    report('scrollback')
    await until('search input', () => document.activeElement.matches('.term-find input'))
    report('find')
    await until('scrollback match', () => terminalRow('scroll-row-29876'))
    report('found')
    await until(
      'restored prompt',
      () => terminalRow('Selected λ漢字 🌱') && document.activeElement.closest('.xterm'),
    )
    report('prompt')
  }
  async function manipulate(agentPane) {
    const shell = tile('shell')
    const rows = shell.querySelector('.xterm-rows')
    const original = point(shell)
    report('divider', point(document.querySelector('.divider')))
    await until('wider terminal', () => point(shell).width > original.width + 70)
    report('resized', point(agentPane.querySelector('.tile-head')))
    const target = point(shell)
    report('edge', { ...target, top: target.top + target.height - 40, height: 1 })
    await until('vertical split', () => point(agentPane).top > point(shell).top + 80)
    report('moved')
    await until(
      'agent in a separate tab',
      () =>
        !tile('shell') &&
        tile('agent') === agentPane &&
        document.querySelectorAll('[role="tab"]').length === 2,
    )
    report('lifted')
    await until(
      'attached again',
      () =>
        tile('shell') === shell &&
        point(agentPane).left > point(shell).left + 80 &&
        terminalRow('Selected λ漢字 🌱'),
    )
    if (rows !== shell.querySelector('.xterm-rows')) throw Error('Remounted terminal after move')
    report('joined', point(terminalRow('Selected λ漢字 🌱')))
    await until(
      'terminal selection',
      () => shell.classList.contains('active') && shell.querySelector('.selected-text'),
    )
    report('highlighted')
    await until(
      'appended selection',
      () =>
        find('#prompt').value.trimEnd().endsWith('Selected λ漢字 🌱') &&
        agentPane.classList.contains('active'),
    )
    if (!find('#prompt').value.includes('+piped-context')) throw Error('Selection replaced the draft')
    report('context')
  }
  try {
    await until('workspace layout', () => tile('shell'))
    if (!mac && agent()) {
      const replay = () =>
        [...document.querySelectorAll('.tile[data-kind="shell"]')].find((el) =>
          el.querySelector('.xterm-rows')?.textContent.includes('scroll-row-31000'),
        )
      await until(
        'restored conversation and terminal after WebKit exit',
        () =>
          replay() &&
          find('#rows')?.textContent.includes('hidden turn') &&
          find('#prompt')?.value === 'Saved, unsent ✓' &&
          !find('#send').disabled,
      )
      report('web-restored', point(replay().querySelector('.xterm-screen')))
      await until('shell after renderer restart', () =>
        replay()?.querySelector('.xterm-rows')?.textContent.includes('renderer=alive'),
      )
      report('web-input')
      const shell = replay()
      const label = () => shell.querySelector('.by').textContent
      const note = (kind) => shell.querySelector('.note' + kind)
      await until(
        'command from an agent at the prompt',
        () =>
          label().endsWith('suggests a command') &&
          note('.hint')?.textContent.startsWith('Return runs this command') &&
          !note(':not(.hint)'),
      )
      report('suggested')
      await until('question from an agent', () => note(':not(.hint)') && !note('.hint') && !label())
      const card = note(':not(.hint)')
      // xterm paints the decoration on a separate frame from the note.
      await until('a question beside its highlighted text', () => {
        const marks = shell.querySelectorAll('.xterm-decoration-container > *')
        if (marks.length !== 1) return false
        const text = marks[0].getBoundingClientRect()
        const question = card.getBoundingClientRect()
        return text.width > 0 && question.left >= text.right && question.top <= text.bottom
      })
      const marked = [...shell.querySelectorAll('.xterm-decoration-container > *')]
      if (card.contains(document.activeElement)) throw Error('A question took the keyboard')
      report('asked')
      await until(
        'answered question',
        () => !note('') && !marked[0].isConnected && shell.contains(document.activeElement),
      )
      report('answered')
      return
    }
    await until('rendered terminal', () =>
      tile('shell')?.querySelector('.xterm-rows')?.textContent.includes('shell-ready'),
    )
    report('terminal')
    if (!mac) await terminal()
    await until(
      'agent draft',
      () => find('#prompt')?.value.includes('Review this output') && !find('#send').disabled,
    )
    if (!find('#model').value.includes('acpRegistry_rexfixture')) throw Error('Unexpected provider')
    if (!find('#prompt').value.includes('+piped-context')) throw Error('Missing Git patch')
    await until('provider controls', () => !find('#effort').hidden)
    if (!find('#setup').hidden || !find('#timeline').hidden || !find('#send').offsetWidth)
      throw Error('Registered draft must show the composer without project setup or a transcript')
    const titleBar = point(tile('agent').querySelector('.tile-head'))
    const historyButton = point(find('#recent'))
    if (historyButton.top < titleBar.top || historyButton.top >= titleBar.top + titleBar.height)
      throw Error('Thread history is outside the pane title bar')
    find('#prompt').dispatchEvent(
      new KeyboardEvent(mac ? 'keydown' : 'keypress', {
        key: 'Enter',
        charCode: 13,
        repeat: true,
        cancelable: true,
      }),
    )
    if (find('#send').disabled) throw Error('A held key submitted the draft')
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
    if (!mac) await manipulate(pane)
    prefix('d')
    const projectRow = () =>
      [...document.querySelectorAll('[aria-label="T3 projects"] .choice')].find(
        (el) => el.textContent.includes('Test Project') && el.textContent.includes('105 conversations'),
      )
    await until('T3 project picker', projectRow)
    if (projectRow().textContent.includes('History sample')) throw Error('Picker leaked thread content')
    projectRow().click()
    await until('existing session from T3', () => !document.querySelector('.panel') && agent() === root)
    if (!find('#prompt').value.includes('+piped-context'))
      throw Error('Opening the project replaced the draft')
    report('project-picker')
    report('draft')
    if (!mac) {
      const rows = () => tile('shell').querySelectorAll('.xterm-rows > div').length
      const promptSize = () => parseFloat(getComputedStyle(find('#prompt')).fontSize)
      const originalRows = rows()
      const originalSize = promptSize()
      await until(
        'larger shell and chat text',
        () => rows() < originalRows && promptSize() === originalSize + 3,
      )
      report('larger')
      await until('smaller text', () => promptSize() === originalSize + 2)
      report('smaller')
      await until('default text', () => promptSize() === originalSize && rows() === originalRows)
      if (agent() !== root || !find('#prompt').value.includes('+piped-context'))
        throw Error('Resizing the text replaced the pane or its draft')
      report('default-text')
    }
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
    if (!find('#empty').hidden || !find('#suggestions').hidden || !find('#scroll').clientHeight)
      throw Error('The conversation must replace the draft introduction and recent threads')
    await until('long update', () => find('article.answer')?.textContent.includes('Update 16'))
    const log = find('#scroll')
    await until(
      'follow reply with the composer focused',
      () =>
        log.scrollHeight > log.clientHeight && log.scrollHeight - log.clientHeight - log.scrollTop < 3,
    )
    report('following')
    if (!find('article.user .patch code')?.textContent.includes('\n+piped-context'))
      throw Error('Piped patch lost its original formatting')
    if (!mac && !find('article.user .patch + div')?.textContent.includes('Selected λ漢字 🌱'))
      throw Error('Selection hidden inside a folded diff')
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
    const reply = find('article.answer')
    await until('rejected local images', () =>
      ['Outside', 'Symlink', 'Vector'].every((label) => {
        const img = reply.querySelector('img[alt="' + label + '"]')
        return img && !img.hasAttribute('src') && img.title.includes('unavailable')
      }),
    )
    if (window.renderedUnsafe || reply.querySelector('script, iframe, object, [onerror], [onload]'))
      throw Error('Untrusted content escaped the Markdown sanitizer')
    if (blockedRequests.length || reply.querySelectorAll('[src]').length !== 1)
      throw Error('Markdown attempted to load an external resource ' + blockedRequests.join(', '))
    const urls = [...reply.querySelectorAll('[href]')].map((node) => node.getAttribute('href')).sort()
    if (urls.join(' ') !== 'https://example.invalid/read https://images.example.invalid/pixel.png')
      throw Error('Unexpected destinations in rendered links')
    report('sanitized')
    if (find('#prompt').value) throw Error('Acknowledged prompt remained in editor')
    if (find('#effort').value !== 'high') throw Error('Lost selected reasoning level')
    report('selection', point(find('#prompt')))
    if (!mac) await until('selected text copied', () => !selection.toString())
    selection.removeAllRanges()
    await until('complete response after selection', () => {
      const reply = find('article.answer')
      return (
        reply.querySelectorAll('strong').length === 1 &&
        reply.querySelector('img')?.naturalWidth &&
        reply.textContent.includes('Public link')
      )
    })
    await until('tracked checkpoint', () => !find('#diff').hidden && !find('#diff').disabled)
    find('#diff').click()
    await until('checkpoint diff', () =>
      document.querySelector('.full-diff .add')?.textContent.includes('+change during stream'),
    )
    if (!document.querySelector('.full-diff .del')?.textContent.includes('-piped-context'))
      throw Error('Wrong checkout diff baseline')
    report('changes')
    key('Escape')
    if (!mac) {
      input('Keep unsent ')
      report('ime-ready')
      await until('composed characters in draft', () => find('#prompt').value === 'Keep unsent λé🌱λ')
      if (find('#activity').textContent) throw Error('GTK composition submitted a turn')
      report('ime-committed')
      const edited = 'Keep unsent λé🌱λ and edit'
      await until('paste into the composer', () => find('#prompt').value === edited)
      report('pasted-text')
      await until('undo in the composer', () => find('#prompt').value === 'Keep unsent λé🌱λ')
      report('undone')
      await until('redo in the composer', () => find('#prompt').value === edited)
      if (!tile('shell') || find('#activity').textContent)
        throw Error('Editing the prompt triggered a workspace action')
      report('redone')
      prefix('t')
      await until('another composer', () => agent() && agent() !== root && find('#prompt'))
      find('#prompt').focus()
      // Native undo normally targets the last edited field in the document,
      // which can be the hidden prompt. No field has been edited in this tab.
      document.execCommand('undo')
      if (find('#prompt').value || root.querySelector('#prompt').value !== edited)
        throw Error('Native undo escaped its pane')
      report('new-composer')
      await until('paste in new pane', () => find('#prompt').value === ' and edit')
      report('second-paste')
      await until(
        'undo saved in new pane',
        () => !find('#prompt').value && find('#prompt').getAttribute('aria-busy') === 'false',
      )
      prefix('x')
      await until('original composer', () => agent() === root)
      if (find('#prompt').value !== edited) throw Error('Undo escaped its pane')
      report('separate-edits')
    }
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
    const submit = async (text, action = 'send') => {
      input(text)
      await until(action + ' enabled', () => !find('#' + action).disabled)
      find('#' + action).click()
      await until(action + ' delivered', () => !find('#prompt').value)
    }
    const startTurn = async () => {
      const count = root.querySelectorAll('article.answer').length
      await submit('hold-open')
      await until(
        'active turn',
        () =>
          !find('#stop').hidden &&
          !find('#stop').disabled &&
          root.querySelectorAll('article.answer').length > count,
      )
    }
    const queued = (text) =>
      [...root.querySelectorAll('#queue button')].find((b) => b.textContent === text && !b.disabled)
    const stop = async () => {
      await until('stop available', () => !find('#stop').hidden && !find('#stop').disabled)
      find('#stop').click()
      document.querySelector('.panel button.danger').click()
      await until('stopped', () => find('#stop').hidden)
    }
    await startTurn()
    await submit('edit this')
    await until('editable queue', () => queued('Edit'))
    queued('Edit').click()
    const queueEditor = document.querySelector('.panel textarea')
    if (queueEditor.value !== 'edit this') throw Error('Wrong queued message')
    report('editing')
    await until('another client changed the queue', () =>
      find('#queue').textContent.includes('revised elsewhere'),
    )
    queueEditor.value = 'discard the other change'
    document.querySelector('.panel button.primary').click()
    await until(
      'stale edit rejected',
      () => !find('#notice').hidden && find('#notice').textContent.includes('queued message changed'),
    )
    if (!find('#queue').textContent.includes('revised elsewhere'))
      throw Error('Stale edit overwrote newer text')
    queued('Edit').click()
    const revised = document.querySelector('.panel textarea')
    if (revised.value !== 'revised elsewhere') throw Error('Newer queued message lost')
    revised.value = 'updated in the queue'
    document.querySelector('.panel button.primary').click()
    await until(
      'queue updated',
      () => find('#queue').textContent.includes(revised.value) && queued('Cancel'),
    )
    queued('Cancel').click()
    await until('queue canceled', () => find('#queue').hidden)
    await submit('short-reply send now')
    await until('queue promotion', () => queued('Send now'))
    queued('Send now').click()
    document.querySelector('.panel button.primary').click()
    await until(
      'steered from queue',
      () =>
        find('#queue').hidden &&
        !find('#activity').textContent &&
        find('#rows').textContent.includes('short-reply send now'),
    )
    const userRows = () => [...root.querySelectorAll('article.user')].map((row) => row.textContent)
    if (
      userRows().filter((text) => text.includes('short-reply send now')).length !== 1 ||
      userRows().some((text) => text.includes('updated in the queue'))
    )
      throw Error('Canceled or duplicate queued message in transcript')
    report('promoted')
    await startTurn()
    await submit('short-reply resume this')
    await until('queued before interrupt', () => queued('Edit'))
    await stop()
    await until('queue paused', () => queued('Start'))
    queued('Start').click()
    await until(
      'started after stop',
      () =>
        find('#queue').hidden &&
        !find('#activity').textContent &&
        userRows().some((text) => text.includes('short-reply resume this')),
    )
    report('resumed')
    await startTurn()
    await submit('Exercise the fixture', 'delegate')
    await until('completed child', () => find('#tasks button')?.textContent.includes('completed'))
    find('#tasks button').click()
    await until(
      'child conversation',
      () => agent() !== root && find('article.answer strong')?.textContent === 'Both clients',
    )
    prefix('b')
    await until('parent conversation', () => agent() === root)
    if (!find('#stop').hidden) await stop()
    await until('settled parent', () => !find('#activity').textContent)
    report('delegated')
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
    find('#scroll').scrollTop = 0
    await until('latest control while reading history', () => !find('#latest').hidden)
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
      if (driver === 'codex') {
        await submit('fixture-question')
        await until(
          'two provider questions',
          () => agent().querySelectorAll('#review fieldset').length === 2,
        )
        const questioning = agent()
        // A busy machine draws late. That must not move the keyboard after a jump to a question.
        const { requestAnimationFrame: draw, cancelAnimationFrame: cancel } = window
        window.requestAnimationFrame = (then) => -setTimeout(() => draw(then), 400)
        window.cancelAnimationFrame = (id) => (id < 0 ? clearTimeout(-id) : cancel(id))
        prefix('b')
        await until(
          'question in a background tab',
          () =>
            agent() === root &&
            !document.getElementById('requests').hidden &&
            document.querySelector('.tab[aria-selected="false"] .tab-activity[data-state="request"]')
              ?.textContent === 'Question',
        )
        report('hidden-question')
        if (mac) prefix('i')
        await until(
          'focus the unanswered card',
          () =>
            agent() === questioning &&
            questioning.activeElement === find('#review') &&
            document.getElementById('requests').hidden,
        )
        await wait(600)
        Object.assign(window, { requestAnimationFrame: draw, cancelAnimationFrame: cancel })
        if (questioning.activeElement !== find('#review')) throw Error('A late frame took the keyboard')
        if (find('#review input:checked')) throw Error('Navigating selected an answer')
        find('#review button').click()
        if (find('#notice').hidden || !find('#notice').textContent.includes('required questions'))
          throw Error('Incomplete answers were accepted')
        find('#review input[type="radio"]').click()
        const answer = find('#review fieldset:last-of-type input[type="text"]')
        answer.value = 'local only'
        answer.dispatchEvent(new Event('input'))
        find('#review button').click()
        await until(
          'answers delivered to Codex',
          () =>
            find('#review').hidden && find('#rows').textContent.includes('Fixture answers verified.'),
        )
        report('questions')
        const view = [...agent().querySelectorAll('#rows details')]
          .find((row) => row.querySelector('summary')?.textContent === 'show-fixture-output')
          ?.querySelector('.inspect')
        if (!view) throw Error('Long tool output was hidden')
        view.closest('details').open = true
        view.click()
        await until('long command output', () =>
          document.querySelector('.full-output')?.textContent.includes('complete ✓'),
        )
        const output = document.querySelector('.full-output')
        if (
          !output.textContent.includes('<img onerror="bad">') ||
          output.querySelector('img') ||
          !output.textContent.includes('show-fixture-output') ||
          !output.textContent.endsWith('Exit 0')
        )
          throw Error('Command output changed or was interpreted as markup')
        document.querySelector('.panel button[aria-pressed="false"]').click()
        if (!output.classList.contains('wrap')) throw Error('Line wrapping failed')
        if (!mac) {
          const copy = document.querySelector('.panel-foot button:last-child')
          report('copy-output', point(copy))
          await until('copy long command result', () => copy.textContent === 'Copied')
        }
        key('Escape')
        report('details')
        await until('background answer', () =>
          document.querySelector('.tab[aria-selected="false"] .tab-activity[data-state="done"]'),
        )
        if (agent() !== questioning) throw Error('A background reply stole focus')
        prefix('b')
        await until(
          'background reply read',
          () =>
            agent() === root &&
            find('#rows').textContent.includes('hidden turn') &&
            !document.querySelector('.tab[aria-selected="true"] .tab-activity[data-state="done"]'),
        )
        if (find('#scroll').scrollTop > 2 || find('#latest').hidden)
          throw Error('Background reply lost the reading position')
        find('#latest').click()
        await until('latest response', () => {
          const list = find('#scroll')
          return find('#latest').hidden && list.scrollHeight - list.clientHeight - list.scrollTop < 2
        })
        prefix('n')
        await until('return to provider tab', () => agent() === questioning)
        report('background')
      }
    }
    prefix('b')
    await until('previous tab', () => find('article.answer strong')?.textContent === 'Codex')
    prefix('b')
    await until('original tab', () => agent() === root && find('#prompt').value === 'Saved, unsent ✓')
    find('#fork').click()
    await until(
      'fork history',
      () => agent() !== root && find('#rows')?.textContent.includes('Permission response was allow.'),
    )
    if (find('#prompt').value) throw Error('Fork inherited an unsent draft')
    find('#recent').click()
    if (agent().activeElement !== find('#find')) throw Error('History did not focus search')
    find('#prompt').focus()
    if (!find('#history').hidden || find('#recent').getAttribute('aria-expanded') !== 'false')
      throw Error('History stayed open after moving focus to the composer')
    find('#recent').click()
    await until('first history page', () => find('#history-count').textContent.startsWith('1–40'))
    find('#next-page').click()
    await until('second history page', () => find('#history-count').textContent.startsWith('41–80'))
    find('#next-page').click()
    await until('oldest conversation', () => find('#matches').textContent.includes('History sample 000'))
    if (!find('#next-page').disabled) throw Error('No end to conversation history')
    find('#previous-page').click()
    await until('previous history page', () => find('#history-count').textContent.startsWith('41–80'))
    find('#find').value = 'SAMPLE 000'
    find('#find').dispatchEvent(new Event('input'))
    await until(
      'search beyond 100',
      () => find('#matches button span')?.textContent === 'History sample 000',
    )
    report('history-pages')
    find('#find').value = 'Queue review fixture'
    find('#find').dispatchEvent(new Event('input'))
    await until(
      'searchable original',
      () => find('#matches button span')?.textContent === 'Queue review fixture',
    )
    find('#matches button').click()
    await until(
      'resumed original',
      () => agent() === root && find('#prompt').value === 'Saved, unsent ✓',
    )
    report('history')
    const previousHeight = pane.style.height
    pane.style.height = '145px'
    if (!find('#scroll').clientHeight || !find('footer').clientHeight)
      throw Error('The minimum split height hid the transcript or composer')
    pane.style.height = previousHeight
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
