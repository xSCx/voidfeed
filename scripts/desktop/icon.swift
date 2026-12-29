import AppKit

let directory = URL(fileURLWithPath: CommandLine.arguments[1])
for size in [16, 32, 128, 256, 512] {
    for scale in [1, 2] {
        let n = size * scale
        let image = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: n, pixelsHigh: n, bitsPerSample: 8,
                                    samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB,
                                    bytesPerRow: 0, bitsPerPixel: 0)!
        NSGraphicsContext.saveGraphicsState()
        let context = NSGraphicsContext(bitmapImageRep: image)!
        NSGraphicsContext.current = context
        context.cgContext.scaleBy(x: CGFloat(n)/1024, y: CGFloat(n)/1024)
        let tile = NSBezierPath(roundedRect: NSRect(x: 94, y: 94, width: 836, height: 836), xRadius: 193, yRadius: 193)
        NSGradient(starting: NSColor(white: 0.17, alpha: 1), ending: NSColor(white: 0.02, alpha: 1))!.draw(in: tile, angle: -90)
        NSColor(white: 0.3, alpha: 1).setStroke()
        tile.lineWidth = 5
        tile.stroke()
        let mark = NSBezierPath()
        mark.move(to: NSPoint(x: 307, y: 686))
        mark.line(to: NSPoint(x: 487, y: 305))
        mark.line(to: NSPoint(x: 617, y: 580))
        mark.lineJoinStyle = .round
        mark.lineCapStyle = .round
        mark.lineWidth = 104
        NSColor(white: 0.96, alpha: 1).setStroke()
        mark.stroke()
        NSColor(srgbRed: 0.96, green: 0.67, blue: 0.22, alpha: 1).setFill()
        NSBezierPath(ovalIn: NSRect(x: 614, y: 650, width: 134, height: 134)).fill()
        NSGraphicsContext.restoreGraphicsState()
        let name = "icon_\(size)x\(size)" + (scale == 2 ? "@2x" : "") + ".png"
        try image.representation(using: .png, properties: [:])!.write(to: directory.appendingPathComponent(name))
    }
}
