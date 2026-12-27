#if PROBE
  import AppKit
  import WebKit
  @MainActor func probe(_ w: Workspace) async {
    func pause(_ ms: Int) async { try? await Task.sleep(for: .milliseconds(ms)) }
    func js(_ s: String) async -> String {
      (try? await w.web.evaluateJavaScript(s)) as? String ?? ""
    }
    var body = ""
    for _ in 0..<60 {
      await pause(250)
      body = await js("document.body.innerText")
      if body.contains("Integration check") || w.info.stringValue == "Offline" { break }
    }
    print(w.status.stringValue, w.info.stringValue, w.web.frame, body.prefix(450))
    print(
      await js(
        "JSON.stringify(['table','pre','[contenteditable=true]'].map(s=>document.querySelectorAll(s).length))"
      ))
    fflush(stdout)
    if body.contains("Integration check") {
      if let shell = w.active {
        shell.send(txt: "clear; git status -sb; echo $((126 * 3))\r")
        await pause(600)
        print(
          "shell", shell.frame, await shell.currentFolder() == w.folder,
          String(decoding: shell.getBufferAsData(), as: UTF8.self).contains("378"))
      }
      await pause(600)
      if let shot = try? await w.web.takeSnapshot(configuration: nil),
        let root = w.window?.contentView,
        let rep = root.bitmapImageRepForCachingDisplay(in: root.bounds)
      {
        root.cacheDisplay(in: root.bounds, to: rep)
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
        if let shell = w.active, let ctx = NSGraphicsContext.current?.cgContext {
          let frame = shell.convert(shell.bounds, to: root)
          ctx.saveGState()
          ctx.translateBy(x: frame.minX, y: shell.isFlipped ? frame.maxY : frame.minY)
          if shell.isFlipped { ctx.scaleBy(x: 1, y: -1) }
          shell.draw(shell.bounds)
          ctx.restoreGState()
        }
        shot.draw(in: w.web.convert(w.web.bounds, to: root))
        NSGraphicsContext.restoreGraphicsState()
        try? rep.representation(using: .png, properties: [:])?.write(
          to: URL(fileURLWithPath: w.rex ? ".research/companion.png" : ".research/workspace.png"))
      }
      if !w.rex {
        w.active?.send(txt: "cd .git\r")
        await pause(500)
        w.newSplit()
        await pause(800)
        print("split", w.shells.count, await w.active?.currentFolder() == w.folder + "/.git")
        w.toggleShell()
        await pause(300)
        print("hide", w.web.frame.width, w.split.frame.width)
        w.toggleShell()
      }
      if body.contains("Local fixture"), w.target?.catalog.threads.count == 1 {
        w.focusAgent()
        print(
          await js(
            "(()=>{const e=document.querySelector('[contenteditable=true]');e.focus();return e.outerHTML.slice(0,230)})()"
          ))
        await pause(300)
        if let win = w.window {
          for c in "hello" {
            if let event = NSEvent.keyEvent(
              with: .keyDown, location: .zero, modifierFlags: [],
              timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: win.windowNumber,
              context: nil, characters: String(c), charactersIgnoringModifiers: String(c),
              isARepeat: false, keyCode: 4)
            {
              win.sendEvent(event)
            }
            await pause(60)
          }
        }
        await pause(500)
        print(await js("document.querySelector('[contenteditable=true]').innerText"))
        print(
          await js(
            "(()=>{let b=document.querySelector('button[aria-label=\"Submit message\"]');if(b&&!b.disabled){b.click();return 'sent'}return Array.from(document.querySelectorAll('button')).slice(-8).map(x=>x.ariaLabel).join(',')})()"
          ))
        await pause(2600)
        print(await js("String(document.querySelectorAll('table').length)"))
      }
      if !w.rex {
        w.shellHere()
        await pause(1300)
      }
      print(
        "shell here", w.shells.count, w.info.stringValue,
        await w.active?.currentFolder() == w.folder)
    }
    fflush(stdout)
    w.window?.close()
  }
#endif
