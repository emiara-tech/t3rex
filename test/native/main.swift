import AppKit
import WebKit

func pause(_ ms: Int) async { try? await Task.sleep(for: .milliseconds(ms)) }
@MainActor func capture(_ w: Studio, _ v: WKWebView, _ name: String) async {
  guard let shot = try? await v.takeSnapshot(configuration: nil), let root = w.win.contentView,
    let rep = root.bitmapImageRepForCachingDisplay(in: root.bounds)
  else { return }
  root.cacheDisplay(in: root.bounds, to: rep)
  NSGraphicsContext.saveGraphicsState()
  NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
  for tile in w.tiles.values where !tile.isHidden {
    if let shell = tile.shell, let ctx = NSGraphicsContext.current?.cgContext {
      let f = shell.convert(shell.bounds, to: root)
      ctx.saveGState()
      ctx.translateBy(x: f.minX, y: shell.isFlipped ? f.maxY : f.minY)
      if shell.isFlipped { ctx.scaleBy(x: 1, y: -1) }
      shell.draw(shell.bounds)
      ctx.restoreGState()
    }
  }
  shot.draw(in: v.convert(v.bounds, to: root))
  chrome.setFill()
  root.bounds.fill(using: .destinationOver)
  NSGraphicsContext.restoreGraphicsState()
  try? rep.representation(using: .png, properties: [:])?.write(
    to: URL(fileURLWithPath: ".research/" + name + ".png"))
}

