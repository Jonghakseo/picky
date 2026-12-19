//
//  PickyDeviceControlSystem.swift
//  Picky
//
//  What the device control executor asks macOS directly, outside the engine: the front app, bringing one app
//  forward, and an app's main window title. The executor takes each as an injectable closure.
//

import AppKit
import ApplicationServices

nonisolated enum PickyDeviceControlSystem {
    static func frontApplication() -> PickyDeviceControlFrontRestorePolicy.App? {
        NSWorkspace.shared.frontmostApplication.map {
            PickyDeviceControlFrontRestorePolicy.App(pid: Int($0.processIdentifier), bundleID: $0.bundleIdentifier)
        }
    }

    /// The title of the app's main window, the one its user works in. Bounded so an unresponsive app cannot hold the run.
    static func mainWindowTitle(pid: Int) -> String? {
        let app = AXUIElementCreateApplication(pid_t(pid))
        AXUIElementSetMessagingTimeout(app, 0.5)
        var window: CFTypeRef?
        guard AXUIElementCopyAttributeValue(app, kAXMainWindowAttribute as CFString, &window) == .success,
              let window, CFGetTypeID(window) == AXUIElementGetTypeID() else { return nil }
        var title: CFTypeRef?
        guard AXUIElementCopyAttributeValue(window as! AXUIElement, kAXTitleAttribute as CFString, &title) == .success else { return nil }
        return title as? String
    }

    /// Every running process of an app. The engine's app list can name only one process per bundle id, and not
    /// the one with the windows (measured 2026-10-31: a second Chrome another tool started with its own profile).
    static func runningPIDs(bundleID: String) -> [Int] {
        NSRunningApplication.runningApplications(withBundleIdentifier: bundleID).map { Int($0.processIdentifier) }
    }

    /// Every window macOS knows, front first, by window number. The engine's `z_index` uses the same order but is
    /// renumbered per `list_windows` call, so this is what ranks windows of separate processes against each other.
    static func windowStackOrder() -> [Int] {
        guard let list = CGWindowListCopyWindowInfo([.optionAll, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] else { return [] }
        return list.compactMap { ($0[kCGWindowNumber as String] as? NSNumber)?.intValue }
    }

    /// The app's frontmost ordinary window on screen, from macOS's window list (front first). Owner and number read
    /// without Screen Recording.
    static func frontWindowID(pid: Int) -> Int? {
        guard let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] else { return nil }
        let window = list.first {
            ($0[kCGWindowOwnerPID as String] as? NSNumber)?.intValue == pid && ($0[kCGWindowLayer as String] as? NSNumber)?.intValue == 0
        }
        return (window?[kCGWindowNumber as String] as? NSNumber)?.intValue
    }

    /// The name macOS shows for a running app, or nil when it is not running.
    static func runningAppName(bundleID: String) -> String? {
        NSRunningApplication.runningApplications(withBundleIdentifier: bundleID).first?.localizedName
    }

    /// Brings one app forward without its other windows. Posts no keyboard or mouse event, so the intervention
    /// watcher cannot take it for the user.
    static func activate(_ app: PickyDeviceControlFrontRestorePolicy.App) {
        guard PickyRuntimeEnvironment.allowsUserEnvironmentEffects else { return }
        _ = NSRunningApplication(processIdentifier: pid_t(app.pid))?.activate(options: [])
    }
}
