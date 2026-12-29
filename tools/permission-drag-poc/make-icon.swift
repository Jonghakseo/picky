// Usage: make-icon.swift <repo root> <output.iconset>
import AppKit

let source = NSImage(contentsOfFile: CommandLine.arguments[1] + "/Picky/Assets.xcassets/AppIcon.appiconset/1024-mac.png")!
let output = CommandLine.arguments[2]
try FileManager.default.createDirectory(atPath: output, withIntermediateDirectories: true)
for (points, scale) in [(16, 1), (16, 2), (32, 1), (32, 2), (128, 1), (128, 2), (256, 1), (256, 2), (512, 1), (512, 2)] {
    let side = points * scale
    let bitmap = NSBitmapImageRep(
        bitmapDataPlanes: nil, pixelsWide: side, pixelsHigh: side, bitsPerSample: 8, samplesPerPixel: 4,
        hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0
    )!
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: bitmap)
    let unit = CGFloat(side)
    source.draw(in: CGRect(x: 0, y: 0, width: unit, height: unit))
    let badge = CGRect(x: unit * 0.1, y: unit * 0.08, width: unit * 0.8, height: unit * 0.3)
    NSColor.systemOrange.setFill()
    NSBezierPath(roundedRect: badge, xRadius: unit * 0.08, yRadius: unit * 0.08).fill()
    let text = NSAttributedString(string: "POC", attributes: [
        .font: NSFont.systemFont(ofSize: unit * 0.24, weight: .heavy), .foregroundColor: NSColor.white
    ])
    text.draw(at: CGPoint(x: badge.midX - text.size().width / 2, y: badge.midY - text.size().height / 2))
    NSGraphicsContext.restoreGraphicsState()
    let suffix = scale == 2 ? "@2x" : ""
    try bitmap.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: "\(output)/icon_\(points)x\(points)\(suffix).png"))
}
