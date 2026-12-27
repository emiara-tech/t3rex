import Foundation
import WebKit

struct Problem: LocalizedError {
  let message: String
  init(_ message: String) { self.message = message }
  var errorDescription: String? { message }
}

struct Runtime: Decodable {
  let origin: String
  let pid: Int32
  let port: Int
  func checked() throws -> URL {
    guard pid > 0, kill(pid, 0) == 0, let u = URL(string: origin), u.scheme == "http",
      ["127.0.0.1", "[::1]"].contains(u.host), u.port == port, (1...65535).contains(port),
      u.user == nil, u.password == nil, u.query == nil, u.fragment == nil,
      ["", "/"].contains(u.path)
    else { throw Problem("Start T3 Code on this Mac, then retry.") }
    return u
  }
}
struct Catalog: Decodable {
  struct Project: Decodable {
    let id: String
    let workspaceRoot: String
  }
  struct Thread: Decodable {
    let id: String
    let projectId: String
    let title: String
    let worktreePath: String?
    let updatedAt: String
    let branch: String?
    let status: String
    struct Lineage: Decodable { let relationshipToParent: String? }
    let lineage: Lineage?
  }
  let projects: [Project]
  let threads: [Thread]
  func folder(_ thread: Thread) -> String? {
    thread.worktreePath ?? projects.first { $0.id == thread.projectId }?.workspaceRoot
  }
  func matches(_ cwd: String) -> [Thread] {
    let paths = projects.map(\.workspaceRoot) + threads.compactMap(\.worktreePath)
    guard
      let root = paths.filter({ $0 == cwd || cwd.hasPrefix($0 + "/") }).max(by: {
        $0.count < $1.count
      })
    else { return [] }
    return threads.filter { folder($0) == root }.sorted { $0.updatedAt > $1.updatedAt }
  }
}
struct Target {
  let base: URL
  let environment: String
  let catalog: Catalog
  func link(_ id: String?) -> URL {
    guard let id else { return base }
    return base.appendingPathComponent(environment).appendingPathComponent(id)
  }
  func thread(for url: URL?) -> Catalog.Thread? {
    guard let url, url.pathComponents.dropFirst().first == environment else { return nil }
    return catalog.threads.first { $0.id == url.lastPathComponent }
  }
}

private final class LocalOnly: NSObject, URLSessionTaskDelegate {
  func urlSession(
    _ session: URLSession, task: URLSessionTask,
    willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
    completionHandler: @escaping (URLRequest?) -> Void
  ) { completionHandler(nil) }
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

@MainActor final class Server {
  let home: URL
  let store: WKWebsiteDataStore
  private var http: URLSession
  init(home: URL, temporary: Bool) {
    self.home = home
    store = temporary ? .nonPersistent() : .default()
    let config = URLSessionConfiguration.ephemeral
    config.timeoutIntervalForRequest = 8
    config.httpShouldSetCookies = false
    config.httpCookieStorage = nil
    http = URLSession(configuration: config, delegate: LocalOnly(), delegateQueue: nil)
  }
  func runtime() throws -> URL {
    guard
      let data = try? Data(contentsOf: home.appendingPathComponent("userdata/server-runtime.json")),
      let r = try? JSONDecoder().decode(Runtime.self, from: data)
    else { throw Problem("Open T3 Code on this Mac, then retry.") }
    return try r.checked()
  }
  func connect() async throws -> Target {
    let base = try runtime()
    let decoder = JSONDecoder()
    func request(_ path: String, cookie: HTTPCookie? = nil, body: Data? = nil) async throws -> (
      Data, HTTPURLResponse
    ) {
      var req = URLRequest(url: base.appendingPathComponent(path))
      req.setValue("2", forHTTPHeaderField: "x-t3-orchestration-protocol")
      if let cookie { req.setValue("\(cookie.name)=\(cookie.value)", forHTTPHeaderField: "Cookie") }
      if let body {
        req.httpMethod = "POST"
        req.httpBody = body
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
      }
      let (data, response) = try await http.data(for: req)
      guard let response = response as? HTTPURLResponse, response.statusCode == 200 else {
        throw Problem("T3 rejected \(path). Check the server version and retry.")
      }
      return (data, response)
    }
    struct Environment: Decodable { let environmentId: String }
    let env = try decoder.decode(
      Environment.self, from: try await request(".well-known/t3/environment").0)
    struct Session: Decodable {
      let authenticated: Bool
      struct Auth: Decodable { let sessionCookieName: String }
      let auth: Auth?
    }
    let session = try decoder.decode(Session.self, from: try await request("api/auth/session").0)
    let jar = store.httpCookieStore
    let cookies = await jar.allCookies()
    var cookie = cookies.first {
      $0.domain == base.host && $0.name == session.auth?.sessionCookieName
    }
    if let old = cookie {
      let state = try decoder.decode(
        Session.self, from: try await request("api/auth/session", cookie: old).0)
      if !state.authenticated { cookie = nil }
    }
    if cookie == nil {
      let user = FileManager.default.homeDirectoryForCurrentUser.path
      let bins = [
        user + "/.t3/bin/t3", user + "/.local/bin/t3", "/opt/homebrew/bin/t3", "/usr/local/bin/t3",
      ]
      guard let cli = bins.first(where: { FileManager.default.isExecutableFile(atPath: $0) }) else {
        throw Problem("Install the t3 CLI from T3 Code.")
      }
      let scopes = [
        "orchestration:read", "orchestration:operate", "filesystem:read", "terminal:read",
        "terminal:operate",
      ]
      let args =
        [
          "auth", "pairing", "create", "--base-dir", home.path, "--label", "t3rex prototype",
          "--ttl", "60s", "--json",
        ] + scopes.flatMap { ["--scope", $0] }
      struct Pair: Codable { let credential: String }
      let pair = try decoder.decode(Pair.self, from: try await execute(cli, args))
      guard try runtime() == base else { throw Problem("Server changed. Retry.") }
      let response = try await request("api/auth/browser-session", body: JSONEncoder().encode(pair))
        .1
      let fields = response.allHeaderFields as? [String: String] ?? [:]
      cookie = HTTPCookie.cookies(withResponseHeaderFields: fields, for: base).first {
        $0.isHTTPOnly && $0.name.hasPrefix("t3_session")
      }
      if let cookie { await jar.setCookie(cookie) }
    }
    guard let cookie else { throw Problem("No browser session returned by T3 Code.") }
    let catalog = try decoder.decode(
      Catalog.self, from: try await request("api/orchestration/shell", cookie: cookie).0)
    return Target(base: base, environment: env.environmentId, catalog: catalog)
  }
}
