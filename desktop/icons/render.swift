import AppKit
let size = NSSize(width: 512, height: 512)
let image = NSImage(size: size)
image.lockFocus()
NSColor(srgbRed: 0.055, green: 0.09, blue: 0.15, alpha: 1).setFill()
NSBezierPath(roundedRect: NSRect(x: 30, y: 30, width: 452, height: 452), xRadius: 98, yRadius: 98).fill()
let face = NSColor(srgbRed: 0.31, green: 0.91, blue: 0.68, alpha: 1)
let glyph = NSAttributedString(string: "♠︎", attributes: [.font: NSFont.systemFont(ofSize: 374), .foregroundColor: face])
glyph.draw(at: NSPoint(x: (512 - glyph.size().width) / 2, y: (512 - glyph.size().height) / 2))
image.unlockFocus()
let bitmap = NSBitmapImageRep(data: image.tiffRepresentation!)!
try bitmap.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: "icons/icon.png"))
