import AppKit
import SwiftTerm
import WebKit

final class Shell: LocalProcessTerminalView {
  let events = ShellEvents()
  var folder: String
  var onExit: ((Shell) -> Void)?
  var onFocus: ((Shell) -> Void)?
  init(_ folder: String) {
    self.folder = folder
    super.init(frame: NSRect(x: 0, y: 0, width: 600, height: 600))
    font =
      NSFont(name: "JetBrainsMonoNFM-Regular", size: 14)
      ?? .monospacedSystemFont(ofSize: 14, weight: .regular)
    nativeBackgroundColor = NSColor(white: 0.082, alpha: 1)
    nativeForegroundColor = NSColor(white: 0.9, alpha: 1)
    events.shell = self
    processDelegate = events
  }
  required init?(coder: NSCoder) { fatalError() }
  func start() {
    let sh = ProcessInfo.processInfo.environment["SHELL"] ?? "/bin/zsh"
    startProcess(
      executable: sh, args: ["-l"],
      environment: Terminal.getEnvironmentVariables() + [
        "SHELL=" + sh, "TERM_PROGRAM=t3rex",
        "PATH=/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin",
      ], currentDirectory: folder)
  }
  func currentFolder() async -> String {
    let pid = process.shellPid
    if pid > 0,
      let data = try? await execute("/usr/sbin/lsof", ["-a", "-p", "\(pid)", "-d", "cwd", "-Fn"]),
      let line = String(decoding: data, as: UTF8.self).split(separator: "\n").first(where: {
        $0.hasPrefix("n/")
      })
    {
      folder = String(line.dropFirst())
    }
    return folder
  }
}

final class Workspace: NSWindowController, NSWindowDelegate, WKNavigationDelegate, WKUIDelegate {
  let server: Server
  let folder: String
  let rex: Bool
  let web: WKWebView
  let split = NSSplitView()
  let shellContainer = NSView()
  let bar = NSStackView()
  let info = NSTextField(labelWithString: "Connecting…")
  let status = NSTextField(wrappingLabelWithString: "Connecting to T3 Code…")
  var target: Target?
  var shells = [Shell]()
  weak var active: Shell?
  var observation: NSKeyValueObservation?
  var connected = false
  var path: String
  var sourceBlock: String?
  var didClose: ((Workspace) -> Void)?
  var webPanel = NSView()
  var startID: String?
  var isClosed = false

