import AppKit

extension Studio {
  func buildMenu() {
    let root = NSMenu()
    func group(_ label: String) -> NSMenu {
      let item = root.addItem(withTitle: label, action: nil, keyEquivalent: "")
      let m = NSMenu(title: label)
      item.submenu = m
      return m
    }
    let app = group("T3Rex")
    app.add("How to Use T3Rex", "?") { self.guide() }
    app.addItem(
      withTitle: "Hide T3Rex", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
    app.addItem(
      withTitle: "Quit T3Rex", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
    let file = group("Session")
    file.add("Open Folder as Session…", "o") { self.chooseFolder() }
    file.add("Switch Session", "s") { self.sessionsMenu() }
    file.add("Rename Session…") { self.rename(nil) }
    file.addItem(.separator())
    file.add("New Terminal Tab", "t") { self.make(.shell, .tab) }
    file.add("New Agent Tab", "T") { self.make(.agent, .tab) }
    file.add("Rename Tab…", "r") { self.rename(self.book.tab) }
    file.add("Next Tab", "}") { self.cycle(1) }
    file.add("Previous Tab", "{") { self.cycle(-1) }
    file.add("Close Focused Pane", "w") { self.close(self.active.id) }
    let edit = group("Edit")
    for (label, key) in [
      ("Undo", "z"), ("Redo", "Z"), ("Cut", "x"), ("Copy", "c"), ("Paste", "v"),
      ("Select All", "a"),
    ] {
      edit.addItem(
        withTitle: label,
        action: Selector(label == "Select All" ? "selectAll:" : label.lowercased() + ":"),
        keyEquivalent: key)
    }
    let menu = group("Pane")
    fill(menu)
    let window = group("Window")
    window.addItem(
      withTitle: "Minimize", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
    NSApp.windowsMenu = window
    NSApp.mainMenu = root
  }
  func fill(_ menu: NSMenu) {
    menu.add("Ask with Selection", "A") { self.askHere() }
    menu.add("Split with Agent on Right") { self.make(.agent, .split) }
    menu.add("Split with Agent Below") { self.make(.agent, .below) }
    menu.add("Split with Terminal on Right", "d") { self.make(.shell, .split) }
    menu.add("Split with Terminal Below", "D") { self.make(.shell, .below) }
    menu.add("Resume a Conversation…", "k") { self.history() }
    menu.addItem(.separator())
    menu.add("Zoom or Restore Pane", "\r") { self.zoom() }
    menu.add("Swap Sides") {
      self.book.tab.swap()
      self.refresh()
    }
    menu.add("Move Pane to Its Own Tab", "M") { self.popPane() }
    menu.add("Move Tab into Previous Tab") { self.join() }
    menu.add("Next Pane", "]") { self.cyclePane(1) }
    menu.add("Previous Pane", "[") { self.cyclePane(-1) }
  }
  func layoutMenu() {
    let m = NSMenu()
    fill(m)
    m.show(split)
  }
  func sessionsMenu() {
    let menu = NSMenu()
    for (i, s) in book.sessions.enumerated() {
      let attention = s.tabs.contains { !indicator($0).isEmpty }
      let item = menu.add((attention ? "●  " : "") + s.label + "     ·     " + String(s.tabs.count))
      { [weak self] in
        self?.book.index = i
        self?.refresh()
      }
      item.state = i == book.index ? .on : .off
      item.toolTip = s.root
    }
    menu.addItem(.separator())
    menu.add("Open Folder as Session…") { self.chooseFolder() }
    menu.add("Rename Session…") { self.rename(nil) }
    menu.show(sessionButton)
  }
  func chooseFolder() {
    let panel = NSOpenPanel()
    panel.canChooseFiles = false
    panel.canChooseDirectories = true
    panel.prompt = "Open Session"
    panel.directoryURL = URL(fileURLWithPath: active.folder)
    if panel.runModal() == .OK, let url = panel.url {
      book.open(url.path)
      refresh()
    }
  }
  func rename(_ t: Tab?) {
    let alert = NSAlert()
    alert.messageText = t == nil ? "Rename session" : "Rename tab"
    let input = NSTextField(frame: NSRect(x: 0, y: 0, width: 280, height: 26))
    input.stringValue = t.map(title) ?? book.session.label
    alert.accessoryView = input
    alert.window.initialFirstResponder = input
    alert.addButton(withTitle: "Rename")
    alert.addButton(withTitle: "Cancel")
    if alert.runModal() == .alertFirstButtonReturn {
      let name = input.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
      if let t {
        t.name = name.isEmpty ? nil : name
      } else if !name.isEmpty {
        book.session.label = name
      }
      labels()
      saveSoon()
    }
  }
  func guide() {
    let a = NSAlert()
    a.messageText = "A shell or an agent in every pane"
    a.informativeText = """
      ⌘T       New terminal tab
      ⇧⌘T     New agent tab in this checkout
      ⇧⌘A    Split with an agent and include selected text
      ⌘D       Split with a terminal here
      ⌘K       Browse threads in this checkout
      ⌘↩       Zoom or restore the current pane
      ⇧⌘M    Move the focused pane to a tab

      In a shell, try   git diff | agent --split "Review this"
      Use agent --here to add to the adjacent draft.
      Hold Shift to select text when mouse reporting is on.

      Press ⌃B, then H J K L to focus or Shift to resize.
      Use the Session and Pane menus for more actions.
      """
    a.runModal()
  }
  func select(_ i: Int) {
    guard book.session.tabs.indices.contains(i) else { return }
    book.session.index = i
    refresh()
  }
  func cycle(_ n: Int) {
    let s = book.session
    select((s.index + n + s.tabs.count) % s.tabs.count)
  }
  func cyclePane(_ n: Int) {
    let t = book.tab
    let blocks = t.layout.blocks
    if let i = blocks.firstIndex(where: { $0.id == t.focused }) {
      t.focused = blocks[(i + n + blocks.count) % blocks.count].id
      refresh()
    }
  }
  func moveTab(_ t: Tab, _ d: Int) {
    let s = book.session
    guard let i = s.tabs.firstIndex(where: { $0 === t }), s.tabs.indices.contains(i + d) else {
      return
    }
    let current = s.active
    s.tabs.swapAt(i, i + d)
    s.index = s.tabs.firstIndex { $0 === current }!
    refresh()
  }
  func zoom() {
    if book.tab.layout.blocks.count > 1 {
      book.tab.zoom.toggle()
      refresh()
    }
  }
  func popPane() {
    if let block = book.tab.take(active.id) {
      book.session.add(block)
      refresh()
    }
  }
  func join() {
    let s = book.session
    guard s.tabs.count > 1 else { return }
    let source = active
    let previous = s.tabs[(s.index + s.tabs.count - 1) % s.tabs.count]
    s.remove(source)
    s.index = s.tabs.firstIndex { $0 === previous }!
    previous.split(source, beside: previous.current, side: true)
    refresh()
  }
  func navigate(_ direction: Direction, resize: Bool) {
    let t = book.tab
    let map = t.frames(canvas.bounds.size, unzoomed: true)
    if resize, let id = t.layout.divider(near: t.focused, side: direction.side),
      let d = map.dividers[id]
    {
      let delta = direction.sign * 24
      let ratio =
        direction.side
        ? (d.frame.minX - d.bounds.minX + delta) / max(1, d.bounds.width - 5)
        : (d.frame.minY - d.bounds.minY + delta) / max(1, d.bounds.height - 5)
      t.layout = t.layout.adjusted(id, ratio)
      arrange()
      saveSoon()
    } else if !resize, let id = map.neighbor(t.focused, direction) {
      t.focused = id
      refresh()
    }
  }
  func handle(_ event: NSEvent) -> Bool {
    guard event.window === win, NSApp.modalWindow == nil, !closing, !book.sessions.isEmpty else {
      return false
    }
    if event.type == .leftMouseDown {
      prefix = false
      repeatingKeys = false
      let point = canvas.convert(event.locationInWindow, from: nil)
      if let tile = tiles.values.first(where: { !$0.isHidden && $0.frame.contains(point) }),
        tile.block.id != active.id
      {
        book.tab.focused = tile.block.id
        arrange()
        labels()
        saveSoon()
        if tile.shell != nil { tile.activate() }
      }
      updateStatus()
      return false
    }
    let key = event.charactersIgnoringModifiers?.lowercased() ?? ""
    let flags = event.modifierFlags.intersection([.command, .control, .option, .shift])
    if flags == .command, let index = Int(key), index > 0 {
      select(index - 1)
      return true
    }
    if flags == .control, key == "b", !prefix {
      prefix = true
      updateStatus()
      return true
    }
    guard prefix || repeatingKeys else { return false }
    let wasRepeating = repeatingKeys
    prefix = false
    if key == "r" {
      repeatingKeys = true
      updateStatus()
      return true
    }
    if key == "\u{1b}" || key == "\r" {
      repeatingKeys = false
      updateStatus()
      return true
    }
    if flags.contains(.control) {
      switch key {
      case "h": cycle(-1)
      case "l": cycle(1)
      case "c": chooseFolder()
      case "a", "b": tiles[active.id]?.shell?.send(txt: "\u{02}")
      default: break
      }
    } else if let dir = Direction(rawValue: key) {
      navigate(dir, resize: flags.contains(.shift))
    } else {
      switch key {
      case "e": make(.shell, .tab)
      case "t": make(.agent, .tab)
      case "a": make(.agent, .split)
      case "z": zoom()
      case "w": sessionsMenu()
      case "-", "_": make(.shell, flags.contains(.shift) ? .split : .below)
      case "m": popPane()
      case "?", "/": guide()
      default: NSSound.beep()
      }
    }
    repeatingKeys = wasRepeating
    updateStatus()
    return true
  }
  func other() {
    if active.kind == .shell { askHere() } else { make(.shell, .split) }
  }
  func askHere() {
    let source = active
    if let text = tiles[source.id]?.shell?.getSelection(), !text.isEmpty,
      appendToAgent(source: source, text: text)
    {
      return
    }
    make(.agent, .split)
  }
  func appendToAgent(source: Block, text: String) -> Bool {
    guard let (_, tab, _) = book.locate(source.id) else { return false }
    let chats = tab.layout.blocks.filter { $0.kind == .agent }
    guard chats.count == 1, let peer = chats.first, let agent = tiles[peer.id]?.agent, agent.ready
    else { return false }
    book.focus(peer.id)
    refresh()
    if !text.isEmpty { agent.display(["kind": "insert", "text": text]) }
    return true
  }
  func history() {
    if let agent = tiles[active.id]?.agent {
      agent.display(["kind": "history"])
    } else {
      make(.agent, .tab, history: true)
    }
  }
  func make(_ kind: Kind, _ place: Place, history: Bool = false) {
    let b = active
    let shell = tiles[b.id]?.shell
    let text = kind == .agent && place != .tab ? shell?.getSelection() ?? "" : ""
    Task {
      let path = await shell?.currentFolder() ?? b.folder
      guard !closing, book.locate(b.id) != nil else { return }
      b.folder = path
      let next = insert(kind, place, source: b, path: path, text: text)
      if history, let next { tiles[next.id]?.agent?.showHistory = true }
    }
  }
  @discardableResult func insert(
    _ kind: Kind, _ place: Place, source: Block, path: String, text: String = "",
    thread: String? = nil
  ) -> Block? {
    guard book.focus(source.id) else { return nil }
    let block = Block(kind, path, thread)
    if !text.isEmpty { draft[block.id] = text }
    if place == .tab {
      book.session.add(block)
    } else {
      book.tab.split(block, beside: source, side: place == .split)
    }
    refresh()
    return block
  }
  func resume(_ thread: String, from block: Block) {
    if let existing = book.all.first(where: { $0.thread == thread }) {
      book.focus(existing.id)
      refresh()
      return
    }
    insert(.agent, .tab, source: block, path: block.folder, thread: thread)
  }
  func close(_ id: UUID, ended: Bool = false) {
    guard !closing, let (_, _, block) = book.locate(id) else { return }
    if !ended && (block.kind == .shell || tiles[id]?.agent?.hasText == true) {
      let a = NSAlert()
      a.messageText =
        block.kind == .shell
        ? "End this terminal and its running programs?" : "Discard this unsent draft?"
      a.addButton(withTitle: "Cancel")
      a.addButton(withTitle: "Close Pane")
      guard a.runModal() == .alertSecondButtonReturn else { return }
    }
    tiles.removeValue(forKey: id)?.end(!ended)
    book.remove(block)
    if book.sessions.isEmpty {
      save()
      win.orderOut(nil)
      NSApp.terminate(nil)
      return
    }
    refresh()
  }
  func windowShouldClose(_ sender: NSWindow) -> Bool {
    sender.orderOut(nil)
    return false
  }
  func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
    let unsaved = tiles.values.contains { $0.agent?.hasText == true }
    if unsaved || Paths.tmux == nil {
      let a = NSAlert()
      a.messageText = "Quit T3Rex?"
      a.informativeText =
        (unsaved ? "Unsent drafts will be discarded. " : "")
        + (Paths.tmux == nil ? "Local shells will exit. " : "")
        + "Closing the window instead keeps this session open."
      a.addButton(withTitle: "Cancel")
      a.addButton(withTitle: "Quit")
      if a.runModal() != .alertSecondButtonReturn { return .terminateCancel }
    }
    return .terminateNow
  }
  func applicationWillTerminate(_ notification: Notification) {
    closing = true
    cwdTimer?.invalidate()
    watcher?.cancel()
    if let keyMonitor { NSEvent.removeMonitor(keyMonitor) }
    saving?.cancel()
    save()
    for tile in tiles.values { tile.end(false) }
    bridge.shutdown()
  }
  func watchInbox() {
    let fd = open(Paths.inbox.path, O_EVTONLY)
    guard fd >= 0 else { return }
    let source = DispatchSource.makeFileSystemObjectSource(
      fileDescriptor: fd, eventMask: .write, queue: .main)
    source.setEventHandler { [weak self] in self?.drain() }
    source.setCancelHandler { Darwin.close(fd) }
    source.resume()
    watcher = source
    drain()
  }
  struct Handoff: Decodable {
    let pane: UUID
    let folder: String
    let place: String
    let text: String
  }
  func drain() {
    let files =
      (try? FileManager.default.contentsOfDirectory(
        at: Paths.inbox, includingPropertiesForKeys: nil)) ?? []
    for file in files where file.pathExtension == "json" {
      defer { try? FileManager.default.removeItem(at: file) }
      guard let bytes = try? Data(contentsOf: file), bytes.count < 600000,
        let req = try? JSONDecoder().decode(Handoff.self, from: bytes),
        let (_, _, b) = book.locate(req.pane), b.kind == .shell,
        req.folder.hasPrefix("/")
      else { continue }
      if req.place == "here" && appendToAgent(source: b, text: req.text) {
        win.makeKeyAndOrderFront(nil)
        continue
      }
      guard let place = Place(rawValue: req.place == "here" ? "split" : req.place) else { continue }
      insert(.agent, place, source: b, path: req.folder, text: req.text)
      win.makeKeyAndOrderFront(nil)
    }
  }
}
