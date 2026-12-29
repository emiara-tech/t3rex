import { button, el, icon } from './icons.js'
import { onReturn } from './keyboard.js'

const install = 'curl -fsSL https://t3.codes/install.sh | sh'
const status = {
  ready: 'Ready',
  disabled: 'Disabled',
  signin: 'Sign in',
  missing: 'Install',
  empty: 'No models',
  unavailable: 'Unavailable',
}
const guides = {
  codex: ['Codex', 'codex login'],
  claudeAgent: ['Claude Code', 'claude auth login'],
  vibe: ['Mistral Vibe', 'vibe'],
}

function action(text, run, style = 'setup-link', id = '') {
  const button = el('button', style, text)
  if (id) button.id = id
  button.onclick = run
  return button
}
function text(value) {
  return el('p', 'setup-copy', value)
}
function details(label, ...children) {
  const box = el('details')
  box.append(el('summary', '', label), ...children)
  return box
}
function field(label, input, control = input) {
  const row = el('div', 'setup-field')
  const caption = el('label', '', label)
  caption.htmlFor = control.id
  row.append(caption, input)
  if (control.tagName === 'SELECT') row.append(icon('down'))
  return row
}
function input(id, value, changed) {
  const control = el('input', 'form-input')
  control.id = id
  control.value = value
  control.spellcheck = false
  control.autocomplete = 'off'
  control.oninput = () => changed(control.value)
  return control
}