  var initialRatio: CGFloat = 0.40
  init(folder: String, rex: Bool, server: Server, block: String? = nil, thread: String? = nil) {
    self.folder = folder
    self.path = folder
    self.server = server
    self.rex = rex
    sourceBlock = block
    startID = thread
    let config = WKWebViewConfiguration()
    config.websiteDataStore = server.store
    web = WKWebView(frame: .zero, configuration: config)
    let screen = NSScreen.main?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1280, height: 780)
    let size = NSSize(
      width: min(rex ? 900 : 1580, screen.width * 0.94), height: min(950, screen.height * 0.91))
    let win = ProjectWindow(
      contentRect: NSRect(origin: .zero, size: size),
      styleMask: [.titled, .closable, .resizable, .miniaturizable, .fullSizeContentView],
      backing: .buffered, defer: false)
    super.init(window: win)
    win.delegate = self
    win.isReleasedWhenClosed = false
    win.center()
    win.minSize = NSSize(width: rex ? 460 : 790, height: 480)
    win.titleVisibility = .hidden
    win.titlebarAppearsTransparent = true
    win.tabbingMode = .disallowed
    win.tabbingIdentifier = rex ? "agent" : "workspace"
    win.backgroundColor = NSColor(white: 0.10, alpha: 1)
    win.appearance = NSAppearance(named: .darkAqua)
    win.title = URL(fileURLWithPath: folder).lastPathComponent
    if rex {
      win.setFrameTopLeftPoint(NSPoint(x: screen.maxX - size.width - 18, y: screen.maxY - 24))
    }
    web.navigationDelegate = self
    web.uiDelegate = self
    web.allowsBackForwardNavigationGestures = true
    web.underPageBackgroundColor = win.backgroundColor
    observation = web.observe(\.url, options: [.new]) { [weak self] _, _ in
      DispatchQueue.main.async { self?.updateLocation() }
    }
    let root = win.contentView!
    bar.orientation = .horizontal
    bar.alignment = .centerY
    bar.spacing = 9
    split.isVertical = true
    split.dividerStyle = .thin
    for view in [bar, split] {
      view.translatesAutoresizingMaskIntoConstraints = false
      root.addSubview(view)
    }
    NSLayoutConstraint.activate([
      bar.leadingAnchor.constraint(equalTo: root.leadingAnchor, constant: 88),
      bar.trailingAnchor.constraint(equalTo: root.trailingAnchor, constant: -14),
      bar.topAnchor.constraint(equalTo: root.topAnchor),
      bar.heightAnchor.constraint(equalToConstant: 46),
      split.topAnchor.constraint(equalTo: bar.bottomAnchor),
      split.leadingAnchor.constraint(equalTo: root.leadingAnchor),
      split.trailingAnchor.constraint(equalTo: root.trailingAnchor),
      split.bottomAnchor.constraint(equalTo: root.bottomAnchor),
    ])
    let dot = NSImageView(
      image: NSImage(
        systemSymbolName: rex ? "arrow.up.left.and.arrow.down.right" : "square.split.2x1",
        accessibilityDescription: nil)!)
    dot.contentTintColor = .systemMint
    bar.addArrangedSubview(dot)
    let title = NSTextField(labelWithString: win.title)
    title.font = .systemFont(ofSize: 13, weight: .semibold)
    title.toolTip = folder
    title.lineBreakMode = .byTruncatingMiddle
    title.widthAnchor.constraint(lessThanOrEqualToConstant: 185).isActive = true
    bar.addArrangedSubview(title)
    info.font = .systemFont(ofSize: 12)
    info.textColor = .secondaryLabelColor
    info.lineBreakMode = .byTruncatingTail
    info.setContentHuggingPriority(.defaultLow, for: .horizontal)
    info.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
    bar.addArrangedSubview(info)
    let space = NSView()
    space.setContentHuggingPriority(.init(1), for: .horizontal)
    bar.addArrangedSubview(space)
    if rex {
      add("Return to Rex", "terminal", "Rex", #selector(returnToRex))
    } else {
      add("Focus shell   ⌘1", "terminal", "Shell", #selector(focusShell))
      add("Focus T3 Code   ⌘2", "bubble.left.and.bubble.right", "Agent", #selector(focusAgent))
      add("Split terminal   ⌘D", "rectangle.split.2x1", "", #selector(newSplit))
      add("Split below   ⇧⌘D", "rectangle.split.1x2", "", #selector(splitBelow))
      add("Hide or show shell   ⌘J", "sidebar.left", "", #selector(toggleShell))
    }
    add(
      rex ? "New Rex tab in this thread’s folder" : "New shell in this thread’s folder",
      "folder.badge.plus", "", #selector(shellHere))
    add("Choose a thread in this folder", "clock.arrow.circlepath", "", #selector(history(_:)))
    add("Reconnect   ⌘R", "arrow.clockwise", "", #selector(reconnect))
    if !rex { split.addArrangedSubview(shellContainer) }
    split.addArrangedSubview(webPanel)
    web.frame = webPanel.bounds
    web.autoresizingMask = [.width, .height]
    webPanel.addSubview(web)
    status.textColor = .secondaryLabelColor
    status.alignment = .center
    status.translatesAutoresizingMaskIntoConstraints = false
    webPanel.addSubview(status)
    NSLayoutConstraint.activate([
      status.centerXAnchor.constraint(equalTo: webPanel.centerXAnchor),
      status.centerYAnchor.constraint(equalTo: webPanel.centerYAnchor),
      status.widthAnchor.constraint(lessThanOrEqualTo: webPanel.widthAnchor, multiplier: 0.8),
    ])
    root.layoutSubtreeIfNeeded()
  }
  required init?(coder: NSCoder) { fatalError() }
  func add(_ help: String, _ image: String, _ text: String, _ action: Selector) {
    let btn = NSButton(
      title: text, image: NSImage(systemSymbolName: image, accessibilityDescription: help)!,
      target: self, action: action)
    btn.bezelStyle = .accessoryBarAction
    btn.isBordered = false
    btn.imagePosition = text.isEmpty ? .imageOnly : .imageLeading
    btn.font = .systemFont(ofSize: 12, weight: .medium)
    btn.contentTintColor = .labelColor
    btn.toolTip = help
    btn.setContentCompressionResistancePriority(.required, for: .horizontal)
    bar.addArrangedSubview(btn)
  }
  func start() {
    showWindow(nil)
    window?.makeKeyAndOrderFront(nil)
    window?.contentView?.layoutSubtreeIfNeeded()
    if !rex {
      split.setPosition(split.bounds.width * initialRatio, ofDividerAt: 0)
      insertShell(folder, vertical: true)
    }
    reconnect()
  }
  @objc func reconnect() {
    let previous = target?.thread(for: web.url)?.id
    status.stringValue = "Connecting to T3 Code…"
    status.isHidden = false
    web.isHidden = true
    Task {
      do {
        let destination = try await server.connect()
        if isClosed { return }
        target = destination
        let matches = destination.catalog.matches(path)
        let selected =
          previous ?? startID ?? matches.first(where: {
            $0.lineage?.relationshipToParent != "subagent"
          })?.id ?? matches.first?.id
        startID = nil
        let url = destination.link(selected)
        web.load(URLRequest(url: url))
      } catch { failed(error.localizedDescription) }
    }
  }
  func failed(_ message: String) {
    info.stringValue = "Offline"
    web.isHidden = true
    status.isHidden = false
    status.stringValue = message + "\n\nPress ⌘R to retry."
  }
  func updateLocation() {
    guard let target else { return }
    if let thread = target.thread(for: web.url) {
      let dir = target.catalog.folder(thread)
      info.stringValue = (thread.branch.map { $0 + "   ·   " } ?? "") + thread.title
      if let dir, !(path == dir || path.hasPrefix(dir + "/")) {
        info.stringValue = "Different folder  ·  " + info.stringValue
      }
      info.toolTip = dir
    } else {
      info.stringValue = "T3 Code   ·   Select a project or thread"
      info.toolTip = nil
    }
  }
  @objc func history(_ sender: NSButton) {
    Task {
      do {
        if let active { path = await active.currentFolder() }
        let destination = try await server.connect()
        target = destination
        let menu = NSMenu()
        let matches = destination.catalog.matches(path)
        for thread in matches.prefix(50) {
          let item = menu.addItem(
            withTitle: String(thread.title.prefix(72)), action: #selector(selectThread(_:)),
            keyEquivalent: "")
          item.target = self
          item.representedObject = thread.id
          item.state = thread.id == web.url?.lastPathComponent ? .on : .off
        }
        if matches.isEmpty {
          menu.addItem(withTitle: "No threads in this folder", action: nil, keyEquivalent: "")
        }
        menu.popUp(positioning: nil, at: NSPoint(x: 0, y: sender.bounds.height + 4), in: sender)
      } catch { info.stringValue = error.localizedDescription }
    }
  }
  @objc func selectThread(_ sender: NSMenuItem) {
    if let id = sender.representedObject as? String, let target {
      web.load(URLRequest(url: target.link(id)))
      focusAgent()
    }
  }
  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    connected = true
    web.isHidden = false
    status.isHidden = true
    updateLocation()
  }
  func webView(
    _ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!,
    withError error: Error
  ) {
    if (error as NSError).code != NSURLErrorCancelled { failed(error.localizedDescription) }
  }
  func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
    failed("The web process stopped.")
  }
  func webView(
    _ view: WKWebView, decidePolicyFor action: WKNavigationAction,
    decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
  ) {
    guard let url = action.request.url else { return decisionHandler(.cancel) }
    if action.targetFrame?.isMainFrame == false || url.scheme == "about"
      || (url.host == target?.base.host && url.port == target?.base.port && url.scheme == "http")
    {
      return decisionHandler(.allow)
    }
    if action.navigationType == .linkActivated && ["http", "https"].contains(url.scheme) {
      NSWorkspace.shared.open(url)
    }
    decisionHandler(.cancel)
  }
  func webView(
    _ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
    initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void
  ) {
    let picker = NSOpenPanel()
    picker.allowsMultipleSelection = parameters.allowsMultipleSelection
    picker.beginSheetModal(for: window!) { response in
      completionHandler(response == .OK ? picker.urls : nil)
    }
  }

  @objc func returnToRex() {
    NSRunningApplication.runningApplications(withBundleIdentifier: "com.superlogical.rex").first?
      .activate(options: [])
  }
  @objc func shellHere() {
    Task {
      do {
        let latest = try await server.connect()
        guard let thread = latest.thread(for: web.url), let dir = latest.catalog.folder(thread)
        else {
          info.stringValue = "Select a thread first"
          return
        }
        target = latest
        guard FileManager.default.fileExists(atPath: dir) else {
          throw Problem("This folder is no longer available.")
        }
        if rex {
          guard let block = sourceBlock else {
            throw Problem("Launch this window from a Rex pane.")
          }
          let cli = "/Applications/Rex.app/Contents/Helpers/Rex Server.rex/Contents/MacOS/rex"
          _ = try await execute(cli, ["window", "new", "Shell", "-s", block, "-c", dir, "--json"])
          returnToRex()
        } else {
          insertShell(dir, vertical: false)
        }
      } catch { info.stringValue = error.localizedDescription }
    }
  }
  func insertShell(_ dir: String, vertical: Bool) {
    if shellContainer.isHidden { showShell() }
    let shell = Shell(dir)
    let wrapper = NSView()
    wrapper.wantsLayer = true
    wrapper.layer?.backgroundColor = NSColor(white: 0.082, alpha: 1).cgColor
    wrapper.autoresizingMask = [.width, .height]
    if let previous = active?.superview, let parent = previous.superview {
      let pair = NSSplitView(frame: previous.frame)
      pair.isVertical = vertical
      pair.dividerStyle = .thin
      pair.autoresizingMask = [.width, .height]
      parent.replaceSubview(previous, with: pair)
      pair.addArrangedSubview(previous)
      pair.addArrangedSubview(wrapper)
      pair.adjustSubviews()
      pair.setPosition((vertical ? pair.bounds.width : pair.bounds.height) / 2, ofDividerAt: 0)
    } else {
      wrapper.frame = shellContainer.bounds
      shellContainer.addSubview(wrapper)
    }
    shell.frame = wrapper.bounds.insetBy(dx: 9, dy: 8)
    shell.autoresizingMask = [.width, .height]
    wrapper.addSubview(shell)
    shells.append(shell)
    active = shell
    shell.onFocus = { [weak self] s in self?.active = s }
    shell.onExit = { [weak self] s in self?.remove(s) }
    shell.start()
    focusShell()
  }
  func remove(_ shell: Shell) {
    guard let wrapper = shell.superview, let parent = wrapper.superview else { return }
    shell.onExit = nil
    shell.terminate()
    shells.removeAll { $0 === shell }
    wrapper.removeFromSuperview()
    if let pair = parent as? NSSplitView, let other = pair.arrangedSubviews.first,
      let grand = parent.superview
    {
      other.removeFromSuperview()
      other.frame = parent.frame
      grand.replaceSubview(parent, with: other)
      (grand as? NSSplitView)?.adjustSubviews()
    }
    active = shells.last
    if shells.isEmpty { hideShell() } else { focusShell() }
  }
  @objc func focusShell() {
    if rex {
      returnToRex()
      return
    }
    if shellContainer.isHidden { toggleShell() }
    if let active { window?.makeFirstResponder(active) }
  }
  @objc func focusAgent() { window?.makeFirstResponder(web) }
  func showShell() {
    shellContainer.isHidden = false
    split.insertArrangedSubview(shellContainer, at: 0)
    split.adjustSubviews()
    split.setPosition(split.bounds.width * initialRatio, ofDividerAt: 0)
  }
  func hideShell() {
    guard !shellContainer.isHidden else { return }
    initialRatio = max(0.2, min(0.8, shellContainer.frame.width / max(1, split.bounds.width)))
    shellContainer.isHidden = true
    split.removeArrangedSubview(shellContainer)
    shellContainer.removeFromSuperview()
    webPanel.frame = split.bounds
    split.adjustSubviews()
    focusAgent()
  }
  @objc func toggleShell() {
    guard !rex else { return }
    if shellContainer.isHidden {
      showShell()
      if shells.isEmpty { insertShell(path, vertical: true) } else { focusShell() }
    } else {
      hideShell()
    }
  }
  func fork(_ horizontal: Bool) {
    if rex {
      shellHere()
      return
    }
    Task {
      let dir = await active?.currentFolder() ?? path
      if !isClosed { insertShell(dir, vertical: horizontal) }
    }
  }
  @objc func newSplit() { fork(true) }
  @objc func splitBelow() { fork(false) }
  func windowShouldClose(_ sender: NSWindow) -> Bool {
    if shells.isEmpty { return true }
    let alert = NSAlert()
    alert.messageText = "Close this workspace?"
    alert.informativeText = "This ends its local shells. Agent work continues on T3 Code."
    alert.addButton(withTitle: "Cancel")
    alert.addButton(withTitle: "Close")
    return alert.runModal() == .alertSecondButtonReturn
  }
  func windowWillClose(_ notification: Notification) {
    isClosed = true
    observation = nil
    web.stopLoading()
    for shell in shells {
      shell.onExit = nil
      shell.terminate()
    }
    didClose?(self)
  }
}
final class ProjectWindow: NSWindow {
  override func makeFirstResponder(_ responder: NSResponder?) -> Bool {
    let ok = super.makeFirstResponder(responder)
    if ok, let shell = responder as? Shell { shell.onFocus?(shell) }
    return ok
  }
}
final class ShellEvents: LocalProcessTerminalViewDelegate {
  weak var shell: Shell?
  func sizeChanged(source: LocalProcessTerminalView, newCols: Int, newRows: Int) {}
  func setTerminalTitle(source: LocalProcessTerminalView, title: String) {}
  func hostCurrentDirectoryUpdate(source: TerminalView, directory: String?) {
    if let directory, let url = URL(string: directory), url.isFileURL { shell?.folder = url.path }
  }
  func processTerminated(source: TerminalView, exitCode: Int32?) {
    if let shell { shell.onExit?(shell) }
  }
}
