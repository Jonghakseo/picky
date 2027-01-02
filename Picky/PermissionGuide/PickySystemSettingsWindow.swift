//
//  PickySystemSettingsWindow.swift
//  Picky
//
//  Reads where System Settings is from the public window list. Bounds, owner, and order need no
//  permission, so this works before any grant.
//

import AppKit
import ApplicationServices

nonisolated enum PickySystemSettingsWindow {
    struct Window: Equatable {
        var number: Int
        /// AppKit global coordinates.
        var frame: CGRect
    }

    struct Scan: Equatable {
        var window: Window
        /// True when the accessory window sits directly on top of `window`.
        var isAccessoryAbove: Bool
    }

    static let bundleIdentifier = "com.apple.systempreferences"

    static var runningApplication: NSRunningApplication? {
        NSRunningApplication.runningApplications(withBundleIdentifier: bundleIdentifier).first { !$0.isTerminated }
    }

    @MainActor static func scan(accessory: Int?) -> Scan? {
        guard let pid = runningApplication?.processIdentifier,
              let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]]
        else { return nil }
        return scan(list, pid: pid, accessory: accessory, primaryHeight: primaryHeight)
    }

    /// `list` is ordered front to back. The largest normal window is the main one; sheets are smaller.
    static func scan(_ list: [[String: Any]], pid: pid_t, accessory: Int?, primaryHeight: CGFloat) -> Scan? {
        var main: (window: Window, index: Int)?
        var accessoryIndex: Int?
        for (index, info) in list.enumerated() {
            guard let number = info[kCGWindowNumber as String] as? Int else { continue }
            if number == accessory { accessoryIndex = index }
            guard info[kCGWindowOwnerPID as String] as? pid_t == pid,
                  info[kCGWindowLayer as String] as? Int == 0,
                  let frame = frame(info, primaryHeight: primaryHeight), frame.width >= 500, frame.height >= 300 else { continue }
            if let known = main?.window.frame, known.width * known.height >= frame.width * frame.height { continue }
            main = (Window(number: number, frame: frame), index)
        }
        return main.map { Scan(window: $0.window, isAccessoryAbove: accessoryIndex == $0.index - 1) }
    }

    /// One window alone, cheap enough to read on every display frame.
    @MainActor static func frame(of number: Int) -> CGRect? {
        var identifier = UnsafeRawPointer(bitPattern: UInt(number))
        guard let ids = CFArrayCreate(nil, &identifier, 1, nil),
              let info = (CGWindowListCreateDescriptionFromArray(ids) as? [[String: Any]])?.first,
              info[kCGWindowIsOnscreen as String] as? Bool == true else { return nil }
        return frame(info, primaryHeight: primaryHeight)
    }

    /// Needs the Accessibility grant. Takes and returns AppKit coordinates.
    @MainActor static func appListFrame(in window: CGRect) async -> CGRect? {
        guard let pid = runningApplication?.processIdentifier else { return nil }
        let height = primaryHeight
        // The Accessibility reads block on System Settings, so they must leave the main actor.
        // swiftlint:disable:next picky_task_detached_escape_hatch
        let list = await Task.detached { accessibilityListFrame(pid: pid, window: flipped(window, primaryHeight: height)) }.value
        return list.map { flipped($0, primaryHeight: height) }
    }

    @MainActor private static var primaryHeight: CGFloat { NSScreen.screens.first?.frame.height ?? 0 }

    private static func frame(_ info: [String: Any], primaryHeight: CGFloat) -> CGRect? {
        guard let bounds = info[kCGWindowBounds as String] as? NSDictionary,
              let rect = CGRect(dictionaryRepresentation: bounds) else { return nil }
        return flipped(rect, primaryHeight: primaryHeight)
    }

    /// The window list and Accessibility count from the top left of the primary display.
    private static func flipped(_ rect: CGRect, primaryHeight: CGFloat) -> CGRect {
        CGRect(x: rect.minX, y: primaryHeight - rect.maxY, width: rect.width, height: rect.height)
    }

    private static func accessibilityListFrame(pid: pid_t, window: CGRect) -> CGRect? {
        let app = AXUIElementCreateApplication(pid)
        AXUIElementSetMessagingTimeout(app, 0.5)
        var queue = attribute(app, kAXWindowsAttribute) as? [AXUIElement] ?? []
        var visited = 0
        while !queue.isEmpty, visited < 600 {
            let element = queue.removeFirst()
            visited += 1
            let role = attribute(element, kAXRoleAttribute) as? String
            // The first list right of the sidebar. Screen Recording has a second one for system audio.
            if role == kAXOutlineRole || role == kAXTableRole, let frame = elementFrame(element),
               frame.minX > window.minX + 150, frame.width > 200 {
                return frame
            }
            queue += attribute(element, kAXChildrenAttribute) as? [AXUIElement] ?? []
        }
        return nil
    }

    private static func attribute(_ element: AXUIElement, _ name: String) -> CFTypeRef? {
        var value: CFTypeRef?
        return AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success ? value : nil
    }

    private static func elementFrame(_ element: AXUIElement) -> CGRect? {
        guard let position = attribute(element, kAXPositionAttribute), CFGetTypeID(position) == AXValueGetTypeID(),
              let size = attribute(element, kAXSizeAttribute), CFGetTypeID(size) == AXValueGetTypeID() else { return nil }
        var origin = CGPoint.zero
        var extent = CGSize.zero
        // swiftlint:disable:next force_cast
        guard AXValueGetValue(position as! AXValue, .cgPoint, &origin), AXValueGetValue(size as! AXValue, .cgSize, &extent) else { return nil }
        return CGRect(origin: origin, size: extent)
    }
}

/// `CGPreflightScreenCaptureAccess` keeps answering false in the process that was running when the
/// user allowed Screen Recording, although capture works at once (macOS 14.8, 15.7, 26.6, 27.0).
/// The window list does follow the grant: macOS fills in the titles of other apps' windows.
nonisolated enum PickyScreenRecordingGrantEvidence {
    @MainActor static func isVisible() -> Bool {
        let owners = ["com.apple.dock", PickySystemSettingsWindow.bundleIdentifier]
            .flatMap(NSRunningApplication.runningApplications(withBundleIdentifier:)).map(\.processIdentifier)
        let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]] ?? []
        return isVisible(in: list, owners: Set(owners))
    }

    /// Only the given owners count, above the desktop level: the menu bar and the wallpaper (a
    /// Dock window below it) carry a title without the grant.
    static func isVisible(in list: [[String: Any]], owners: Set<pid_t>) -> Bool {
        list.contains { info in
            guard let owner = info[kCGWindowOwnerPID as String] as? pid_t, owners.contains(owner),
                  let layer = info[kCGWindowLayer as String] as? Int, layer >= 0,
                  let title = info[kCGWindowName as String] as? String else { return false }
            return !title.isEmpty
        }
    }
}
