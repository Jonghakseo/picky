import AppKit
import CoreGraphics

// Global coordinates: CG (top-left of the primary display, y down) and AppKit (bottom-left, y up).
var primaryHeight: CGFloat { NSScreen.screens.first?.frame.height ?? 0 }
func cgToAppKit(_ r: CGRect) -> CGRect { CGRect(x: r.minX, y: primaryHeight - r.maxY, width: r.width, height: r.height) }
func appKitToCG(_ r: CGRect) -> CGRect { CGRect(x: r.minX, y: primaryHeight - r.maxY, width: r.width, height: r.height) }

struct WinInfo: Codable {
    let id: Int
    let pid: Int32
    let owner: String
    let name: String
    let bounds: CGRect // CG coordinates
    let layer: Int
    let onscreen: Bool
    let alpha: Double
}

func winInfo(_ d: [String: Any]) -> WinInfo? {
    guard let id = d[kCGWindowNumber as String] as? Int,
          let b = d[kCGWindowBounds as String] as? NSDictionary,
          let r = CGRect(dictionaryRepresentation: b) else { return nil }
    return WinInfo(
        id: id,
        pid: d[kCGWindowOwnerPID as String] as? Int32 ?? 0,
        owner: d[kCGWindowOwnerName as String] as? String ?? "?",
        name: d[kCGWindowName as String] as? String ?? "",
        bounds: r,
        layer: d[kCGWindowLayer as String] as? Int ?? -1,
        onscreen: d[kCGWindowIsOnscreen as String] as? Bool ?? false,
        alpha: d[kCGWindowAlpha as String] as? Double ?? 1
    )
}

func windowInfo(_ id: Int) -> WinInfo? {
    (CGWindowListCopyWindowInfo([.optionIncludingWindow], CGWindowID(id)) as? [[String: Any]])?.first.flatMap(winInfo)
}

/// Front to back.
func onscreenWindows() -> [WinInfo] {
    ((CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]]) ?? []).compactMap(winInfo)
}

func windowsAbove(_ id: Int) -> [WinInfo] {
    ((CGWindowListCopyWindowInfo([.optionOnScreenAboveWindow, .excludeDesktopElements], CGWindowID(id)) as? [[String: Any]]) ?? []).compactMap(winInfo)
}

let logQueue = DispatchQueue(label: "log")
final class JSONLog {
    let handle: FileHandle?
    init(path: String?) {
        if let path {
            FileManager.default.createFile(atPath: path, contents: nil)
            handle = FileHandle(forWritingAtPath: path)
        } else { handle = nil }
    }
    func write(_ event: String, _ fields: [String: Any] = [:]) {
        var obj = fields
        obj["t"] = Date().timeIntervalSince1970
        obj["event"] = event
        guard let data = try? JSONSerialization.data(withJSONObject: obj, options: [.sortedKeys]) else { return }
        logQueue.sync {
            handle?.write(data)
            handle?.write("\n".data(using: .utf8)!)
        }
    }
}

func rectDict(_ r: CGRect) -> [String: Double] {
    ["x": Double(r.minX), "y": Double(r.minY), "w": Double(r.width), "h": Double(r.height)]
}

/// Reads newline-separated commands from stdin on a background thread and runs them on the main thread.
func readCommands(_ handler: @escaping (String) -> Void) {
    Thread.detachNewThread {
        while let line = readLine() {
            let trimmed = line.trimmingCharacters(in: .whitespaces)
            guard !trimmed.isEmpty else { continue }
            DispatchQueue.main.async { handler(trimmed) }
        }
    }
}
