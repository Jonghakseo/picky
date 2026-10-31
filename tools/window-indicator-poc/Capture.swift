import AppKit
import ScreenCaptureKit

// capture <out.png> x y w h : ScreenCaptureKit screenshot of a CG rect (points, top-left of the primary display).
// A rect that spans displays is split, one file per display (<out>-d<displayID>.png).
@main struct CaptureMain {
    static func main() async throws {
        let a = CommandLine.arguments
        let out = a[1]
        let rect = CGRect(x: Double(a[2])!, y: Double(a[3])!, width: Double(a[4])!, height: Double(a[5])!)
        let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
        var parts: [(CGDirectDisplayID, CGImage)] = []
        for display in content.displays {
            let bounds = CGDisplayBounds(display.displayID) // CG global points
            let part = bounds.intersection(rect)
            guard !part.isNull, part.width > 1, part.height > 1 else { continue }
            let filter = SCContentFilter(display: display, excludingWindows: [])
            let config = SCStreamConfiguration()
            config.sourceRect = part.offsetBy(dx: -bounds.minX, dy: -bounds.minY)
            config.width = Int(part.width)
            config.height = Int(part.height)
            config.showsCursor = false
            let image = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: config)
            parts.append((display.displayID, image))
        }
        for (id, image) in parts {
            let path = parts.count == 1 ? out : out.replacingOccurrences(of: ".png", with: "-d\(id).png")
            let rep = NSBitmapImageRep(cgImage: image)
            try rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: path))
            print("shot", (path as NSString).lastPathComponent)
        }
    }
}
