//
//  PickyDeviceControlWindowOccluders.swift
//  Picky
//
//  Reads which windows cover a target window, so the mascot can tell whether an element is
//  visible without raising anything. AppKit side of `PickyDeviceControlMascotPlacement`, and the
//  window server reads behind the operated-window mark (`PickyDeviceControlWindowIndicatorController`).
//

import AppKit
import ApplicationServices
import CoreGraphics
import Foundation

enum PickyDeviceControlWindowOccluders {
    /// Frames (AX global coordinates) of the normal windows stacked above `windowID`, or nil when that
    /// window is not on screen (minimized, on another Space, or gone): there is nowhere to show anything.
    /// Picky's own windows (the overlay, the ring) never count as covering.
    static func framesAbove(windowID: Int, excludingPID ownPID: Int32 = ProcessInfo.processInfo.processIdentifier) -> [CGRect]? {
        let id = CGWindowID(windowID)
        guard let own = CGWindowListCopyWindowInfo([.optionIncludingWindow], id) as? [[String: Any]],
              own.first?[kCGWindowIsOnscreen as String] as? Bool == true,
              let above = CGWindowListCopyWindowInfo([.optionOnScreenAboveWindow, .excludeDesktopElements], id) as? [[String: Any]]
        else { return nil }
        return above.compactMap { info in
            guard (info[kCGWindowLayer as String] as? Int) == 0,
                  (info[kCGWindowAlpha as String] as? Double ?? 1) > 0,
                  (info[kCGWindowOwnerPID as String] as? Int32) != ownPID,
                  let bounds = info[kCGWindowBounds as String] as? NSDictionary,
                  let frame = CGRect(dictionaryRepresentation: bounds)
            else { return nil }
            return frame
        }
    }

    /// The window's frame (CG global coordinates) while it is on screen; nil when minimized, closed, or in another Space.
    static func frame(windowID: Int) -> CGRect? {
        guard let info = (CGWindowListCopyWindowInfo([.optionIncludingWindow], CGWindowID(windowID)) as? [[String: Any]])?.first,
              info[kCGWindowIsOnscreen as String] as? Bool == true,
              let bounds = info[kCGWindowBounds as String] as? NSDictionary
        else { return nil }
        return CGRect(dictionaryRepresentation: bounds)
    }

    /// The process that owns the window, on screen or not; nil when the window is gone.
    static func ownerPID(windowID: Int) -> Int? {
        guard let info = (CGWindowListCopyWindowInfo([.optionIncludingWindow], CGWindowID(windowID)) as? [[String: Any]])?.first,
              let pid = info[kCGWindowOwnerPID as String] as? Int32
        else { return nil }
        return Int(pid)
    }

    /// Whether `panel` is the normal window right above `target` on screen.
    static func isDirectlyAbove(panel: Int, target: Int) -> Bool {
        guard let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] else { return false }
        let ids = list.filter { ($0[kCGWindowLayer as String] as? Int) == 0 }.compactMap { $0[kCGWindowNumber as String] as? Int }
        guard let panelIndex = ids.firstIndex(of: panel), let targetIndex = ids.firstIndex(of: target) else { return false }
        return panelIndex == targetIndex - 1
    }

    /// An app's normal windows on screen, front to back, with their titles. The window server gives titles only with
    /// Screen Recording access; without it they come from Accessibility, matched to the windows by frame.
    static func titledWindows(bundleID: String) -> [PickyDeviceControlTabWindowMatch.Window] {
        let pids = Set(NSRunningApplication.runningApplications(withBundleIdentifier: bundleID).map(\.processIdentifier))
        guard !pids.isEmpty,
              let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]]
        else { return [] }
        var windows: [(window: PickyDeviceControlTabWindowMatch.Window, pid: pid_t, frame: CGRect)] = list.compactMap { info in
            guard (info[kCGWindowLayer as String] as? Int) == 0,
                  let pid = info[kCGWindowOwnerPID as String] as? pid_t, pids.contains(pid),
                  let id = info[kCGWindowNumber as String] as? Int,
                  let bounds = info[kCGWindowBounds as String] as? NSDictionary,
                  let frame = CGRect(dictionaryRepresentation: bounds), frame.width > 40, frame.height > 40
            else { return nil }
            let name = (info[kCGWindowName as String] as? String).flatMap { $0.isEmpty ? nil : $0 }
            return (PickyDeviceControlTabWindowMatch.Window(windowID: id, title: name), pid, frame)
        }
        if !windows.isEmpty, windows.allSatisfy({ $0.window.title == nil }), AXIsProcessTrusted() {
            // One budget for the whole read, shared across processes: a hung browser must not hold the main actor.
            let deadline = ProcessInfo.processInfo.systemUptime + accessibilityBudget
            let axTitles = Set(windows.map(\.pid)).flatMap { accessibilityWindowTitles(pid: $0, deadline: deadline) }
            for index in windows.indices {
                let frame = windows[index].frame
                windows[index].window.title = axTitles.first { abs($0.frame.minX - frame.minX) < 2 && abs($0.frame.minY - frame.minY) < 2
                    && abs($0.frame.width - frame.width) < 2 && abs($0.frame.height - frame.height) < 2 }?.title
            }
        }
        return windows.map(\.window)
    }

    /// How long the Accessibility fallback may hold the main actor in all. A call already waiting finishes within
    /// its own 0.25 s timeout, so the worst case is the budget plus one such wait.
    private static let accessibilityBudget: TimeInterval = 0.5

    private static func accessibilityWindowTitles(pid: pid_t, deadline: TimeInterval) -> [(title: String, frame: CGRect)] {
        guard ProcessInfo.processInfo.systemUptime < deadline else { return [] }
        let app = AXUIElementCreateApplication(pid)
        // Short replies, the front windows only, and no further window once the budget is spent.
        AXUIElementSetMessagingTimeout(app, 0.25)
        var value: CFTypeRef?
        guard AXUIElementCopyAttributeValue(app, kAXWindowsAttribute as CFString, &value) == .success,
              let windows = value as? [AXUIElement] else { return [] }
        return windows.prefix(8).compactMap { window in
            guard ProcessInfo.processInfo.systemUptime < deadline else { return nil }
            var title: CFTypeRef?
            var position: CFTypeRef?
            var size: CFTypeRef?
            guard AXUIElementCopyAttributeValue(window, kAXTitleAttribute as CFString, &title) == .success, let title = title as? String,
                  AXUIElementCopyAttributeValue(window, kAXPositionAttribute as CFString, &position) == .success,
                  AXUIElementCopyAttributeValue(window, kAXSizeAttribute as CFString, &size) == .success,
                  let position, let size, CFGetTypeID(position) == AXValueGetTypeID(), CFGetTypeID(size) == AXValueGetTypeID()
            else { return nil }
            var origin = CGPoint.zero
            var extent = CGSize.zero
            AXValueGetValue(position as! AXValue, .cgPoint, &origin)
            AXValueGetValue(size as! AXValue, .cgSize, &extent)
            return (title, CGRect(origin: origin, size: extent))
        }
    }
}
