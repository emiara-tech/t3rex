import AppKit
import ExactAppModules
import WebKit

final class StudioModule: ExactModule {
  override class var views: [String: ExactNativeFactory] {
    [StudioView.tag: StudioView.factory { _, events in StudioView(events: events) }]
  }
}

@MainActor
private final class StudioView: LocalStudio_StudioView {
  private let channel = Channel()
  private let page: WKWebView
  private let assets = Bundle.main.resourceURL!.appendingPathComponent("Studio")
  private let helper = Bundle.main.bundleURL.appendingPathComponent("Contents/Helpers/t3rex-core")
  private let writer = DispatchQueue(label: "tech.emiara.t3rex.input")
  private var input: FileHandle?
  private var process: Process?
  private var generation = UUID()
  private var closed = false

  override var view: NSView { page }
  override var keyView: NSView? { page }

  override init(events: ExactNativeEvents) {
    let configuration = WKWebViewConfiguration()
    configuration.websiteDataStore = .nonPersistent()
    configuration.preferences.javaScriptCanOpenWindowsAutomatically = false
    page = WKWebView(frame: .zero, configuration: configuration)
    super.init(events: events)
    page.underPageBackgroundColor = NSColor(srgbRed: 0.07, green: 0.08, blue: 0.1, alpha: 1)
    page.navigationDelegate = channel
    page.setAccessibilityLabel("Workspace panes")
    channel.owner = self
    configuration.userContentController.add(channel, name: "studio")
    load()
  }

  override func update(_ props: Props) {}

  func load() {
    guard !closed else { return }
    let document = assets.appendingPathComponent("workspace.html")
    guard let source = try? String(contentsOf: document, encoding: .utf8) else {
      try? emitStatus("Missing workspace assets. Rebuild the application.")
      return
    }
    page.loadHTMLString(source, baseURL: nil)
  }

  private func deliver(_ name: String, _ value: String = "") {
    guard !closed else { return }
    page.callAsyncJavaScript(
      "window.__native(channel, value)", arguments: ["channel": name, "value": value],
      in: nil, in: .page, completionHandler: nil)
  }

  override func perform(_ command: Command) throws {
    switch command {
    case .invoke(let name):
      page.window?.makeFirstResponder(page)
      deliver("command", name)
    }
  }

  private func chooseProject() {
    guard let window = page.window else { return }
    let panel = NSOpenPanel()
    panel.canChooseDirectories = true
    panel.canChooseFiles = false
    panel.prompt = "Open Session"
    panel.beginSheetModal(for: window) { [weak self] answer in
      if answer == .OK, let url = panel.url { self?.deliver("folder", url.path) }
      self?.page.window?.makeFirstResponder(self?.page)
    }
  }

  func receive(_ text: String, from view: WKWebView?) {
    guard !closed, view === page, text.utf8.count < 8_388_608 else { return }
    if text.first == "{" {
      guard let input, !text.contains("\n"), !text.contains("\r") else { return }
      let bytes = Data((text + "\n").utf8)
      writer.async { try? input.write(contentsOf: bytes) }
      return
    }
    let parts = text.split(separator: ":", maxSplits: 1, omittingEmptySubsequences: false)
    let value = parts.count > 1 ? String(parts[1]) : ""
    switch parts.first {
    case "ready":
      page.window?.makeFirstResponder(page)
      if process == nil { start() } else { receive("{\"op\":\"sync\"}", from: page) }
    case "retry": if process == nil { start() }
    case "reattach": if process == nil { start(resume: true) }
    case "session": try? emitSession(String(value.prefix(32)))
    case "status": try? emitStatus(String(value.prefix(100)))
    case "mode": try? emitMode(String(value.prefix(55)))
    case "open": chooseProject()
    case "copy":
      NSPasteboard.general.clearContents()
      NSPasteboard.general.setString(value, forType: .string)
    case "paste":
      let text = NSPasteboard.general.string(forType: .string) ?? ""
      deliver("paste", value + ":" + text)
    default: break
    }
  }

  private func start(resume: Bool = false) {
    let job = Process()
    let fromCore = Pipe()
    let toCore = Pipe()
    job.executableURL = helper
    job.arguments = [resume ? "reattach" : "studio"]
    if let folder = ProcessInfo.processInfo.arguments.dropFirst().first, folder.hasPrefix("/") {
      job.arguments?.append(folder)
    }
    job.standardInput = toCore
    job.standardOutput = fromCore
    job.currentDirectoryURL = assets
    var environment = ProcessInfo.processInfo.environment
    let search = environment["PATH"] ?? "/usr/bin:/bin"
    environment["PATH"] = "/opt/homebrew/bin:/usr/local/bin:" + search
    environment.removeValue(forKey: "NODE_OPTIONS")
    job.environment = environment
    do {
      try job.run()
    } catch {
      deliver("stopped", "Cannot start the workspace service. Rebuild T3Rex.")
      return
    }
    let output = toCore.fileHandleForWriting
    _ = fcntl(output.fileDescriptor, F_SETNOSIGPIPE, 1)
    input = output
    process = job
    let ticket = UUID()
    generation = ticket
    let stream = fromCore.fileHandleForReading
    // A bounded number of outstanding WebKit calls lets the pipe provide backpressure.
    DispatchQueue.global(qos: .userInitiated).async { [weak self] in
      let slots = DispatchSemaphore(value: 4)
      while true {
        // A pipe can remain live indefinitely without filling a 64 KiB read.
        let bytes = stream.availableData
        guard !bytes.isEmpty else { break }
        slots.wait()
        let chunk = bytes.base64EncodedString()
        DispatchQueue.main.async { [weak self] in
          guard let self, self.generation == ticket else {
            slots.signal()
            return
          }
          self.page.callAsyncJavaScript(
            "return await window.__native('data', chunk)", arguments: ["chunk": chunk], in: nil, in: .page
          ) { result in
            if case .failure(let error) = result,
              (error as NSError).code == WKError.javaScriptExceptionOccurred.rawValue {
              try? self.emitStatus("Workspace view could not process a message.")
            }
            slots.signal()
          }
        }
      }
      DispatchQueue.main.async { [weak self] in
        guard let self, self.generation == ticket else { return }
        self.stop()
        self.deliver("stopped", "Workspace service disconnected.")
      }
    }
  }

  private func stop() {
    generation = UUID()
    if let input { writer.async { try? input.close() } }
    input = nil
    process = nil
  }

  override func destroy() {
    closed = true
    channel.owner = nil
    page.configuration.userContentController.removeScriptMessageHandler(forName: "studio")
    page.stopLoading()
    stop()
  }
}

@MainActor
private final class Channel: NSObject, WKScriptMessageHandler, WKNavigationDelegate {
  weak var owner: StudioView?

  func userContentController(
    _ userContentController: WKUserContentController, didReceive message: WKScriptMessage
  ) {
    guard message.frameInfo.isMainFrame, let text = message.body as? String else { return }
    owner?.receive(text, from: message.webView)
  }

  func webView(
    _ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
    decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
  ) {
    let internalLoad = action.navigationType == .other && action.targetFrame?.isMainFrame == true
      && action.request.url?.absoluteString == "about:blank"
    decisionHandler(internalLoad ? .allow : .cancel)
  }

  func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { owner?.load() }
}
