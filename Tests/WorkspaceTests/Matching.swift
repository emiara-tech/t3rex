import XCTest

@testable import T3Rex

final class Matching: XCTestCase {
  func testLocalOnly() throws {
    func check(_ origin: String) throws -> URL {
      try Runtime(origin: origin, pid: getpid(), port: 1234).checked()
    }
    XCTAssertEqual(try check("http://127.0.0.1:1234").port, 1234)
    for origin in [
      "http://localhost:1234", "https://example.org:1234", "http://127.0.0.1:1235",
      "http://127.0.0.1:1234/path",
    ] {
      XCTAssertThrowsError(try check(origin))
    }
  }
  func testProjectAndWorktree() {
    func thread(_ id: String, _ folder: String? = nil) -> Catalog.Thread {
      .init(
        id: id, projectId: "project", title: id, worktreePath: folder, updatedAt: id, branch: nil,
        status: "active", lineage: nil)
    }
    let catalog = Catalog(
      projects: [.init(id: "project", workspaceRoot: "/src/app")],
      threads: [thread("1"), thread("2", "/src/app/tree"), thread("3")])
    XCTAssertEqual(catalog.matches("/src/app/tree/folder").map(\.id), ["2"])
    XCTAssertEqual(catalog.matches("/src/app").map(\.id), ["3", "1"])
    XCTAssertTrue(catalog.matches("/src/apple").isEmpty)
  }
}
