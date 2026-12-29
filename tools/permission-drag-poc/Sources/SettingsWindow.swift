import AppKit
import ApplicationServices
import CoreGraphics

/// Where the System Settings window is, read from the public window list.
/// Bounds, owner and order need no permission; only window titles would.
struct SettingsWindowState: Equatable {
    var number: Int
    /// AppKit global coordinates.
    var frame: CGRect
}

@MainActor
enum SettingsWindowLocator {
    nonisolated static let bundleIdentifier = "com.apple.systempreferences"

    static var runningApplication: NSRunningApplication? {
        NSRunningApplication.runningApplications(withBundleIdentifier: bundleIdentifier).first { !$0.isTerminated }
    }

    /// The front-to-back scan. It also tells whether `accessory` sits directly on the settings window.
    static func scan(accessory: Int?) -> (window: SettingsWindowState, accessoryIsAbove: Bool)? {
        // Test switch for the fallback panel; a Mac where the window cannot be found is hard to stage.
        guard !CommandLine.arguments.contains("--hide-settings-window") else { return nil }
        guard let pid = runningApplication?.processIdentifier,
              let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]]
        else { return nil }
        var best: (state: SettingsWindowState, index: Int)?
        var accessoryIndex: Int?
        for (index, info) in list.enumerated() {
            guard let number = info[kCGWindowNumber as String] as? Int else { continue }
            if number == accessory { accessoryIndex = index }
            guard info[kCGWindowOwnerPID as String] as? pid_t == pid,
                  info[kCGWindowLayer as String] as? Int == 0,
                  let frame = frame(from: info), frame.width >= 500, frame.height >= 300 else { continue }
            if best == nil || frame.width * frame.height > best!.state.frame.width * best!.state.frame.height {
                best = (SettingsWindowState(number: number, frame: frame), index)
            }
        }
        guard let best else { return nil }
        // A window between the two (another app, or a sheet of System Settings) must cover the
        // panel only when it is meant to: directly above the settings window is the right place.
        return (best.state, accessoryIndex == best.index - 1)
    }

    /// Reads one known window; cheap enough for every display frame while the window moves.
    static func frame(of number: Int) -> CGRect? {
        var identifier = UnsafeRawPointer(bitPattern: UInt(number))
        guard let ids = CFArrayCreate(nil, &identifier, 1, nil),
              let info = (CGWindowListCreateDescriptionFromArray(ids) as? [[String: Any]])?.first,
              info[kCGWindowIsOnscreen as String] as? Bool == true else { return nil }
        return frame(from: info)
    }

    private static func frame(from info: [String: Any]) -> CGRect? {
        guard let bounds = info[kCGWindowBounds as String] as? NSDictionary,
              let rect = CGRect(dictionaryRepresentation: bounds) else { return nil }
        return flipped(rect)
    }

    /// Window-list and Accessibility coordinates start at the top left of the primary display.
    static func flipped(_ rect: CGRect) -> CGRect {
        let primaryHeight = NSScreen.screens.first?.frame.height ?? 0
        return CGRect(x: rect.minX, y: primaryHeight - rect.maxY, width: rect.width, height: rect.height)
    }
}

/// Optional precision: with the Accessibility grant the app list itself can be measured, so the
/// panel sits right below it. Without the grant this returns nil and the panel uses the window.
enum SettingsAppListReader {
    static func listFrame(pid: pid_t, windowFrame: CGRect) -> CGRect? {
        guard AXIsProcessTrusted() else { return nil }
        let app = AXUIElementCreateApplication(pid)
        AXUIElementSetMessagingTimeout(app, 0.5)
        guard let windows = value(app, kAXWindowsAttribute) as? [AXUIElement] else { return nil }
        var queue = windows
        var visited = 0
        while !queue.isEmpty, visited < 600 {
            let element = queue.removeFirst()
            visited += 1
            let role = value(element, kAXRoleAttribute) as? String
            if role == kAXOutlineRole || role == kAXTableRole, let frame = frame(element),
               frame.minX > windowFrame.minX + 150, frame.width > 200 {
                return frame
            }
            queue += value(element, kAXChildrenAttribute) as? [AXUIElement] ?? []
        }
        return nil
    }

    private static func value(_ element: AXUIElement, _ attribute: String) -> CFTypeRef? {
        var result: CFTypeRef?
        return AXUIElementCopyAttributeValue(element, attribute as CFString, &result) == .success ? result : nil
    }

    /// Top-left based, as Accessibility reports it.
    private static func frame(_ element: AXUIElement) -> CGRect? {
        guard let position = value(element, kAXPositionAttribute), let size = value(element, kAXSizeAttribute) else { return nil }
        var origin = CGPoint.zero
        var extent = CGSize.zero
        guard AXValueGetValue(position as! AXValue, .cgPoint, &origin),
              AXValueGetValue(size as! AXValue, .cgSize, &extent) else { return nil }
        return CGRect(origin: origin, size: extent)
    }
}
