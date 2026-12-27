import XCTest

@testable import T3Rex

final class LayoutTests: XCTestCase {
  let size = CGSize(width: 1200, height: 900)
  func testRexLayout() {
    let a = Block(.shell, "/tmp")
    let b = Block(.agent, "/tmp", "thread")
    let c = Block(.shell, "/tmp")
    let tab = Tab(a)
    tab.split(b, beside: a, side: true)
    tab.split(c, beside: a, side: false)
    let normal = tab.frames(size)
    XCTAssertEqual(normal.neighbor(a.id, .down), c.id)
    XCTAssertEqual(normal.neighbor(c.id, .right), b.id)
    tab.focused = b.id
    tab.zoom = true
    XCTAssertEqual(tab.frames(size).frames, [b.id: CGRect(origin: .zero, size: size)])
    tab.zoom = false
    XCTAssertEqual(normal.frames, tab.frames(size).frames)
    tab.swap()
    XCTAssertTrue(tab.current === b)
    XCTAssertEqual(tab.frames(size).neighbor(a.id, .left), b.id)
    XCTAssertTrue(tab.take(b.id) === b)
    XCTAssertEqual(tab.frames(size).frames.count, 2)
    XCTAssertEqual(tab.frames(size).frames[a.id]?.width, size.width)
  }
  func testRestoration() throws {
    let book = Book()
    book.open("/tmp/first")
    let shell = book.tab.current
    book.open("/tmp/second")
    let chat = Block(.agent, "/tmp/second", "abc")
    book.session.add(chat)
    let saved = try JSONDecoder().decode(Book.self, from: JSONEncoder().encode(book))
    XCTAssertEqual(saved.tab.current.thread, "abc")
    XCTAssertTrue(saved.focus(shell.id))
    XCTAssertEqual(saved.session.root, "/tmp/first")
    saved.remove(saved.tab.current)
    XCTAssertEqual(saved.session.root, "/tmp/second")
    XCTAssertEqual(saved.tab.current.id, chat.id)
  }
  func testContainedLinks() throws {
    let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: dir) }
    let path = dir.appendingPathComponent("example file.swift")
    try Data().write(to: path)
    try FileManager.default.createSymbolicLink(
      at: dir.appendingPathComponent("link"), withDestinationURL: URL(fileURLWithPath: "/etc/hosts")
    )
    XCTAssertNotNil(localFile("./example%20file.swift:34", in: dir.path))
    XCTAssertNil(localFile("../", in: dir.path))
    XCTAssertNil(localFile("link", in: dir.path))
    XCTAssertNil(localFile("/etc/hosts", in: dir.path))
  }
}
