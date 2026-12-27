import AppKit

@MainActor final class Studio: NSObject, NSApplicationDelegate, NSWindowDelegate {
  var book = Book()
  var active: Block { book.tab.current }
  var win: NSWindow!
  let bridge = Bridge()
  let canvas = Canvas()
  let strip = NSScrollView()
  let tabs = Flipped()
  let top = DragBar()
  let foot = NSView()
  let status = NSTextField(labelWithString: "")
  lazy var sessionButton = ActionButton("", "square.stack.3d.up", "Sessions   ⌘S") { [weak self] in
    self?.sessionsMenu()
  }
  lazy var plus = ActionButton("", "plus", "New terminal tab   ⌘T") { [weak self] in
    self?.make(.shell, .tab)
  }
  lazy var spark = ActionButton(" Agent", "sparkles", "New agent tab   ⇧⌘T") { [weak self] in
    self?.make(.agent, .tab)
  }
  lazy var split = ActionButton("", "rectangle.split.2x1", "Split, move or zoom a pane") {
    [weak self] in self?.layoutMenu()
  }
  lazy var help = ActionButton("", "questionmark.circle", "Shortcuts and shell commands") {
    [weak self] in self?.guide()
  }
  lazy var action = ActionButton("", "sparkles", "Split with an agent   ⇧⌘A") { [weak self] in
    self?.other()
  }
  var tiles = [UUID: Tile]()
  var bars = [UUID: Grip]()
  var draft = [UUID: String]()
  var closing = false
  var prefix = false
  var repeatingKeys = false
  var keyMonitor: Any?
  var watcher: DispatchSourceFileSystemObject?
  var saving: DispatchWorkItem?
  var waitingFolder: String?
  var started = false
  var cwdTimer: Timer?
  var allowSave = true
  var overrideFolder: String?
  var skipRestore = false
  var onLaunch: (() -> Void)?
  func applicationWillFinishLaunching(_ notification: Notification) {
    buildMenu()
  }
  func applicationDidFinishLaunching(_ notification: Notification) {
    signal(SIGPIPE, SIG_IGN)
    do {
      try FileManager.default.createDirectory(
        at: Paths.inbox, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
    } catch { allowSave = false }
    if !skipRestore, FileManager.default.fileExists(atPath: Paths.state.path) {
      do {
        let saved = try JSONDecoder().decode(Book.self, from: Data(contentsOf: Paths.state))
        if saved.sessions.indices.contains(saved.index),
          saved.sessions.allSatisfy({ $0.tabs.indices.contains($0.index) })
        {
          book = saved
        }
      } catch { allowSave = false }
    }
    let folder = overrideFolder ?? waitingFolder
    if let folder {
      book.open(folder)
      if waitingFolder != nil { openAgent(for: folder) }
    }
    if book.sessions.isEmpty { book.open(NSHomeDirectory()) }
    bridge.receive = { [weak self] id, data in self?.tiles[id]?.agent?.receive(data) }
    bridge.crashed = { [weak self] in
      guard let self else { return }
      for tile in self.tiles.values {
        tile.agent?.receive([
          "kind": "offline", "message": "The T3 helper stopped. Reconnect to resume.",
        ])
      }
    }
    buildWindow()
    started = true
    win.makeKeyAndOrderFront(nil)
    NSApp.activate(ignoringOtherApps: true)
    refresh()
    watchInbox()
    keyMonitor = NSEvent.addLocalMonitorForEvents(matching: [.leftMouseDown, .keyDown]) {
      [weak self] e in self?.handle(e) == true ? nil : e
    }
    cwdTimer = Timer.scheduledTimer(withTimeInterval: 2.5, repeats: true) { [weak self] _ in
      Task { @MainActor in self?.updateFolder() }
    }
    if !allowSave {
      message("Session storage could not be opened. Changes to the layout will not be saved.")
    }
    onLaunch?()
  }
  func application(_ sender: NSApplication, openFiles filenames: [String]) {
    guard let folder = filenames.first, URL(fileURLWithPath: folder).hasDirectoryPath else {
      sender.reply(toOpenOrPrint: .failure)
      return
    }
    if started {
      book.open(folder)
      openAgent(for: folder)
      win.makeKeyAndOrderFront(nil)
      refresh()
    } else {
      waitingFolder = folder
    }
    sender.reply(toOpenOrPrint: .success)
  }
  func openAgent(for path: String) {
    if let b = book.session.tabs.flatMap({ $0.layout.blocks }).first(where: {
      $0.kind == .agent && $0.thread == nil && $0.folder == path
    }) {
      book.focus(b.id)
    } else {
      book.session.add(Block(.agent, path))
    }
  }
  func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool
  {
    if book.sessions.isEmpty {
      book.open(NSHomeDirectory())
      refresh()
    }
    win.makeKeyAndOrderFront(nil)
    return true
  }
  func buildWindow() {
    let screen = NSScreen.main?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1300, height: 800)
    let r = CGRect(
      x: 0, y: 0, width: min(1550, screen.width * 0.92), height: min(970, screen.height * 0.91))
    win = NSWindow(
      contentRect: r,
      styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
      backing: .buffered, defer: false)
    win.titleVisibility = .hidden
    win.titlebarAppearsTransparent = true
    win.tabbingMode = .disallowed
    win.minSize = NSSize(width: 670, height: 470)
    win.isReleasedWhenClosed = false
    win.appearance = NSAppearance(named: .darkAqua)
    win.backgroundColor = chrome
    win.delegate = self
    win.center()
    let root = win.contentView!
    for view in [top, canvas, foot] { root.addSubview(view) }
    top.autoresizingMask = [.width, .minYMargin]
    top.frame = CGRect(x: 0, y: r.height - 47, width: r.width, height: 47)
    canvas.autoresizingMask = [.width, .height]
    canvas.frame = CGRect(x: 4, y: 31, width: r.width - 8, height: r.height - 78)
    canvas.resized = { [weak self] in self?.arrange() }
    foot.autoresizingMask = [.width]
    foot.frame = CGRect(x: 0, y: 0, width: r.width, height: 31)
    for item in [sessionButton, strip, plus, spark, split] { top.addSubview(item) }
    sessionButton.frame = CGRect(x: 81, y: 7, width: 145, height: 33)
    sessionButton.contentTintColor = .labelColor
    strip.automaticallyAdjustsContentInsets = false
    strip.contentInsets = NSEdgeInsets()
    strip.drawsBackground = false
    strip.documentView = tabs
    strip.frame = CGRect(x: 235, y: 6, width: r.width - 403, height: 35)
    strip.autoresizingMask = [.width]
    for (b, x, width) in [(plus, 160, 30), (spark, 125, 80), (split, 39, 30)] {
      b.frame = CGRect(x: r.width - CGFloat(x), y: 8, width: CGFloat(width), height: 31)
      b.autoresizingMask = [.minXMargin]
    }
    spark.layer?.backgroundColor = mint.withAlphaComponent(0.095).cgColor
    spark.contentTintColor = mint
    foot.addSubview(status)
    foot.addSubview(action)
    foot.addSubview(help)
    status.font = .systemFont(ofSize: 11.5, weight: .medium)
    status.textColor = .secondaryLabelColor
    status.lineBreakMode = .byTruncatingMiddle
    status.frame = CGRect(x: 16, y: 7, width: r.width - 280, height: 17)
    status.autoresizingMask = [.width]
    help.frame = CGRect(x: r.width - 36, y: 3, width: 26, height: 25)
    action.frame = CGRect(x: r.width - 250, y: 3, width: 210, height: 25)
    for b in [help, action] { b.autoresizingMask = [.minXMargin] }
  }
  func install(_ block: Block) {
    let tile = Tile(block, bridge: bridge, draft: draft.removeValue(forKey: block.id) ?? "")
    tiles[block.id] = tile
    canvas.addSubview(tile)
    let id = block.id
    tile.close = { [weak self] in self?.close(id) }
    tile.shell?.onExit = { [weak self] _ in self?.close(id, ended: true) }
    tile.shell?.onTitle = { [weak self] title in
      guard let self, !title.isEmpty, title.count < 110, let (_, _, b) = self.book.locate(id) else {
        return
      }
      b.label = title
      self.labels()
    }
    tile.agent?.onChange = { [weak self] in
      self?.labels()
      self?.saveSoon()
    }
    tile.agent?.onOpen = { [weak self] thread in self?.resume(thread, from: block) }
    tile.agent?.onShell = { [weak self] in
      self?.insert(.shell, .split, source: block, path: block.folder)
    }
  }
  func refresh() {
    guard started, !closing, !book.sessions.isEmpty else { return }
    prefix = false
    repeatingKeys = false
    var newShells = [Shell]()
    for b in book.tab.layout.blocks where tiles[b.id] == nil {
      install(b)
      if let shell = tiles[b.id]?.shell { newShells.append(shell) }
    }
    arrange()
    labels()
    for s in newShells { if let tile = s.superview as? Tile { s.start(tile.block) } }
    tiles[active.id]?.activate()
    saveSoon()
  }
  func arrange() {
    guard started, !closing, !book.sessions.isEmpty else { return }
    let g = book.tab.frames(canvas.bounds.size)
    for (id, tile) in tiles {
      guard let rect = g.frames[id] else {
        tile.isHidden = true
        continue
      }
      tile.isHidden = false
      tile.appear(rect, split: g.frames.count > 1, active: id == active.id)
    }
    for (id, bar) in bars where g.dividers[id] == nil {
      bar.removeFromSuperview()
      bars[id] = nil
    }
    for (id, d) in g.dividers {
      let handle = bars[id] ?? Grip()
      if handle.superview == nil {
        bars[id] = handle
        canvas.addSubview(handle)
        handle.wantsLayer = true
      }
      handle.frame = d.frame
      handle.side = d.side
      handle.drag = { [weak self] p in
        guard let self else { return }
        let point = self.canvas.convert(p, from: nil)
        let fraction =
          d.side
          ? (point.x - d.bounds.minX) / max(d.bounds.width, 1)
          : (point.y - d.bounds.minY) / max(d.bounds.height, 1)
        self.book.tab.layout = self.book.tab.layout.adjusted(id, fraction)
        self.arrange()
        self.saveSoon()
      }
    }
  }
  func title(_ t: Tab) -> String {
    if let name = t.name { return name }
    let b = t.layout.blocks.first { $0.kind == .agent } ?? t.current
    return b.label.isEmpty ? (b.kind == .shell ? "Shell" : "Agent") : b.label
  }
  func indicator(_ t: Tab) -> String {
    let states = t.layout.blocks.compactMap { tiles[$0.id]?.agent?.status }
    if states.contains(where: { ["Question", "Review", "Failed", "Offline"].contains($0) }) {
      return "● "
    }
    if states.contains(where: { ["Preparing", "Working", "Background", "Queued"].contains($0) }) {
      return "◉ "
    }
    return ""
  }
  func labels() {
    guard started, !closing, !book.sessions.isEmpty else { return }
    let s = book.session
    sessionButton.title = " " + s.label + "  ⌄"
    sessionButton.toolTip = s.root
    win.title = s.label + " · " + title(book.tab)
    tabs.subviews.forEach { $0.removeFromSuperview() }
    let width = max(116, min(215, floor(strip.bounds.width / CGFloat(s.tabs.count)) - 5))
    tabs.frame = CGRect(x: 0, y: 0, width: CGFloat(s.tabs.count) * (width + 5), height: 35)
    var selected = CGRect.zero
    for (i, t) in s.tabs.enumerated() {
      let multi = t.layout.blocks.count > 1
      let icon =
        t.zoom
        ? "arrow.up.left.and.arrow.down.right"
        : multi ? "rectangle.split.2x1" : t.current.kind == .shell ? "terminal" : "bubble.left"
      let text = indicator(t) + title(t)
      let b = ActionButton("  " + text, icon, text) { [weak self] in self?.select(i) }
      b.frame = CGRect(x: CGFloat(i) * (width + 5), y: 0, width: width, height: 35)
      b.contentTintColor = t === book.tab ? .labelColor : .secondaryLabelColor
      if !indicator(t).isEmpty { b.contentTintColor = mint }
      if t === book.tab {
        b.layer?.backgroundColor = NSColor.white.withAlphaComponent(0.1).cgColor
        selected = b.frame
      }
      let menu = NSMenu()
      menu.add("Rename Tab…") { [weak self] in self?.rename(t) }
      menu.add("Move Left") { [weak self] in self?.moveTab(t, -1) }
      menu.add("Move Right") { [weak self] in self?.moveTab(t, 1) }
      if multi {
        menu.add("Move Focused Pane to Tab") { [weak self] in
          self?.select(i)
          self?.popPane()
        }
      }
      menu.add(multi ? "Close Focused Pane" : "Close Tab") { [weak self] in self?.close(t.focused) }
      b.menu = menu
      tabs.addSubview(b)
    }
    tabs.scrollToVisible(selected)
    for t in tiles.values where !t.isHidden {
      t.caption.stringValue = (t.shell != nil ? "❯  " : "✦  ") + t.block.label
    }
    action.title = active.kind == .shell ? "  Ask with selection    ⇧⌘A" : "  Split terminal    ⌘D"
    action.image = NSImage(
      systemSymbolName: active.kind == .shell ? "sparkles" : "terminal",
      accessibilityDescription: action.title)
    action.toolTip = action.title
    updateStatus()
  }
  func updateStatus() {
    let path = (active.folder as NSString).abbreviatingWithTildeInPath
    let state = tiles[active.id]?.agent?.status ?? (Paths.tmux != nil ? "Shell" : "Local shell")
    status.stringValue =
      repeatingKeys
      ? "Navigate    H J K L    ·    Shift to resize    ·    Esc to finish"
      : prefix
        ? "⌃B    E  shell     T  agent     A  ask beside     H J K L  focus     Z  zoom     ?  help"
        : state + "     /     " + path + (book.tab.zoom ? "     ·     Zoomed" : "")
    status.toolTip = active.folder
  }
  func updateFolder() {
    guard !closing, !book.sessions.isEmpty, let shell = tiles[active.id]?.shell else { return }
    let b = active
    Task {
      let path = await shell.currentFolder()
      if path != b.folder {
        b.folder = path
        b.label = URL(fileURLWithPath: path).lastPathComponent
        labels()
        saveSoon()
      }
    }
  }
  func saveSoon() {
    saving?.cancel()
    let job = DispatchWorkItem { [weak self] in self?.save() }
    saving = job
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.35, execute: job)
  }
  func save() {
    guard allowSave else { return }
    do { try JSONEncoder().encode(book).write(to: Paths.state, options: .atomic) } catch {
      allowSave = false
      message("Unable to save the session layout.")
    }
  }
  func message(_ text: String) {
    let a = NSAlert()
    a.messageText = text
    a.runModal()
  }
}
