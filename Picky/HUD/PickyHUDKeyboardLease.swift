//
//  PickyHUDKeyboardLease.swift
//  Picky
//
//  The Pickle composer makes Picky the frontmost app while the user types in
//  it, so the app they came from stops showing a caret. Picky has no window of
//  its own to fall back to, so when the card closes the keyboard would stay
//  with Picky and typed keys would go nowhere. This remembers the app the user
//  came from, hands activation back to it, and names it to context capture in
//  the meantime: a request typed in the composer is about that app, not Picky.
//

import AppKit
import os

@MainActor
enum PickyHUDKeyboardLease {
    /// The app the user came from, while Picky is frontmost only because a HUD panel took the keyboard.
    private nonisolated static let previousPID = OSAllocatedUnfairLock<pid_t?>(initialState: nil)
    private static var observers: [NSObjectProtocol] = []

    private nonisolated static var frontmostIsPicky: Bool {
        NSWorkspace.shared.frontmostApplication?.processIdentifier == ProcessInfo.processInfo.processIdentifier
    }

    private nonisolated static var previousApp: NSRunningApplication? {
        guard let pid = previousPID.withLock({ $0 }), let app = NSRunningApplication(processIdentifier: pid),
              !app.isTerminated else { return nil }
        return app
    }

    /// The app a context packet should describe: the frontmost one, or the one the user came from while the
    /// composer holds Picky in front.
    nonisolated static func applicationForContext() -> NSRunningApplication? {
        let front = NSWorkspace.shared.frontmostApplication
        guard frontmostIsPicky, let previousApp else { return front }
        return previousApp
    }

    /// A HUD panel became key. While another app is still frontmost, that app is the one to return to.
    static func panelBecameKey() {
        guard !frontmostIsPicky, let front = NSWorkspace.shared.frontmostApplication else { return }
        previousPID.withLock { $0 = front.processIdentifier }
        observeEndOfLeaseIfNeeded()
    }

    /// The panel gave up typing (its card closed, or the dock was minimized).
    static func yield(from panel: NSPanel) {
        guard let app = previousApp else {
            handKeyToOrdinaryWindow(from: panel)
            return
        }
        // The user works in another Picky window, or already went to another app.
        if let key = NSApp.keyWindow, key !== panel { return }
        previousPID.withLock { $0 = nil }
        guard frontmostIsPicky else { return }
        NSApp.yieldActivation(to: app)
        let activated = app.activate(from: .current, options: [])
        PickyHUDFocusDiagnostics.record("keyboard returned to \(app.bundleIdentifier ?? "?"): accepted=\(activated)")
    }

    /// An ordinary Picky window: the Hub, or a titled viewer at the normal level (review, report, tool history).
    /// The viewers are panels that cannot become main, so `canBecomeMain` alone misses them. HUD panels and the
    /// popovers they open are neither titled nor main, and keep the lease.
    static func isOrdinaryWindow(_ window: NSWindow) -> Bool {
        if window is PickyHUDPanel { return false }
        return window.canBecomeMain || (window.level == .normal && window.styleMask.contains(.titled))
    }

    /// The card closed with nobody to return to because the user opened an ordinary Picky window from it. The
    /// HUD panel would keep the keyboard and typed keys would go nowhere, so that window takes it.
    private static func handKeyToOrdinaryWindow(from panel: NSPanel) {
        guard frontmostIsPicky, NSApp.keyWindow === panel else { return }
        NSApp.orderedWindows.first { $0.isVisible && $0.canBecomeKey && isOrdinaryWindow($0) }?.makeKey()
    }

    /// The lease ends when the user leaves Picky, or starts working in one of its ordinary windows (the Hub, the
    /// review window). Handing activation back after that would push the window behind the other app.
    private static func observeEndOfLeaseIfNeeded() {
        guard observers.isEmpty else { return }
        let center = NotificationCenter.default
        observers = [
            center.addObserver(forName: NSApplication.didResignActiveNotification, object: nil, queue: .main) { _ in
                previousPID.withLock { $0 = nil }
            },
            center.addObserver(forName: NSWindow.didBecomeKeyNotification, object: nil, queue: .main) { notification in
                MainActor.assumeIsolated {
                    guard let window = notification.object as? NSWindow, isOrdinaryWindow(window) else { return }
                    previousPID.withLock { $0 = nil }
                }
            },
        ]
    }
}
