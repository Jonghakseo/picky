//
//  PickyShortcutPause.swift
//  Picky
//
//  "Pause Shortcuts": Push to Talk, Quick Input, and Focus Pickle stop reacting until the user resumes them, from the
//  menu bar, the dock, or Settings. This file holds the rules; `PickyShortcutPauseController` holds the state.
//

import Foundation

/// The app in front, as the reminder rule sees it.
struct PickyShortcutPauseFrontApp: Equatable {
    /// Its `LSApplicationCategoryType` is a game category.
    let isGame: Bool
    /// One of its windows covers a whole display, menu bar area included.
    let isFullScreen: Bool
}

enum PickyShortcutPausePolicy {
    /// A shortcut pressed while paused is looked at once in this time, whether or not it reminds.
    static let reminderInterval: TimeInterval = 30

    /// `public.app-category.games` and its kinds (`public.app-category.action-games`, ...).
    static func isGameCategory(_ category: String?) -> Bool {
        guard let category else { return false }
        return category.hasPrefix("public.app-category.") && category.hasSuffix("games")
    }

    /// A shortcut pressed while paused reminds the user of a pause they may have forgotten. A game or a full-screen
    /// app in front is not interrupted: the pause is most likely there for it.
    static func remindsUser(front: PickyShortcutPauseFrontApp?) -> Bool {
        guard let front else { return true }
        return !front.isGame && !front.isFullScreen
    }

    static func isReminderDue(lastCheckedAt: Date?, now: Date) -> Bool {
        guard let lastCheckedAt else { return true }
        return now.timeIntervalSince(lastCheckedAt) >= reminderInterval
    }
}

/// What a Push to Talk transition does while shortcuts are paused. A press that starts while paused is dropped
/// together with its release. A press that started before the pause keeps its release, so a recording in progress
/// ends and is sent as usual.
struct PickyShortcutPauseGate: Equatable {
    enum Outcome: Equatable {
        case deliver
        /// The press was dropped; the user tried a paused shortcut.
        case blockedPress
        /// The release of a dropped press.
        case dropped
    }

    private(set) var isBlockedPressHeld = false

    mutating func resolve(_ transition: BuddyPushToTalkShortcut.ShortcutTransition, isPaused: Bool) -> Outcome {
        switch transition {
        case .none:
            return .deliver
        case .pressed:
            guard isPaused else { return .deliver }
            isBlockedPressHeld = true
            return .blockedPress
        case .released:
            guard isBlockedPressHeld else { return .deliver }
            isBlockedPressHeld = false
            return .dropped
        }
    }

    mutating func reset() { isBlockedPressHeld = false }
}
