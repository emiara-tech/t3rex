// Foundation-only stand-in for the five AppKit properties read by the converter.
import Foundation

struct NSBitmapImageRep {
  let pixelsWide = 2
  let pixelsHigh = 2
  let bytesPerRow = 10
  let bitsPerPixel = 32
  let bitmapData: UnsafeMutablePointer<UInt8>?
}

enum Trace {
  static func verify() {
    var pixels: [UInt8] = [
      255, 0, 0, 255, 0, 255, 0, 255, 94, 94,
      0, 0, 255, 255, 255, 255, 255, 255, 94, 94,
    ]
    pixels.withUnsafeMutableBufferPointer { buffer in
      let image = NSBitmapImageRep(bitmapData: buffer.baseAddress)
      precondition(luma(image) == Data([53, 182, 18, 255]))
    }
    precondition(luma(NSBitmapImageRep(bitmapData: nil)) == Data(count: 4))
  }
  // The test inserts the actual pinned luma method below.
  // INSERT
}

Trace.verify()