export function onboarding({ dialogs, uid, native, send, context, pick, focus, toast, label }) {
  // Keep the form in memory across Back, a native folder picker and a trip
  // to a private shell. Never put the first prompt in a diagnostic request.
  let flow, panel, body, footer, warning, pending, picking, timer
  let tipPane
  const bar = el('aside', 'setup-bar')
  const tip = el('aside', 'project-tip')
  tip.hidden = bar.hidden = true
  document.getElementById('desk').before(bar, tip)

  function open({ project = false, source } = {}) {
    if (flow?.away) return resume()
    const { session, home, remote, active, book } = context()
    const current = book?.panes[active]
    const shell =
      current?.kind === 'shell' && !current.opener && current.agents !== 'hidden' ? current : undefined
    flow = {
      source,
      origin: active,
      shell,
      agent: source && book.panes[source]?.preferences?.selection,
      home,
      remote,
      page: project ? 2 : 0,
      fresh: project || !session || current?.agents === 'hidden',
      folder: label(shell?.folder || session?.root),
      parent: home ? '~' : '',
      name: '',
      draft: '',
      shellOnly: project,
    }
    bar.hidden = true
    show()
    check('inspect')
  }

  function show() {
    const view = dialogs.show('Set up T3Rex', 'setup-panel setup-wizard')
    panel = view.panel
    const head = panel.querySelector('.panel-head')
    if (flow.remote) head.querySelector('h2').append(el('span', 'host-name', ' · SSH ' + flow.remote))
    body = el('div', 'setup-body')
    warning = el('div', 'setup-warning')
    warning.setAttribute('role', 'alert')
    footer = el('div', 'setup-footer')
    panel.append(body, warning, footer)
    renderSteps()
    view.promise.then(() => {
      if (panel !== view.panel) return
      clearTimeout(timer)
      pending = picking = panel = undefined
      if (!flow.away) {
        flow = undefined
        bar.hidden = true
      }
    })
  }

  function request(op, data, done) {
    if (pending || !panel?.isConnected) return
    const ticket = uid()
    pending = { ticket, done }
    panel.setAttribute('aria-busy', 'true')
    body.inert = footer.inert = true
    if (!send({ op, ticket, ...data })) {
      receive({ ticket, message: 'Could not send the request. Check the connection and draft size.' })
      return
    }
    // An older SSH helper can ignore operations introduced by a newer app.
    timer = setTimeout(
      () =>
        receive({
          ticket,
          message: flow.remote
            ? 'No reply. Check your connection and install the same T3Rex version on both hosts.'
            : 'No reply from the workspace. Check the folder and try again.',
        }),
      65000,
    )
  }

  function receive(event) {
    if (!panel?.isConnected || !pending || pending.ticket !== event.ticket) return
    const { done } = pending
    clearTimeout(timer)
    body.inert = footer.inert = false
    panel.removeAttribute('aria-busy')
    pending = undefined
    done(event)
  }

  function check(check) {
    if (pending) return
    warning.textContent = ''
    const progressText = {
      inspect: 'Checking your tools…',
      connect: 'Reading providers from T3 Code…',
      start: 'Starting T3 Code on this host…',
      refresh: 'Checking providers…',
    }[check]
    const progress = el('p', 'setup-progress', progressText)
    progress.setAttribute('role', 'status')
    body.replaceChildren(progress)
    footer.replaceChildren()
    const pane = flow.source || (!flow.fresh ? flow.shell?.id : undefined)
    request('setup', { check, pane }, ({ report, message }) => {
      if (!report) {
        body.replaceChildren(text(message || 'Cannot check setup.'))
        footer.append(action('Try again', () => check('inspect'), 'secondary'))
        return
      }
      if (flow.shell && report.folder && !flow.source) {
        if (flow.folder === label(flow.shell.folder)) flow.folder = label(report.folder)
      }
      flow.report = report
      flow.git ??= !!report.git
      if (report.state === 'connected') flow.page = 1
      else if (flow.page !== 2) flow.page = 0
      render()
    })
  }

  function go(page) {
    flow.page = page
    render()
  }

  function renderSteps() {
    const { page, source } = flow
    const steps = el('ol', 'setup-steps')
    steps.ariaLabel = 'Setup progress'
    const names = source ? ['Tools', 'Provider'] : ['Tools', 'Provider', 'Project']
    for (const [i, name] of names.entries()) {
      const step = el('li')
      if (i === page) step.setAttribute('aria-current', 'step')
      const complete = i < page && !flow.shellOnly
      const number = el('span', complete ? 'complete' : '', String(i + 1))
      if (complete) number.replaceChildren(icon('check'))
      step.append(number, name)
      steps.append(step)
    }
    panel.querySelector('.setup-steps')?.remove()
    body.before(steps)
  }

  function render() {
    const { page } = flow
    body.replaceChildren()
    body.scrollTop = 0
    warning.textContent = ''
    footer.replaceChildren()
    renderSteps()
    if (page === 0) tools()
    if (page === 1) providers()
    if (page === 2) project()
    if (!panel.contains(document.activeElement) || document.activeElement === panel) {
      const target =
        body.querySelector('input:not([type=checkbox]),select') ||
        body.querySelector('.setup-actions button') ||
        footer.querySelector('.primary:enabled')
      target?.focus({ preventScroll: true })
    }
  }

  function external(title, url) {
    const link = action(flow.remote ? 'Copy link · ' + title : title, (e) => {
      if (!e.isTrusted) return
      if (flow.remote) {
        native('copy:' + url)
        link.textContent = 'Copied'
      } else send({ op: 'browse', url })
    })
    link.append(icon(flow.remote ? 'copy' : 'external'))
    link.title = url
    return link
  }

  function shellOnly() {
    if (!flow.source)
      footer.append(
        action(
          'Use shell only',
          () => {
            flow.shellOnly = true
            go(2)
          },
          'setup-link',
          'setup-skip',
        ),
      )
  }

  function tools() {
    const { report: r, remote } = flow
    const stopped = ['stopped', 'startFailed'].includes(r.state)
    const bad = ['adapter', 'invalid', 'failed', 'startFailed'].includes(r.state)
    const missing = r.node && !r.cli
    body.append(
      el(
        'h1',
        '',
        missing ? 'Install the T3 command' : bad ? 'Check your connection' : 'Check your tools',
      ),
    )
    const list = el('div', 'tool-list')
    function row(title, detail, good) {
      const line = el('div', good ? 'tool-ok' : 'tool-off')
      const short = label(detail)
      const value = el(
        'bdi',
        '',
        short.length > 44 && short.startsWith('/') ? '…/' + short.split('/').slice(-2).join('/') : short,
      )
      value.title = detail
      line.append(icon(good ? 'check' : 'minus'), el('strong', '', title), value)
      list.append(line)
    }
    row('Terminal', r.shell || 'No shell found', r.shell)
    row('Git', r.git || 'Optional for a new folder', r.git)
    row('T3Rex adapter', r.node ? 'Node ' + r.node : 'Unavailable', r.node)
    row('T3 command', r.cli || (r.node ? 'Not found' : 'Unchecked'), r.cli)
    if (r.node && r.cli)
      row(
        'T3 server',
        stopped
          ? 'Stopped'
          : bad
            ? 'Check connection'
            : (r.state === 'connected' ? 'Connected' : 'Running') + (r.version ? ' · ' + r.version : ''),
        !bad && !stopped,
      )
    const retry = action('Check again', () => check('inspect'), 'secondary', 'setup-recheck')
    shellOnly()
    footer.append(el('span', 'setup-space'))
    if (r.message || r.state === 'invalid') {
      body.append(
        text(
          r.message ||
            'T3Rex needs a local T3 server on a loopback address. Check T3 Code on this host before reconnecting.',
        ),
      )
      footer.append(retry)
    } else if (!r.cli) {
      body.append(
        text(
          r.override
            ? 'T3REX_CLI does not point to an executable. Set it to the full path of t3 and reopen T3Rex.'
            : 'To use an agent, install the T3 CLI. If you have T3 Code, open Settings → About → t3 command. Then check again.',
        ),
      )
      const links = el('div', 'setup-actions')
      if (!r.override && r.commands?.curl)
        links.append(action('Review installer in shell', () => privateShell(install)))
      links.append(external('Download T3 Code', 'https://t3.codes/download'))
      body.append(links)
      retry.className = 'primary'
      footer.append(retry)
    } else {
      body.append(
        text(
          r.state === 'startFailed'
            ? 'T3 could not start. Try t3 serve --host 127.0.0.1 in a terminal, then check again.'
            : r.state === 'failed'
              ? 'T3 did not answer. Check that the CLI and server are compatible, then reconnect.'
              : stopped
                ? 'Start T3 Code on ' +
                  (remote || 'this computer') +
                  ' to read available providers. It runs locally and can stay running after you close T3Rex.'
                : 'Check available providers with temporary read access. This won’t register a folder or start a conversation.',
        ),
      )
      if (bad || !r.git) footer.append(retry)
      footer.append(
        action(
          stopped ? 'Start local server' : 'Connect to T3',
          () => check(stopped ? 'start' : 'connect'),
          'primary',
          'setup-connect',
        ),
      )
    }
    const checks = details('Tool details', list)
    checks.open = innerHeight > 510
    body.append(checks)
    if (!r.git)
      body.append(
        details(
          'Install Git',
          text(
            'Git is needed to initialize a repository or use a Git checkout. Install it on the workspace host, then reopen setup.',
          ),
          external('Git downloads', 'https://git-scm.com/downloads'),
        ),
      )
  }

  function providers() {
    const { report, source } = flow
    const ready = report.providers.filter((p) => p.status === 'ready')
    const unavailable = report.providers.filter((p) => p.status !== 'ready')
    const current = source && context().book.panes[source]
    const thread = current?.thread
    body.append(el('h1', '', thread ? 'Check your provider' : 'Choose a provider'))
    const next = action(
      source ? (thread ? 'Return to conversation' : 'Use in draft') : 'Continue',
      () => {
        if (source) {
          const { tiles, book, activate } = context()
          const tile = tiles.get(source)
          if (!tile || book.panes[source]?.thread !== thread) {
            warning.textContent = 'The conversation changed. Close setup and try again.'
            return
          }
          if (!thread && flow.agent) tile.view.selectModel(flow.agent)
          send({ op: 'action', id: source, data: { kind: 'retry' } })
          dialogs.close()
          activate(source)
        } else {
          flow.shellOnly = false
          go(2)
        }
      },
      'primary',
      'setup-next',
    )
    next.disabled = !ready.length && !thread
    if (ready.length && !thread) {
      const provider = el('select', 'form-input')
      provider.id = 'setup-provider'
      const model = el('select', 'form-input')
      model.id = 'setup-model'
      const mode = text('')
      for (const p of ready) provider.add(new Option(p.name, p.id))
      const initial = flow.agent || report.preferred
      const prior = ready.find((p) => p.id === initial.instanceId)
      if (prior) provider.value = initial.instanceId
      else if (flow.agent) {
        provider.prepend(new Option('Select another provider', '', true, true))
        warning.textContent = 'Your previous provider is unavailable. Choose another or check again.'
      }
      model.onchange = () => {
        if (model.value) warning.textContent = ''
        flow.agent = { instanceId: provider.value, model: model.value }
        next.disabled = !model.value
      }
      provider.onchange = () => {
        const p = ready.find((p) => p.id === provider.value)
        model.disabled = !p
        next.disabled = !p
        mode.textContent = ''
        if (!p) return model.replaceChildren()
        mode.textContent = p.askFirst
          ? 'Your draft starts with Ask first. Review permissions in the composer before you send.'
          : 'This provider doesn’t offer Ask first. Choose permissions in the composer before sending.'
        model.replaceChildren(...p.models.map((m) => new Option(m.name || m.slug, m.slug)))
        const preferred = p.id === initial.instanceId ? initial.model : p.preferred
        if (p.models.some((m) => m.slug === preferred)) model.value = preferred
        else if (p === prior && flow.agent) {
          model.prepend(new Option('Select another model', '', true, true))
          warning.textContent = 'Your previous model is unavailable. Choose another or check again.'
          next.disabled = true
          return
        }
        model.onchange()
      }
      provider.onchange()
      body.append(field('Provider', provider), field('Model', model), mode)
    } else if (thread) {
      body.append(text('Your thread keeps its current model and permissions.'))
      for (const p of ready) body.append(text(p.name + ' · Ready'))
    } else {
      body.append(
        text(
          'One ready provider is enough. Install or sign in through T3 Code, then check again. Keep passwords and codes out of your draft.',
        ),
      )
    }
    const links = el('div', 'setup-actions')
    if (!flow.remote) links.append(external('Provider settings', report.settingsUrl))
    else body.append(text('In T3 Code, select ' + flow.remote + ' under Settings → Providers.'))
    links.append(action('Check again', () => check('refresh'), 'setup-link', 'setup-refresh'))
    body.append(links)
    const help = details('Connect another provider')
    if (!ready.length) {
      help.open = true
      help.querySelector('summary').textContent = 'Connect a provider'
    }
    for (const [driver, [name, command]] of Object.entries(guides)) {
      const entry = report.providers.find(
        (p) =>
          p.driver === driver ||
          (driver === 'vibe' && p.driver === 'acpRegistry' && /vibe/i.test(p.name)),
      )
      const row = el('div', 'provider-row')
      const state = entry?.status
      const nextStep = {
        disabled: 'Enable in T3 Code',
        missing: 'Install in T3 Code',
        signin: 'Sign in through T3 Code',
      }
      row.append(
        el('strong', '', name),
        el('span', '', nextStep[state] || status[state] || 'Add in T3 Code'),
      )
      if (state === 'signin' && report.commands?.[command.split(' ')[0]])
        row.append(action('Sign in via shell', () => privateShell(command)))
      help.append(row)
    }
    help.append(
      text(
        'In Settings → Providers, install or enable Codex or Claude Code, then sign in. For Mistral Vibe, choose Add provider → More agents, or add the local command vibe-acp.',
      ),
      external('Set up Mistral Vibe', 'https://docs.mistral.ai/vibe/code/cli'),
    )
    // The CLI found from a desktop launch may be different from the one on
    // the login shell's PATH. Only stage plain, quoted local file names.
    if (!flow.remote && /^\/[\w./ +@-]+$/.test(report.cli))
      help.append(
        action('Browser asks for a pairing code?', () => privateShell("'" + report.cli + "' pair")),
      )
    body.append(help)
    const other = unavailable.filter(
      (p) =>
        !['codex', 'claudeAgent'].includes(p.driver) &&
        !(p.driver === 'acpRegistry' && /vibe/i.test(p.name)),
    )
    if (other.length)
      body.append(
        details(
          'Other providers in T3 Code',
          ...other.map((p) => text(p.name + ' · ' + status[p.status])),
        ),
      )
    body.append(
      details(
        'Let agents work in this window · optional',
        text(
          'Window sharing lets agents read visible project panes and run commands in shells they open with your permissions. What they read can go to their provider. Unsent drafts and hidden panes stay private.',
        ),
        text(
          't3rex connect updates the T3Rex entry for installed Codex, Claude Code and Vibe clients. Undo with t3rex disconnect.',
        ),
        action('Review t3rex connect', () => privateShell('t3rex connect')),
      ),
    )
    footer.append(
      action('Back', () => go(0), 'secondary'),
      el('span', 'setup-space'),
    )
    shellOnly()
    footer.append(next)
  }

  function project() {
    const { fresh, shellOnly, agent, report, shell } = flow
    const type = el('div', 'setup-kind')
    for (const [create, label] of [
      [true, 'New folder'],
      [false, 'Existing folder'],
    ]) {
      const change = action(
        label,
        () => {
          flow.fresh = create
          render()
        },
        '',
        create ? 'setup-new' : 'setup-existing',
      )
      change.setAttribute('aria-pressed', String(fresh === create))
      type.append(change)
    }
    body.append(el('h1', '', 'Start a project'), type)
    const submit = action('', create, 'primary', 'setup-open')
    const entry = fresh ? 'parent' : 'folder'
    const name = input('setup-name', flow.name, (value) => {
      flow.name = value
      update()
    })
    name.placeholder = 'my-project'
    name.maxLength = 255
    const location = input('setup-path', flow[entry], (value) => {
      flow[entry] = value
      update()
    })
    location.placeholder = flow.home ? flow.home + '/Projects' : '/path/to/folder'
    const path = el('div', 'setup-path')
    path.append(location)
    if (!flow.remote) {
      path.append(
        action(
          'Browse…',
          () => {
            picking = (value) => {
              if (!location.isConnected) return
              location.value = value
              location.oninput()
              location.focus()
            }
            pick()
          },
          'secondary',
          'setup-browse',
        ),
      )
    }
    const preview = el('div', 'setup-preview')
    if (fresh) body.append(field('Project name', name))
    location.setAttribute('aria-label', fresh ? 'Create in' : 'Project folder')
    body.append(field(fresh ? 'Create in' : 'Project folder', path, location))
    const git = el('input')
    git.id = 'setup-git'
    git.type = 'checkbox'
    git.disabled = !report.git
    git.checked = !!report.git && flow.git
    git.onchange = () => {
      flow.git = git.checked
      update()
    }
    if (fresh) {
      const option = el('label', 'setup-git')
      option.append(
        git,
        report.git ? 'Initialize Git in the new folder' : 'Install Git to initialize a repository',
      )
      body.append(option)
    }

    if (shellOnly) {
      body.append(
        text('Start with a terminal. You can add an agent later.'),
        action('Add an agent now', () => go(report.state === 'connected' ? 1 : 0)),
      )
    } else {
      const draft = el('textarea', 'form-input')
      draft.id = 'setup-draft'
      draft.value = flow.draft
      draft.maxLength = 512 * 1024
      draft.rows = 2
      draft.placeholder = 'What would you like to build?'
      draft.oninput = () => (flow.draft = draft.value)
      body.append(
        field('First message · optional', draft),
        text(
          'Opens an unsent draft with ' +
            agent.model +
            '. Review the folder and add it to T3 if needed. Only Send starts the conversation.',
        ),
      )
    }
    function folder() {
      const path = flow[entry]
      if (flow.home && (path === '~' || path.startsWith('~/'))) return flow.home + path.slice(1)
      return path
    }
    function attach() {
      return !fresh && !shellOnly && shell?.folder === folder()
    }
    function update() {
      const dir = folder()
      const invalid =
        fresh &&
        (!flow.name.trim() ||
          flow.name.trim() !== flow.name ||
          ['.', '..', '.git'].includes(flow.name.toLowerCase()) ||
          /[\\/]/.test(flow.name))
      const absolute = dir.startsWith('/')
      submit.disabled = invalid || !absolute
      submit.textContent = fresh ? 'Create & open' : attach() ? 'Add agent' : 'Open project'
      warning.textContent = ''
      const target = fresh ? dir.replace(/\/+$/, '') + '/' + flow.name : dir
      const hint =
        invalid && flow.name
          ? 'Use a single folder name with no leading or trailing spaces.'
          : dir && !absolute
            ? 'Use a full path or start with ~/.'
            : ''
      preview.classList.toggle('invalid', !!hint)
      preview.title = !hint && !submit.disabled ? target : ''
      preview.replaceChildren()
      if (hint) preview.textContent = hint
      else if (!submit.disabled) {
        const summary = [
          fresh && git.checked ? 'New Git repo' : '',
          shellOnly ? 'Shell' : attach() ? 'Draft in this workspace' : 'Shell + draft',
        ].filter(Boolean)
        preview.append(el('span', '', summary.join(' · ')), el('bdi', '', label(target)))
      }
    }
    function create() {
      if (pending || submit.disabled) return
      const project = {
        folder: folder(),
        ...(fresh ? { name: flow.name, git: git.checked } : {}),
        ...(!shellOnly ? { agent, draft: flow.draft, shell: attach() ? shell.id : undefined } : {}),
      }
      warning.textContent = ''
      submit.disabled = true
      submit.textContent = 'Opening…'
      request('project', { project }, ({ message, id, exists }) => {
        if (message) {
          update()
          warning.textContent = message
          if (fresh && exists)
            warning.append(
              action('Open existing folder instead', () => {
                flow.folder = label(folder().replace(/\/+$/, '') + '/' + flow.name)
                flow.fresh = false
                render()
              }),
            )
          return
        }
        dialogs.close()
        handoff(id)
        focus()
      })
    }
    for (const field of [name, location])
      onReturn(field, (e) => {
        e.preventDefault()
        if (!e.repeat && !submit.disabled) submit.focus()
      })
    preview.setAttribute('aria-live', 'polite')
    footer.append(
      preview,
      action('Back', () => go(shellOnly ? 0 : 1), 'secondary'),
      el('span', 'setup-space'),
      submit,
    )
    update()
  }

  function resume() {
    bar.hidden = true
    flow.away = false
    const { tiles, activate } = context()
    if (tiles.has(flow.origin)) activate(flow.origin)
    show()
    check(flow.page === 1 ? 'refresh' : 'inspect')
  }

  function privateShell(command) {
    const { book, activate } = context()
    function visit(id) {
      flow.privateId = id
      flow.away = true
      dialogs.close(null, false)
      activate(id)
      bar.replaceChildren()
      const line = el('code', '', command)
      const stage = action(
        'Place at prompt',
        (e) => {
          const { book, tiles, active } = context()
          const tile = tiles.get(id)
          if (
            !e.isTrusted ||
            !tile ||
            active !== id ||
            book.panes[id].agents !== 'hidden' ||
            !tile.view.live
          )
            return toast('Select the private setup shell and wait for its prompt.')
          tile.view.paste(command)
          stage.disabled = true
          stage.textContent = 'Enter to run'
          tile.view.focus()
        },
        'secondary',
      )
      bar.append(line, stage, action('Back to setup', resume, 'primary', 'setup-resume'))
      bar.hidden = false
      focus()
    }
    if (
      book.panes[flow.privateId]?.agents === 'hidden' &&
      !book.closed.some((p) => p.pane === flow.privateId)
    ) {
      visit(flow.privateId)
    } else {
      request('privateShell', {}, ({ id, message }) => {
        if (message) warning.textContent = message
        else visit(id)
      })
    }
  }

  function dismiss() {
    tipPane = undefined
    tip.hidden = true
    focus()
  }

  function handoff(id) {
    const { book, session } = context()
    if (!session || !book.panes[id]) return
    tipPane = id
    const shell = book.panes[id].kind === 'shell'
    const here = session.tabs.find((t) => t.id === session.active)
    const message = shell
      ? 'Shell ready'
      : here.tree.type === 'pane'
        ? 'Shell and draft in separate tabs'
        : 'Shell and draft ready'
    tip.replaceChildren(icon('check'), el('span', '', message))
    if (shell) tip.append(action('Set up an agent', () => open()))
    tip.append(action('Work together', together), button('close', 'Dismiss project tip', dismiss))
    tip.hidden = false
  }

  function together() {
    const { panel } = dialogs.show('Work together', 'setup-panel')
    const content = el('div', 'setup-body')
    content.append(
      text(
        'Select text in a shell and press Ctrl+B, then A to add it to an agent draft. Or try this in the shell.',
      ),
      el('code', 'handoff-example', 'agent --here "Help me plan my first step"'),
      text('Review the folder, model and permissions. Your draft stays private until you choose Send.'),
      text(
        'Sharing is optional. Agents can read panes in this project and run commands with your permissions in shells they open. What they read may go to their provider.',
      ),
      text(
        'To opt in, open Commands → Connect agents to this window. Use a pane’s menu to hide it or press Ctrl+B, then . to pause all agents. Run t3rex disconnect to undo sharing.',
      ),
      text(
        'Both you and an agent can check setup. Run t3rex doctor in the shell or ask a connected agent to use doctor.',
      ),
    )
    const footer = el('div', 'setup-footer')
    footer.append(
      action('Set up T3Rex', () => open()),
      el('span', 'setup-space'),
      action(
        'Got it',
        () => {
          dialogs.close()
          dismiss()
        },
        'primary',
      ),
    )
    panel.append(content, footer)
  }

  return {
    open,
    together,
    sync() {
      const { active, book } = context()
      if (tipPane !== active || book.panes[tipPane]?.thread) tipPane = undefined
      tip.hidden = !tipPane || !bar.hidden
    },
    receive,
    picked(value) {
      picking?.(value)
      picking = undefined
    },
  }
}
