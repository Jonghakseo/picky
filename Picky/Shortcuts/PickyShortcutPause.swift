//
//  PickyShortcutPause.swift
//  Picky
//
//  "Pause Shortcuts": Push to Talk, Quick Input, and Focus Pickle stop reacting until the user resumes them, from the
//  menu bar, the dock, or Settings. `PickyShortcutPauseController` holds the state.
//

import Foundation

/// What a Push to Talk transition does while shortcuts are paused. A press that starts while paused is dropped
/// together with its release. A press that started before the pause keeps its release, so a recording in progress
/// ends and is sent as usual.
struct PickyShortcutPauseGate: Equatable {
    private(set) var isBlockedPressHeld = false

    /// True when the transition goes on to Push to Talk.
    mutating func delivers(_ transition: BuddyPushToTalkShortcut.ShortcutTransition, isPaused: Bool) -> Bool {
        switch transition {
        case .none:
            return true
        case .pressed:
            guard isPaused else { return true }
            isBlockedPressHeld = true
            return false
        case .released:
            guard isBlockedPressHeld else { return true }
            isBlockedPressHeld = false
            return false
        }
    }

    mutating func reset() { isBlockedPressHeld = false }
}
