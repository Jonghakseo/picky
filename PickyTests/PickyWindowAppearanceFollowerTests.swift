//
//  PickyWindowAppearanceFollowerTests.swift
//  PickyTests
//
//  The cursor overlay windows and the stop pill panel draw cards with Picky's
//  surface colors, and have no SwiftUI `preferredColorScheme` root to give them
//  Picky's light or dark mode. Without the follower they take the system's.
//

import AppKit
import Testing
@testable import Picky

@MainActor
struct PickyWindowAppearanceFollowerTests {
    private func store(_ mode: PickyAppearanceMode) -> PickyAppearanceStore {
        let url = FileManager.default.temporaryDirectory
            .appendingPathComponent("picky-appearance-follower-\(UUID().uuidString).json")
        let store = PickyAppearanceStore(settingsStore: PickySettingsStore(url: url))
        store.adopt(mode)
        return store
    }

    /// Never ordered in.
    private func window() -> NSWindow {
        NSWindow(contentRect: NSRect(x: 0, y: 0, width: 10, height: 10), styleMask: [.borderless], backing: .buffered, defer: true)
    }

    private func isDark(_ window: NSWindow) -> Bool? {
        window.appearance.map { $0.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua }
    }

    @Test func windowsTakePickysModeWhenFollowingStartsAndWhenItChanges() {
        let store = store(.dark)
        let existing = window()
        var windows = [existing]
        let follower = PickyWindowAppearanceFollower()

        follower.follow(store) { windows }
        #expect(isDark(existing) == true)

        store.adopt(.light)
        #expect(isDark(existing) == false)

        // The overlay windows are rebuilt when displays change; a new one is given the mode as it is made.
        let rebuilt = window()
        windows = [rebuilt]
        follower.apply(to: rebuilt)
        #expect(isDark(rebuilt) == false)

        store.adopt(.dark)
        #expect(isDark(rebuilt) == true)
    }

    @Test func aWindowMadeBeforeAnyStoreIsFollowedKeepsTheSystemsAppearance() {
        let untouched = window()
        PickyWindowAppearanceFollower().apply(to: untouched)
        #expect(untouched.appearance == nil)
    }
}
