import AppKit
import WebKit

enum Paths {
  static let assets = Bundle.main.resourceURL!
  #if TRIAL
    static let storage = URL(fileURLWithPath: ProcessInfo.processInfo.environment["T3CODE_HOME"]!)
      .appendingPathComponent("Studio")
    static let server =
      "t3rex-check-"
      + storage.deletingLastPathComponent().deletingLastPathComponent().lastPathComponent
  #else
    static let server = "t3rex-studio"
    static let storage = FileManager.default.urls(
      for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent(
        "T3Rex", isDirectory: true)
  #endif
  static let inbox = storage.appendingPathComponent("Inbox", isDirectory: true)
  static let state = storage.appendingPathComponent("Sessions.json")
  static func tool(_ name: String) -> String? {
    ["/opt/homebrew/bin/", "/usr/local/bin/"].map { $0 + name }.first {
      FileManager.default.isExecutableFile(atPath: $0)
    }
  }
  static let tmux = tool("tmux")
}

typealias Message = [String: Any]
@MainActor final class Bridge {
  private var process: Process?
  private var output: FileHandle?
  private let writes = DispatchQueue(label: "T3Rex.bridge.input")
  var receive: ((UUID, Message) -> Void)?
  var crashed: (() -> Void)?
  func launch() throws {
    if process != nil { return }
    guard let node = Paths.tool("node") else {
      throw Problem("Install Node 22.18 or newer to connect to T3 Code.")
    }
    let task = Process()
    let input = Pipe()
    let out = Pipe()
    task.executableURL = URL(fileURLWithPath: node)
    task.arguments = [Paths.assets.appendingPathComponent("bridge.cjs").path]
    task.currentDirectoryURL = Paths.assets
    task.standardInput = input
    task.standardOutput = out
    var env = ProcessInfo.processInfo.environment
    env["PATH"] = "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
    env.removeValue(forKey: "NODE_OPTIONS")
    task.environment = env
    try task.run()
    process = task
    output = input.fileHandleForWriting
    let reader = out.fileHandleForReading
    DispatchQueue.global(qos: .userInitiated).async { [weak self] in
      var buffer = Data()
      while true {
        let chunk = reader.availableData
        if chunk.isEmpty { break }
        buffer.append(chunk)
        while let end = buffer.firstIndex(of: 10) {
          let line = buffer[..<end]
          buffer.removeSubrange(...end)
          guard let data = try? JSONSerialization.jsonObject(with: line) as? Message,
            let id = (data["id"] as? String).flatMap(UUID.init(uuidString:))
          else { continue }
          DispatchQueue.main.async { [weak self] in self?.receive?(id, data) }
        }
      }
      DispatchQueue.main.async { [weak self] in
        guard let self, self.process === task else { return }
        self.process = nil
        self.output = nil
        self.crashed?()
      }
    }
  }
  func send(_ id: UUID, _ data: Message) {
    guard let output else { return }
    var packet = data
    packet["id"] = id.uuidString
    guard var bytes = try? JSONSerialization.data(withJSONObject: packet) else { return }
    bytes.append(10)
    let line = bytes
    writes.async { try? output.write(contentsOf: line) }
  }
  func shutdown() {
    process = nil
    if let stream = output { writes.async { try? stream.close() } }
    output = nil
  }
}

@MainActor final class Agent: NSObject, WKScriptMessageHandler, WKNavigationDelegate, WKUIDelegate {
  let web: WKWebView
  let block: Block
  let bridge: Bridge
  var ready = false
  var showHistory = false
  var hasText = false
  var draft: String
  var status = "Connecting"
  var onChange: (() -> Void)?
  var onOpen: ((String) -> Void)?
  var onShell: (() -> Void)?
  init(_ block: Block, bridge: Bridge, draft: String) {
    self.block = block
    self.bridge = bridge
    self.draft = draft
    hasText = !draft.isEmpty
    let config = WKWebViewConfiguration()
    config.setURLSchemeHandler(Images(block), forURLScheme: "t3rex-image")
    config.websiteDataStore = .nonPersistent()
    web = WKWebView(frame: .init(x: 0, y: 0, width: 700, height: 550), configuration: config)
    super.init()
    web.navigationDelegate = self
    web.uiDelegate = self
    web.underPageBackgroundColor = NSColor(white: 0.09, alpha: 1)
    config.userContentController.add(self, name: "agent")
    load()
  }
  func load() {
    ready = false
    let dir = Paths.assets.appendingPathComponent("ui")
    web.loadFileURL(dir.appendingPathComponent("chat.html"), allowingReadAccessTo: dir)
  }
  func attach() {
    do { try bridge.launch() } catch {
      receive(["kind": "offline", "message": error.localizedDescription])
      return
    }
    bridge.send(block.id, ["kind": "open", "folder": block.folder, "thread": block.thread ?? ""])
  }
  func close() {
    web.configuration.userContentController.removeScriptMessageHandler(forName: "agent")
    web.stopLoading()
    bridge.send(block.id, ["kind": "close"])
  }
  func display(_ data: Message) {
    guard ready else { return }
    web.callAsyncJavaScript(
      "window.receive(packet)", arguments: ["packet": data], in: nil, in: .page,
      completionHandler: nil)
  }
  func receive(_ data: Message) {
    switch data["kind"] as? String {
    case "open":
      if let t = data["thread"] as? String { onOpen?(t) }
      return
    case "state":
      if showHistory {
        showHistory = false
        DispatchQueue.main.async { [weak self] in self?.display(["kind": "history"]) }
      }
      let before = [block.label, block.folder, block.thread ?? "", status]
      block.label = data["title"] as? String ?? block.label
      block.folder = data["path"] as? String ?? block.folder
      block.thread = data["thread"] as? String
      status = data["status"] as? String ?? ""
      if before != [block.label, block.folder, block.thread ?? "", status] { onChange?() }
    case "offline":
      status = "Offline"
      onChange?()
    default: break
    }
    display(data)
  }
  func focus() {
    web.window?.makeFirstResponder(web)
    display(["kind": "focus"])
  }
  func userContentController(
    _ userContentController: WKUserContentController, didReceive message: WKScriptMessage
  ) {
    guard message.frameInfo.isMainFrame, message.webView === web,
      let data = message.body as? Message,
      let kind = data["kind"] as? String
    else { return }
    switch kind {
    case "ready":
      ready = true
      attach()
      if !draft.isEmpty {
        display(["kind": "insert", "text": draft])
        draft = ""
      }
      if let first = web.window?.firstResponder as? NSView,
        first === web || first.isDescendant(of: web)
      {
        focus()
      }
    case "draft": hasText = data["hasText"] as? Bool ?? false
    case "shell": onShell?()
    case "openThread": if let t = data["thread"] as? String, !t.isEmpty { onOpen?(t) }
    case "copy":
      if let text = data["text"] as? String {
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(text, forType: .string)
      }
    case "reveal":
      guard let path = data["path"] as? String, let file = localFile(path, in: block.folder) else {
        NSSound.beep()
        return
      }
      NSWorkspace.shared.activateFileViewerSelecting([file])
    case "retry": attach()
    case "send", "steer", "fork", "model", "delegate", "mode", "runtime", "approve", "register",
      "older", "stop":
      bridge.send(block.id, data)
    default: break
    }
  }
  func webView(
    _ view: WKWebView, decidePolicyFor action: WKNavigationAction,
    decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
  ) {
    let url = action.request.url
    if url?.standardizedFileURL
      == Paths.assets.appendingPathComponent("ui/chat.html").standardizedFileURL
      && action.navigationType == .other
    {
      decisionHandler(.allow)
      return
    }
    if action.navigationType == .linkActivated, let url, ["https", "http"].contains(url.scheme) {
      NSWorkspace.shared.open(url)
    }
    decisionHandler(.cancel)
  }
  func webView(
    _ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
    initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void
  ) {
    let alert = NSAlert()
    alert.messageText = message
    alert.addButton(withTitle: "Cancel")
    alert.addButton(withTitle: "Stop")
    completionHandler(alert.runModal() == .alertSecondButtonReturn)
  }
  func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { load() }
}

func localFile(_ href: String, in folder: String) -> URL? {
  let root = URL(fileURLWithPath: folder, isDirectory: true).resolvingSymlinksInPath()
  let path = (href.removingPercentEncoding ?? href).replacingOccurrences(
    of: #"(:\d+(:\d+)?|#L\d+(-L?\d+)?)$"#, with: "", options: .regularExpression)
  let item = URL(fileURLWithPath: path, relativeTo: root).standardizedFileURL
    .resolvingSymlinksInPath()
  guard item.path.hasPrefix(root.path + "/"), FileManager.default.fileExists(atPath: item.path)
  else { return nil }
  return item
}

// Only local raster images belonging to this pane's checkout are reachable.
// Remote Markdown never starts a network request in the chat web view.
@MainActor final class Images: NSObject, WKURLSchemeHandler {
  let block: Block
  init(_ block: Block) { self.block = block }
  func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
    let types = ["jpg": "jpeg", "jpeg": "jpeg", "png": "png", "gif": "gif", "webp": "webp"]
    guard let url = task.request.url,
      let path = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first?.value,
      let file = localFile(path, in: block.folder),
      let subtype = types[file.pathExtension.lowercased()],
      let info = try? file.resourceValues(forKeys: [.fileSizeKey, .isRegularFileKey]),
      info.isRegularFile == true, (info.fileSize ?? Int.max) <= 8 * 1024 * 1024,
      let data = try? Data(contentsOf: file)
    else {
      task.didFailWithError(URLError(.resourceUnavailable))
      return
    }
    task.didReceive(
      URLResponse(
        url: url, mimeType: "image/" + subtype, expectedContentLength: data.count,
        textEncodingName: nil))
    task.didReceive(data)
    task.didFinish()
  }
  func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {}
}
