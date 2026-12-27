import Foundation

enum Kind: String, Codable { case shell, agent }
enum Place: String { case tab, split, below }
enum Direction: String {
  case left = "h"
  case down = "j"
  case up = "k"
  case right = "l"
  var side: Bool { self == .left || self == .right }
  var sign: CGFloat { self == .left || self == .up ? -1 : 1 }
}

final class Block: Codable {
  let id: UUID
  let kind: Kind
  var folder: String
  var thread: String?
  var label: String
  init(_ kind: Kind, _ folder: String, _ thread: String? = nil) {
    id = UUID()
    self.kind = kind
    self.folder = folder
    self.thread = thread
    label = kind == .agent ? "New agent" : URL(fileURLWithPath: folder).lastPathComponent
  }
}

struct Geometry {
  var frames: [UUID: CGRect] = [:]
  var dividers: [UUID: (frame: CGRect, bounds: CGRect, side: Bool)] = [:]
  func neighbor(_ source: UUID, _ direction: Direction) -> UUID? {
    guard let a = frames[source] else { return nil }
    var distance = CGFloat.infinity
    var candidate: UUID?
    for (key, b) in frames where key != source {
      let gap: CGFloat
      let offset: CGFloat
      let overlap: CGFloat
      if direction.side {
        gap = direction == .left ? a.minX - b.maxX : b.minX - a.maxX
        offset = abs(b.midY - a.midY)
        overlap = min(a.maxY, b.maxY) - max(a.minY, b.minY)
      } else {
        gap = direction == .up ? a.minY - b.maxY : b.minY - a.maxY
        offset = abs(b.midX - a.midX)
        overlap = min(a.maxX, b.maxX) - max(a.minX, b.minX)
      }
      guard gap >= -0.5, overlap > 0 else { continue }
      let score = gap * 10000 + offset + (direction.side ? b.minY : b.minX) / 100000
      if score < distance {
        distance = score
        candidate = key
      }
    }
    return candidate
  }
}

// Layout lives independently of AppKit so a move, tab change or zoom never recreates a block.
indirect enum Layout: Codable {
  case leaf(Block)
  case pair(UUID, Bool, CGFloat, Layout, Layout)
  var blocks: [Block] {
    switch self {
    case .leaf(let b): return [b]
    case .pair(_, _, _, let a, let b): return a.blocks + b.blocks
    }
  }
  func replacing(_ id: UUID, with replacement: Layout?) -> Layout? {
    switch self {
    case .leaf(let b): return b.id == id ? replacement : self
    case .pair(let key, let side, let ratio, let a, let b):
      guard let left = a.replacing(id, with: replacement) else { return b }
      guard let right = b.replacing(id, with: replacement) else { return a }
      return .pair(key, side, ratio, left, right)
    }
  }
  func adjusted(_ key: UUID, _ value: CGFloat) -> Layout {
    guard case .pair(let id, let side, let ratio, let a, let b) = self else { return self }
    if key == id { return .pair(id, side, min(0.92, max(0.08, value)), a, b) }
    return .pair(id, side, ratio, a.adjusted(key, value), b.adjusted(key, value))
  }
  func divider(near block: UUID, side: Bool) -> UUID? {
    guard case .pair(let id, let axis, _, let a, let b) = self else { return nil }
    let child = a.blocks.contains { $0.id == block } ? a : b
    return child.divider(near: block, side: side) ?? (side == axis ? id : nil)
  }
  func arrange(_ rect: CGRect, into g: inout Geometry) {
    switch self {
    case .leaf(let b): g.frames[b.id] = rect
    case .pair(let key, let side, let ratio, let a, let b):
      let extent = side ? rect.width : rect.height
      let space = max(0, extent - 5)
      let lower = min(space * 0.5, side ? 280 : 175)
      let cut = min(space - lower, max(lower, (space * ratio).rounded()))
      let edge: CGRectEdge = side ? .minXEdge : .minYEdge
      let (left, rest) = rect.divided(atDistance: cut, from: edge)
      let (bar, right) = rest.divided(atDistance: 5, from: edge)
      g.dividers[key] = (bar, rect, side)
      a.arrange(left, into: &g)
      b.arrange(right, into: &g)
    }
  }
}

