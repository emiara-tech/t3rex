import AppKit

let mint = NSColor(srgbRed: 0.56, green: 0.89, blue: 0.76, alpha: 1)
let ink = NSColor(srgbRed: 0.086, green: 0.09, blue: 0.098, alpha: 1)
let chrome = NSColor(srgbRed: 0.119, green: 0.126, blue: 0.14, alpha: 1)

class Flipped: NSView { override var isFlipped: Bool { true } }
final class Canvas: Flipped {
  var resized: (() -> Void)?
  override func setFrameSize(_ newSize: NSSize) {
    super.setFrameSize(newSize)
    resized?()
  }
}
final class DragBar: Flipped { override var mouseDownCanMoveWindow: Bool { true } }
final class Grip: NSView {
  var side = true
  var drag: ((NSPoint) -> Void)?
  override func resetCursorRects() {
    addCursorRect(bounds, cursor: side ? .resizeLeftRight : .resizeUpDown)
  }
  override func mouseDragged(with event: NSEvent) { drag?(event.locationInWindow) }
  override func mouseDown(with event: NSEvent) {
    layer?.backgroundColor = mint.withAlphaComponent(0.5).cgColor
  }
  override func mouseUp(with event: NSEvent) { layer?.backgroundColor = NSColor.clear.cgColor }
}

final class ActionButton: NSButton {
  var actionBlock: (() -> Void)?
  init(_ text: String, _ symbol: String?, _ help: String, _ f: @escaping () -> Void) {
    super.init(frame: .zero)
    actionBlock = f
    title = text
    toolTip = help
    target = self
    action = #selector(pressed)
    bezelStyle = .accessoryBarAction
    isBordered = false
    font = .systemFont(ofSize: 12, weight: .medium)
    contentTintColor = .secondaryLabelColor
    if let symbol {
      image = NSImage(systemSymbolName: symbol, accessibilityDescription: help)?
        .withSymbolConfiguration(.init(pointSize: 12, weight: .medium))
      imagePosition = text.isEmpty ? .imageOnly : .imageLeading
    }
    alignment = .center
    cell?.lineBreakMode = .byTruncatingTail
    wantsLayer = true
    layer?.cornerRadius = 7
  }
  required init?(coder: NSCoder) { fatalError() }
  @objc func pressed() { actionBlock?() }
}
final class Choice: NSMenuItem {
  let run: () -> Void
  init(_ label: String, _ key: String = "", _ run: @escaping () -> Void) {
    self.run = run
    super.init(title: label, action: #selector(fire), keyEquivalent: key)
    target = self
  }
  required init(coder: NSCoder) { fatalError() }
  @objc func fire() { run() }
}
extension NSMenu {
  @discardableResult func add(_ title: String, _ key: String = "", _ action: @escaping () -> Void)
    -> Choice
  {
    let item = Choice(title, key, action)
    addItem(item)
    return item
  }
  func show(_ anchor: NSView) {
    popUp(
      positioning: nil, at: .init(x: 0, y: anchor.isFlipped ? anchor.bounds.maxY + 5 : -5),
      in: anchor)
  }
}

final class Tile: Flipped {
  let block: Block
  var shell: Shell?
  var agent: Agent?
  let caption = NSTextField(labelWithString: "")
  let closeButton = ActionButton("", "xmark", "Close pane") {}
  var close: (() -> Void)?
  var split = false
  init(_ block: Block, bridge: Bridge, draft: String) {
    self.block = block
    super.init(frame: NSRect(x: 0, y: 0, width: 700, height: 580))
    wantsLayer = true
    layer?.backgroundColor = ink.cgColor
    if block.kind == .shell {
      let s = Shell(block.folder)
      shell = s
      addSubview(s)
    } else {
      let a = Agent(block, bridge: bridge, draft: draft)
      agent = a
      addSubview(a.web)
    }
    caption.font = .systemFont(ofSize: 11.5, weight: .medium)
    caption.lineBreakMode = .byTruncatingMiddle
    closeButton.actionBlock = { [weak self] in self?.close?() }
    addSubview(caption)
    addSubview(closeButton)
  }
  required init?(coder: NSCoder) { fatalError() }
  func appear(_ rect: CGRect, split: Bool, active: Bool) {
    self.split = split
    frame = rect
    let top: CGFloat = split ? 28 : 0
    caption.isHidden = !split
    closeButton.isHidden = !split
    caption.stringValue = (block.kind == .shell ? "❯  " : "✦  ") + block.label
    caption.toolTip = block.folder
    caption.textColor = active ? mint : .secondaryLabelColor
    caption.frame = CGRect(x: 12, y: 6, width: max(0, rect.width - 50), height: 18)
    closeButton.frame = CGRect(x: rect.width - 29, y: 3, width: 22, height: 22)
    layer?.cornerRadius = split ? 8 : 0
    layer?.borderWidth = split ? 1 : 0
    layer?.borderColor =
      (active ? mint.withAlphaComponent(0.42) : NSColor.white.withAlphaComponent(0.075)).cgColor
    let r = CGRect(
      x: 1, y: top + 1, width: max(1, rect.width - 2), height: max(1, rect.height - top - 2))
    shell?.frame = r.insetBy(dx: min(12, r.width / 4), dy: min(9, r.height / 4))
    agent?.web.frame = r
  }
  func activate() {
    if let shell { window?.makeFirstResponder(shell) } else { agent?.focus() }
  }
  func end(_ permanent: Bool) {
    shell?.stop(end: permanent)
    agent?.close()
    removeFromSuperview()
  }
}
