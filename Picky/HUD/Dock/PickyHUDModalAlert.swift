//
//  PickyHUDModalAlert.swift
//  Picky
//
//  Runs an app-modal NSAlert raised from the HUD dock so it is always visible.
//

import AppKit

/// The dock panels take clicks without activating Picky. An `NSAlert` started
/// from there opens in an inactive app, and its panel hides on deactivation and
/// sits below the HUD level, so `runModal()` blocks every Picky window behind a
/// prompt nobody can see. Keep the prompt shown and above the HUD instead.
enum PickyHUDModalAlert {
    /// Above the HUD panels (raw level 19) and below the status-bar panels.
    static let windowLevel = NSWindow.Level(rawValue: 20)

    @MainActor
    static func run(_ alert: NSAlert) -> NSApplication.ModalResponse {
        let window = alert.window
        window.hidesOnDeactivate = false
        window.level = windowLevel
        NSApp.activate(ignoringOtherApps: true)
        return alert.runModal()
    }
}