final class Tab: Codable {
  let id: UUID
  var layout: Layout
  var focused: UUID
  var zoom = false
  var name: String?
  init(_ block: Block) {
    id = UUID()
    layout = .leaf(block)
    focused = block.id
  }
  var current: Block { layout.blocks.first { $0.id == focused } ?? layout.blocks[0] }
  func split(_ next: Block, beside anchor: Block, side: Bool) {
    guard layout.blocks.contains(where: { $0 === anchor }) else { return }
    let ratio: CGFloat =
      side && next.kind != anchor.kind ? (next.kind == .agent ? 0.43 : 0.57) : 0.5
    layout = layout.replacing(
      anchor.id, with: .pair(UUID(), side, ratio, .leaf(anchor), .leaf(next)))!
    focused = next.id
    zoom = false
  }
  func swap() {
    guard case .pair(let key, let side, let ratio, let a, let b) = layout else { return }
    layout = .pair(key, side, 1 - ratio, b, a)
  }
  func take(_ id: UUID) -> Block? {
    guard let b = layout.blocks.first(where: { $0.id == id }),
      let remaining = layout.replacing(id, with: nil)
    else { return nil }
    layout = remaining
    if focused == id { focused = remaining.blocks.last!.id }
    zoom = false
    return b
  }
  func frames(_ size: CGSize, unzoomed: Bool = false) -> Geometry {
    var result = Geometry()
    let showing: Layout = zoom && !unzoomed ? .leaf(current) : layout
    showing.arrange(CGRect(origin: .zero, size: size), into: &result)
    return result
  }
}
final class Session: Codable {
  let id: UUID
  let root: String
  var label: String
  var tabs: [Tab]
  var index = 0
  var active: Tab { tabs[index] }
  init(_ root: String) {
    self.id = UUID()
    self.root = root
    self.label = URL(fileURLWithPath: root).lastPathComponent
    tabs = [Tab(Block(.shell, root))]
  }
  func add(_ b: Block) {
    index += 1
    tabs.insert(Tab(b), at: index)
  }
  func remove(_ b: Block) {
    guard let n = tabs.firstIndex(where: { $0.layout.blocks.contains(where: { $0 === b }) }) else {
      return
    }
    if tabs[n].take(b.id) == nil {
      tabs.remove(at: n)
      if n < index || index == tabs.count { index = max(0, index - 1) }
    }
  }
}
final class Book: Codable {
  var sessions = [Session]()
  var index = 0
  var session: Session { sessions[index] }
  var tab: Tab { session.active }
  var all: [Block] { sessions.flatMap { $0.tabs.flatMap { $0.layout.blocks } } }
  func locate(_ id: UUID) -> (Session, Tab, Block)? {
    for s in sessions {
      for t in s.tabs {
        if let b = t.layout.blocks.first(where: { $0.id == id }) { return (s, t, b) }
      }
    }
    return nil
  }
  @discardableResult func focus(_ id: UUID) -> Bool {
    guard let (s, t, _) = locate(id) else { return false }
    index = sessions.firstIndex { $0 === s }!
    s.index = s.tabs.firstIndex { $0 === t }!
    t.focused = id
    return true
  }
  func open(_ path: String) {
    if let found = sessions.firstIndex(where: { $0.root == path }) {
      index = found
      return
    }
    sessions.append(Session(path))
    index = sessions.count - 1
  }
  func remove(_ b: Block) {
    guard let (s, _, _) = locate(b.id) else { return }
    s.remove(b)
    if s.tabs.isEmpty, let n = sessions.firstIndex(where: { $0 === s }) {
      sessions.remove(at: n)
      if n < index || index == sessions.count { index = max(0, index - 1) }
    }
  }
}
