import AppKit
import WebKit

func option(_ name: String) -> String? {
  let args = CommandLine.arguments
  guard let index = args.firstIndex(of: name), index + 1 < args.count else { return nil }
  return args[index + 1]
}
@MainActor final class App: NSObject, NSApplicationDelegate {
  var windows = [Workspace]()
  let rex =
    CommandLine.arguments.contains("--rex")
    || Bundle.main.object(forInfoDictionaryKey: "RexCompanion") as? Bool == true
  lazy var server = Server(
    home: option("--home").map { URL(fileURLWithPath: $0) }
      ?? FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(".t3"),
    temporary: option("--home") != nil)
  func applicationDidFinishLaunching(_ notification: Notification) {
    let menu = NSMenu()
    func group(_ name: String) -> NSMenu {
      let item = menu.addItem(withTitle: name, action: nil, keyEquivalent: "")
      let m = NSMenu(title: name)
      item.submenu = m
      return m
    }
    let app = group("T3Rex")
    app.addItem(
      withTitle: "Quit", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
    let file = group("Workspace")
    func command(_ label: String, _ key: String) {
      let item = file.addItem(withTitle: label, action: #selector(handle(_:)), keyEquivalent: key)
      item.target = self
    }
    command("Open Folder…", "o")
    command("New Tab", "t")
    command(rex ? "Return to Rex" : "Focus Terminal", "1")
    command("Focus Agent", "2")
    if !rex {
      command("Split Right", "d")
      command("Split Below", "D")
      command("Toggle Terminal", "j")
    }
    command("Shell in Thread Folder", "k")
    command("Reconnect", "r")
    file.addItem(
      withTitle: "Close", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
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
    let window = group("Window")
    window.addItem(
      withTitle: "Minimize", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
    window.addItem(
      withTitle: "Next Tab", action: #selector(NSWindow.selectNextTab(_:)), keyEquivalent: "}")
    NSApp.windowsMenu = window
    NSApp.mainMenu = menu
    NSApp.activate(ignoringOtherApps: true)
    if let dir = option("--cwd") { open(dir) } else { choose() }
  }
  func choose() {
    let panel = NSOpenPanel()
    panel.canChooseFiles = false
    panel.canChooseDirectories = true
    if panel.runModal() == .OK, let url = panel.url {
      open(url.path)
    } else if windows.isEmpty {
      NSApp.terminate(nil)
    }
  }
  func open(_ dir: String, tab: NSWindow? = nil) {
    let w = Workspace(
      folder: dir, rex: rex, server: server, block: option("--block"), thread: option("--thread"))
    windows.append(w)
    w.didClose = { [weak self] closed in self?.windows.removeAll { $0 === closed } }
    w.start()
    if let tab, let win = w.window {
      tab.addTabbedWindow(win, ordered: .above)
      win.makeKeyAndOrderFront(nil)
    }
    #if PROBE
      if option("--home") != nil && dir.contains("/t3rex-test-") { Task { await probe(w) } }
    #endif
  }
  @objc func handle(_ sender: NSMenuItem) {
    guard let w = windows.first(where: { $0.window === NSApp.keyWindow }) else { return }
    switch sender.keyEquivalent {
    case "o": choose()
    case "t":
      Task {
        let dir = await w.active?.currentFolder() ?? w.path
        open(dir, tab: w.window)
      }
    case "1": w.focusShell()
    case "2": w.focusAgent()
    case "d": w.newSplit()
    case "D": w.splitBelow()
    case "j": w.toggleShell()
    case "k": w.shellHere()
    case "r": w.reconnect()
    default: break
    }
  }
  func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }
  func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
    if let w = windows.first(where: { !$0.shells.isEmpty }), let win = w.window,
      !w.windowShouldClose(win)
    {
      return .terminateCancel
    }
    for w in windows { w.window?.close() }
    return .terminateNow
  }
}
let app = NSApplication.shared
let delegate = MainActor.assumeIsolated { App() }
app.setActivationPolicy(.regular)
app.delegate = delegate
app.run()
