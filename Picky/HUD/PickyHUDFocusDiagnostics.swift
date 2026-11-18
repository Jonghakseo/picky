//
//  PickyHUDFocusDiagnostics.swift
//  Picky
//
//  Records who holds activation, key status, and pointer ownership for two
//  minutes after a notification opens a Pickle. That path sometimes left the
//  card on screen with clicks and keys going nowhere until the user switched
//  apps and back, and nothing in the logs said which state was wrong.
//
//  Read with:
//    log show --last 10m --predicate 'subsystem == "com.jonghakseo.picky" AND category == "hud-focus"'
//

import AppKit

@MainActor
enum PickyHUDFocusDiagnostics {
    private static let window: TimeInterval = 120
    private static let maxEventsPerKind = 30
    private static var armedUntil = Date.distantPast
    private static var eventCounts: [String: Int] = [:]
    private static var activationObservers: [NSObjectProtocol] = []

    static var isArmed: Bool { Date() < armedUntil }

    /// Starts a recording window and schedules snapshots after activation has had time to settle.
    static func arm(reason: String, panels: @escaping @MainActor () -> [PickyHUDPanel]) {
        armedUntil = Date().addingTimeInterval(window)
        eventCounts = [:]
        observeActivationIfNeeded(panels: panels)
        record("armed: \(reason)", panels: panels())
        for delay in [0.3, 1.0, 3.0] {
            DispatchQueue.main.asyncAfter(deadline: .now() + delay) {
                MainActor.assumeIsolated { record("settled +\(delay)s", panels: panels()) }
            }
        }
    }

    /// One line with the app state and each given panel's state. Does nothing outside a recording window.
    static func record(_ event: String, panels: [PickyHUDPanel] = []) {
        guard isArmed else { return }
        // Repeating kinds (pointer ownership, key presses) are capped; the text after ":" varies.
        let kind = event.split(separator: ":", maxSplits: 1).first.map(String.init) ?? event
        let count = eventCounts[kind, default: 0] + 1
        eventCounts[kind] = count
        guard count <= maxEventsPerKind else { return }
        note(event, panels: panels)
    }

    /// One line whether or not a recording window is open, for the rare events worth keeping every time
    /// (a panel whose key state had to be repaired).
    static func note(_ event: String, panels: [PickyHUDPanel] = []) {
        let panelStates = panels.map(describe).joined(separator: " ")
        PickyLog.notice(.hudFocus, prefix: "🔎", message: "\(event) | \(describeApp())\(panelStates.isEmpty ? "" : " | " + panelStates)")
    }

    private static func describeApp() -> String {
        let front = NSWorkspace.shared.frontmostApplication?.bundleIdentifier ?? "nil"
        let key = NSApp.keyWindow.map(describe(window:)) ?? "nil"
        let modal = NSApp.modalWindow.map(describe(window:)) ?? "nil"
        return "active=\(NSApp.isActive) policy=\(NSApp.activationPolicy().rawValue) front=\(front) keyWindow=\(key) modal=\(modal)"
    }

    private static func describe(_ panel: PickyHUDPanel) -> String {
        let responder = panel.firstResponder.map { String(describing: type(of: $0)) } ?? "nil"
        return "panel[\(panel.identifier?.rawValue ?? "?") key=\(panel.isKeyWindow) visible=\(panel.isVisible)"
            + " ignoresMouse=\(panel.ignoresMouseEvents) minimized=\(panel.isDockMinimized) responder=\(responder)]"
    }

    private static func describe(window: NSWindow) -> String {
        "\(type(of: window))(\(window.identifier?.rawValue ?? "?"))"
    }

    private static func observeActivationIfNeeded(panels: @escaping @MainActor () -> [PickyHUDPanel]) {
        guard activationObservers.isEmpty else { return }
        let names = [NSApplication.didBecomeActiveNotification, NSApplication.didResignActiveNotification]
        activationObservers = names.map { name in
            NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { _ in
                MainActor.assumeIsolated { record("app \(name.rawValue)", panels: panels()) }
            }
        }
    }
}
