import AppKit
import SwiftTerm

struct Problem: LocalizedError {
  let message: String
  init(_ message: String) { self.message = message }
  var errorDescription: String? { message }
}
func execute(_ file: String, _ args: [String]) async throws -> Data {
  try await Task.detached {
    let proc = Process()
    let out = Pipe()
    proc.executableURL = URL(fileURLWithPath: file)
    proc.arguments = args
    proc.standardOutput = out
    proc.standardError = FileHandle.nullDevice
    proc.standardInput = FileHandle.nullDevice
    try proc.run()
    DispatchQueue.global().asyncAfter(deadline: .now() + 15) {
      if proc.isRunning { proc.terminate() }
    }
    let bytes = out.fileHandleForReading.readDataToEndOfFile()
    proc.waitUntilExit()
    guard proc.terminationStatus == 0 else {
      throw Problem(
        "Could not run \(proc.executableURL!.lastPathComponent). Check your local installation.")
    }
    return bytes
  }.value
}

final class Shell: LocalProcessTerminalView {
  let events = ShellEvents()
  var folder: String
  var onExit: ((Shell) -> Void)?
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
  var target = ""
  var persistent = false
  var onTitle: ((String) -> Void)?
  func start(_ block: Block) {
    let sh = ProcessInfo.processInfo.environment["SHELL"] ?? "/bin/zsh"
    let path =
      Paths.assets.appendingPathComponent("bin").path
      + ":/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
    let extras = [
      "PATH=" + path, "T3REX_INBOX=" + Paths.inbox.path, "T3REX_PANE=" + block.id.uuidString,
    ]
    let env = Terminal.getEnvironmentVariables() + ["SHELL=" + sh, "TERM_PROGRAM=T3Rex"] + extras
    let dir = FileManager.default.fileExists(atPath: folder) ? folder : NSHomeDirectory()
    target = "p" + block.id.uuidString.replacingOccurrences(of: "-", with: "")
    if let tmux = Paths.tmux {
      persistent = true
      var args = [
        "-L", Paths.server, "-f", Paths.assets.appendingPathComponent("tmux.conf").path,
        "new-session", "-A", "-s", target, "-c", dir,
      ]
      for value in extras { args += ["-e", value] }
      startProcess(executable: tmux, args: args, environment: env, currentDirectory: dir)
    } else {
      startProcess(executable: sh, args: ["-l"], environment: env, currentDirectory: dir)
    }
  }
  func currentFolder() async -> String {
    if let tmux = Paths.tmux, persistent {
      if let data = try? await execute(
        tmux,
        [
          "-L", Paths.server, "display-message", "-t", "=" + target + ":", "-p",
          "#{pane_current_path}",
        ]),
        let dir = String(data: data, encoding: .utf8)?.trimmingCharacters(in: .newlines),
        dir.hasPrefix("/")
      {
        folder = dir
      }
    } else {
      let pid = process.shellPid
      if pid > 0,
        let data = try? await execute(
          "/usr/sbin/lsof", ["-a", "-p", "\(pid)", "-d", "cwd", "-Fn"]),
        let line = String(decoding: data, as: UTF8.self).split(separator: "\n").first(where: {
          $0.hasPrefix("n/")
        })
      {
        folder = String(line.dropFirst())
      }
    }
    return folder
  }
  func stop(end: Bool) {
    onExit = nil
    onTitle = nil
    if end, persistent, let tmux = Paths.tmux {
      let kill = Process()
      kill.executableURL = URL(fileURLWithPath: tmux)
      kill.arguments = ["-L", Paths.server, "kill-session", "-t", "=" + target]
      kill.standardError = FileHandle.nullDevice
      try? kill.run()
    }
    terminate()
  }
}

final class ShellEvents: LocalProcessTerminalViewDelegate {
  weak var shell: Shell?
  func sizeChanged(source: LocalProcessTerminalView, newCols: Int, newRows: Int) {}
  func setTerminalTitle(source: LocalProcessTerminalView, title: String) { shell?.onTitle?(title) }
  func hostCurrentDirectoryUpdate(source: TerminalView, directory: String?) {
    if let directory, let url = URL(string: directory), url.isFileURL { shell?.folder = url.path }
  }
  func processTerminated(source: TerminalView, exitCode: Int32?) {
    if let shell { shell.onExit?(shell) }
  }
}