@MainActor func trial(_ w: Studio) async throws {
  func check(_ condition: Bool, _ name: String) throws {
    guard condition else { throw Problem("Failed " + name) }
    print("pass", name)
    fflush(stdout)
  }
  func chord(_ key: String) {
    for (s, mods, code) in [
      ("b", NSEvent.ModifierFlags.control, UInt16(11)), (key, NSEvent.ModifierFlags(), UInt16(6)),
    ] {
      if let event = NSEvent.keyEvent(
        with: .keyDown, location: .zero, modifierFlags: mods,
        timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: w.win.windowNumber,
        context: nil, characters: s, charactersIgnoringModifiers: s, isARepeat: false, keyCode: code
      ) {
        NSApp.sendEvent(event)
      }
    }
  }
  let b = w.active
  let pixel = Data(
    base64Encoded:
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
  )!
  try pixel.write(to: URL(fileURLWithPath: b.folder).appendingPathComponent("example.png"))
  guard let shell = w.tiles[b.id]?.shell else { throw Problem("Missing terminal") }
  await pause(1900)
  shell.send(
    txt:
      "clear; git status -sb; printf 'Output from the shell' | agent --split 'Review this output'\r"
  )
  for _ in 0..<48 {
    await pause(180)
    if w.active.kind == .agent { break }
  }
  guard let agent = w.tiles[w.active.id]?.agent else {
    print(
      String(decoding: shell.getBufferAsData(), as: UTF8.self).trimmingCharacters(
        in: .whitespacesAndNewlines
      ).suffix(2600))
    throw Problem("No agent pane from shell")
  }
  let v = agent.web
  func js(_ script: String) async -> String {
    do { return String(describing: try await v.evaluateJavaScript(script) ?? "") } catch {
      return error.localizedDescription
    }
  }
  func wait(_ script: String) async -> Bool {
    for _ in 0..<80 {
      if await js("String(!!(" + script + "))") == "true" { return true }
      await pause(140)
    }
    return false
  }
  let connected = await wait(
    "document.querySelector('#model').value.includes('acpRegistry_rexfixture')")
  if !connected { print(await js("document.body.innerText"), v.url as Any, agent.ready) }
  try check(connected, "isolated T3 provider")
  try check(
    await js("document.querySelector('#prompt').value")
      == "Review this output\n\nOutput from the shell", "pipe becomes an unsent draft")
  try check(
    agent.block.thread == nil && w.book.tab.layout.blocks.count == 2, "new sibling without sending")
  await capture(w, v, "draft")
  _ = await js("document.querySelector('#send').click()")
  let reply = await wait(
    "document.querySelector('#rows table') && document.querySelector('code .hljs-keyword')")
  if !reply {
    print(
      await js("document.body.innerText"),
      await js("document.querySelector('#rows').innerHTML.slice(0,620)"))
  }
  try check(reply && agent.block.thread != nil, "T3 launch, table and highlighted code")
  _ = await js(
    "window.oldCode=document.querySelector('pre code'); getSelection().selectAllChildren(oldCode);window.selected=getSelection().toString()"
  )
  try check(
    await wait(
      "document.querySelector('article svg') && document.querySelector('article input:checked') && document.querySelector('a.local') && document.querySelector('.hljs-addition')"
    ), "T3 math, tasks, file links and highlighted diff")
  try check(
    await js("getSelection().toString().trim()") == "const connected = true;",
    "selection survives streaming")

  _ = await js("getSelection().removeAllRanges()")
  try check(
    await wait("document.querySelector('article img')?.naturalWidth===1"), "local inline image")
  await pause(350)
  await capture(w, v, "conversation")
  let original = agent.block.thread
  chord("z")
  try check(w.book.tab.zoom && shell.superview!.isHidden, "prefix zoom from chat")
  chord("z")
  w.popPane()
  try check(
    w.book.session.tabs.count == 2 && w.tiles[w.active.id]?.agent === agent, "lift to live tab")
  w.join()
  try check(
    w.book.session.tabs.count == 1 && agent.block.thread == original, "join without reloading")
  w.book.tab.swap()
  w.refresh()
  try check(
    w.active === agent.block && w.tiles[b.id]?.shell === shell, "swap preserving both blocks")
  w.navigate(.right, resize: false)
  try check(w.active === b, "directional focus")
  let base = b.folder
  await pause(350)
  shell.send(txt: "cd .git\r")
  await pause(650)
  let after = await shell.currentFolder()

  if after != base + "/.git" {
    print(
      String(decoding: shell.getBufferAsData(), as: UTF8.self).trimmingCharacters(
        in: .whitespacesAndNewlines
      ).suffix(600))
  }
  try check(after == base + "/.git", "working directory follows cd")
  w.cyclePane(1)
  shell.send(txt: "printf check-approval | agent --here\r")
  try check(
    await wait("document.querySelector('#prompt').value==='check-approval'"),
    "pipe into the existing unsent draft")
  try check(
    w.book.tab.layout.blocks.count == 2 && agent.block.thread == original,
    "reuse the neighboring agent")
  await pause(200)
  _ = await js("document.querySelector('#send').click()")
  let approval = await wait("document.querySelector('#review button')")
  if !approval { print(await js("document.body.innerText.slice(-550)")) }
  try check(approval, "approval form")
  _ = await js(
    "Array.from(document.querySelectorAll('#review button')).find(b=>/decline|reject/i.test(b.textContent))?.click()"
  )
  try check(
    await wait("document.body.innerText.includes('Permission response')"),
    "decline returned to provider")
  _ = await js(
    "document.querySelector('#recent').click();document.querySelector('#matches button')?.click()")
  await pause(600)
  try check(
    w.book.session.tabs.count == 2 && w.active.thread != original, "resume in independent tab")
  let saved = try JSONDecoder().decode(Book.self, from: JSONEncoder().encode(w.book))
  try check(saved.all.count == 3, "layout persistence")
  if Paths.tmux != nil {
    shell.send(txt: "export PERSISTENCE_PROBE=7392\r")
    await pause(350)
    w.tiles.removeValue(forKey: b.id)?.end(false)
    await pause(400)
    w.book.focus(b.id)
    w.refresh()
    await pause(600)
    guard let restored = w.tiles[b.id]?.shell else { throw Problem("Missing restored shell") }
    restored.send(txt: "echo $((PERSISTENCE_PROBE + 7))\r")
    await pause(500)
    try check(
      String(decoding: restored.getBufferAsData(), as: UTF8.self).contains("7399"),
      "detached shell retains process state")
    chord("t")
    await pause(700)
    try check(
      w.active.kind == .agent && w.book.tab.layout.blocks.count == 1
        && w.book.session.tabs.count == 3, "prefix opens an agent tab from the shell")
  }
}
let app = NSApplication.shared
let host = MainActor.assumeIsolated { Studio() }
let home = ProcessInfo.processInfo.environment["T3CODE_HOME"]!
guard home.contains("/t3rex-test-"), home.hasSuffix("/.t3"), Paths.server.hasPrefix("t3rex-check-")
else { fatalError("Use an isolated fixture") }
MainActor.assumeIsolated {
  host.overrideFolder =
    URL(fileURLWithPath: home).deletingLastPathComponent().appendingPathComponent("Test Project")
    .path
  host.skipRestore = true
  host.onLaunch = {
    Task { @MainActor in
      var code: Int32 = 0
      do { try await trial(host) } catch {
        print(error.localizedDescription)
        code = 1
      }
      host.closing = true
      for tile in host.tiles.values { tile.end(true) }
      host.bridge.shutdown()
      await pause(500)
      exit(code)
    }
  }
}
app.setActivationPolicy(.regular)
app.delegate = host
app.run()
