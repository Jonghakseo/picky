//
//  PickyHUDPanelLevels.swift
//  Picky
//
//  Moves the HUD panels below a system file panel while it is open.
//

import AppKit

/// The HUD panels sit at raw level 19, above the level an `NSOpenPanel` or
/// `NSSavePanel` gets (8 when modal, 0 when not). A HUD panel's frame also
/// covers the transparent space reserved for its card, so a file panel that
/// opens under it loses clicks there: the 2026-11 meeting import panel could
/// not be cancelled because its Cancel button was under the dock's reserve.
/// AppKit resets a file panel's own level when it runs modally, so the HUD
/// panels step down to `.floating` until the file panel closes instead.
@MainActor
enum PickyHUDPanelLevels {
    private static var lowerCount = 0
    private static var savedLevels: [(panel: PickyHUDPanel, level: NSWindow.Level)] = []

    /// Lowers every HUD panel to `.floating` and returns the call that puts them
    /// back. Overlapping calls share one lowering; the last restore ends it.
    static func lower() -> @MainActor () -> Void {
        if lowerCount == 0 {
            savedLevels = NSApp.windows.compactMap { window in
                guard let panel = window as? PickyHUDPanel else { return nil }
                return (panel, panel.level)
            }
            savedLevels.forEach { $0.panel.level = .floating }
        }
        lowerCount += 1
        var restored = false
        return {
            guard !restored else { return }
            restored = true
            lowerCount -= 1
            guard lowerCount == 0 else { return }
            savedLevels.forEach { $0.panel.level = $0.level }
            savedLevels = []
        }
    }

    /// `panel.runModal()` with the HUD panels below it.
    static func runModal(_ panel: NSSavePanel) -> NSApplication.ModalResponse {
        let restore = lower()
        defer { restore() }
        NSApp.activate(ignoringOtherApps: true)
        return panel.runModal()
    }

    /// `panel.begin` with the HUD panels below it until the panel closes.
    static func begin(_ panel: NSSavePanel, completion: @escaping @MainActor (NSApplication.ModalResponse) -> Void) {
        let restore = lower()
        NSApp.activate(ignoringOtherApps: true)
        panel.begin { response in
            MainActor.assumeIsolated {
                restore()
                completion(response)
            }
        }
    }
}
