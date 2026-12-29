// This runs only in a copy of the native app with an isolated home and T3.
;(async () => {
  const observe = (name, detail) =>
    window.webkit.messageHandlers.studio.postMessage(JSON.stringify({ observation: { name, detail } }))
  const get = (id) => document.getElementById(id)
  const chat = (id) =>
    document
      .querySelector('.tile[data-kind="agent"]:not([hidden]) .surface')
      ?.shadowRoot?.getElementById(id)
  const fill = (id, value) => {
    const field = get(id)
    field.value = value
    field.dispatchEvent(new Event('input', { bubbles: true }))
  }
  async function wait(label, test) {
    const end = Date.now() + 20_000
    do {
      if (test()) return
      await new Promise((resolve) => setTimeout(resolve, 80))
    } while (Date.now() < end)
    throw Error('Missing ' + label + ' ' + (document.querySelector('.setup-warning')?.textContent || ''))
  }
  try {
    await wait('welcome', () => get('get-started')?.offsetWidth && !get('boot')?.offsetWidth)
    get('get-started').click()
    const wizard = document.querySelector('.setup-panel')
    const loadingHeight = wizard.offsetHeight
    await wait('missing T3', () => get('setup-recheck'))
    if (!wizard.isConnected || wizard.offsetHeight !== loadingHeight)
      throw Error('Setup dialog moved while checking tools')
    observe('missing')
    get('setup-skip').click()
    fill('setup-name', '../invalid')
    if (!get('setup-open').disabled) throw Error('Path traversal offered in setup')
    fill('setup-name', 'Test Project')
    get('setup-open').click()
    await wait('duplicate name', () =>
      document.querySelector('.setup-warning')?.textContent.includes('taken'),
    )
    fill('setup-name', 'First project')
    document.querySelector('.setup-footer .secondary').click()
    await wait('newly installed CLI', () => {
      if (get('setup-connect')) return true
      get('setup-recheck')?.click()
      return false
    })
    get('setup-connect').click()
    await wait('ready providers', () => get('setup-model'))
    if (get('setup-provider').value !== 'acpRegistry_rexfixture' || get('setup-model').value !== 'local')
      throw Error('Expected the isolated fixture model')
    get('setup-refresh').click()
    await wait('refreshed models', () => get('setup-model')?.value === 'local')
    get('setup-next').click()
    if (get('setup-name').value !== 'First project' || !get('setup-git').checked)
      throw Error('Lost project settings')
    fill('setup-draft', 'short-reply')
    get('setup-open').click()
    await wait(
      'registration',
      () => chat('register') && !chat('setup').hidden && !chat('register').disabled,
    )
    if (!chat('send').disabled || chat('prompt').value !== 'short-reply')
      throw Error('Expected a saved draft awaiting registration')
    chat('register').click()
    await wait('registered but unsent', () => !chat('send')?.disabled && chat('setup')?.hidden)
    if (chat('prompt').value !== 'short-reply') throw Error('Draft changed on registration')
    observe('registered')
    // Create a directory inside that checkout, without making it a nested
    // repository. The server still owns the parent. Joining the shell should
    // keep one terminal there and require review of the different root.
    const mac = navigator.platform.startsWith('Mac')
    window.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'p',
        ctrlKey: !mac,
        shiftKey: !mac,
        metaKey: mac,
        cancelable: true,
      }),
    )
    const newProject = () =>
      [...document.querySelectorAll('.choice')].find((n) => n.textContent.includes('New project'))
    await wait('New project in Commands', newProject)
    newProject().click()
    await wait('second folder', () => get('setup-name'))
    fill('setup-name', 'nested')
    fill('setup-path', '~/First project')
    get('setup-git').click()
    get('setup-open').click()
    const add = () =>
      [...document.querySelectorAll('.project-tip button')].find(
        (n) => n.textContent === 'Set up an agent',
      )
    await wait('shell handoff', add)
    add().click()
    await wait('connect from shell', () => get('setup-connect'))
    get('setup-connect').click()
    await wait('use provider in current folder', () => get('setup-model'))
    get('setup-next').click()
    if (get('setup-open').textContent !== 'Add agent')
      throw Error('Setup did not reuse the active shell')
    fill('setup-draft', 'check this folder')
    get('setup-open').click()
    await wait('different checkout', () => chat('use-checkout') && !chat('use-checkout').hidden)
    if (!chat('send').disabled || !chat('hint').textContent.includes('~/First project/nested'))
      throw Error('The agent could work in another folder without review')
    chat('use-checkout').click()
    await wait('confirmed but unsent', () => !chat('send').disabled)
    observe('nested')
  } catch (e) {
    observe('failure', String(e))
  }
})()
