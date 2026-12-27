import AppKit

// A terminal prompt inside a speech bubble, drawn at the requested backing scale.
let directory = URL(fileURLWithPath: CommandLine.arguments[1])
for points in [16, 32, 128, 256, 512] {
  for scale in 1...2 {
    let size = points * scale
    let image = NSBitmapImageRep(
      bitmapDataPlanes: nil, pixelsWide: size, pixelsHigh: size, bitsPerSample: 8,
      samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB,
      bytesPerRow: 0, bitsPerPixel: 0)!
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: image)
    let unit = CGFloat(size) / 1024
    NSGraphicsContext.current!.cgContext.scaleBy(x: unit, y: unit)
    let base = NSBezierPath(
      roundedRect: .init(x: 80, y: 80, width: 864, height: 864), xRadius: 198, yRadius: 198)
    NSGradient(starting: NSColor(white: 0.24, alpha: 1), ending: NSColor(white: 0.055, alpha: 1))!
      .draw(in: base, angle: -90)
    base.lineWidth = 6
    NSColor(white: 0.45, alpha: 0.8).setStroke()
    base.stroke()
    let bubble = NSBezierPath(
      roundedRect: .init(x: 186, y: 293, width: 652, height: 509), xRadius: 121, yRadius: 121)
    bubble.move(to: .init(x: 325, y: 335))
    bubble.line(to: .init(x: 310, y: 186))
    bubble.line(to: .init(x: 548, y: 335))
    bubble.close()
    NSGradient(
      starting: NSColor(srgbRed: 0.73, green: 1, blue: 0.87, alpha: 1),
      ending: NSColor(srgbRed: 0.22, green: 0.75, blue: 0.63, alpha: 1))!.draw(
        in: bubble, angle: -65)
    let prompt = NSBezierPath()
    prompt.move(to: .init(x: 341, y: 653))
    prompt.line(to: .init(x: 460, y: 547))
    prompt.line(to: .init(x: 341, y: 441))
    prompt.move(to: .init(x: 541, y: 441))
    prompt.line(to: .init(x: 682, y: 441))
    prompt.lineWidth = 68
    prompt.lineCapStyle = .round
    prompt.lineJoinStyle = .round
    NSColor(srgbRed: 0.055, green: 0.14, blue: 0.14, alpha: 1).setStroke()
    prompt.stroke()
    NSGraphicsContext.restoreGraphicsState()
    let file = "icon_\(points)x\(points)" + (scale == 2 ? "@2x" : "") + ".png"
    try image.representation(using: .png, properties: [:])!.write(
      to: directory.appendingPathComponent(file))
  }
}
