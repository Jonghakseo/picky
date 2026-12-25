//
//  PickyShortcutPause.swift
//  Picky
//
//  "Pause Shortcuts": Push to Talk, Quick Input, and Focus Pickle stop reacting until they are resumed. The user pauses
//  them from the menu bar, the dock, or Settings; Picky pauses them by itself while a full-screen game or an app the
//  user listed is in front. This file holds the settings, the state, and the rules; `PickyShortcutPauseController`
//  watches the app in front and publishes the result.
//

import Foundation

/// An app the user chose to pause shortcuts in, whether or not it is full screen.
struct PickyShortcutPauseApp: Codable, Equatable, Identifiable {
    var bundleID: String
    /// The app's name when it was added, shown in Settings and in the menu bar note.
    var name: String

    var id: String { bundleID }
}

struct PickyShortcutPauseSettings: Codable, Equatable {
    /// Pause while an app of a game category is in front and full screen.
    var pausesDuringGames: Bool
    var apps: [PickyShortcutPauseApp]

    static let defaults = PickyShortcutPauseSettings(pausesDuringGames: true, apps: [])

    init(pausesDuringGames: Bool, apps: [PickyShortcutPauseApp]) {
        self.pausesDuringGames = pausesDuringGames
        self.apps = apps
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        pausesDuringGames = try container.decodeIfPresent(Bool.self, forKey: .pausesDuringGames) ?? Self.defaults.pausesDuringGames
        apps = try container.decodeIfPresent([PickyShortcutPauseApp].self, forKey: .apps) ?? []
    }
}

/// The app in front, as the pause rules see it.
struct PickyShortcutPauseFrontApp: Equatable {
    let bundleID: String
    let name: String
    /// Its `LSApplicationCategoryType` is a game category.
    let isGame: Bool
    /// One of its windows covers a whole display, menu bar area included.
    let isFullScreen: Bool
}

enum PickyShortcutPauseCause: Equatable {
    /// The user paused. It lasts until the user resumes or Picky starts again.
    case manual
    /// The app in front paused them. It ends when that app leaves the front.
    case automatic(appName: String)
}

/// The last thing the user did wins over the app in front:
/// - a manual pause stays through a game and after it;
/// - an automatic pause ends when its app leaves the front;
/// - resuming inside that app keeps shortcuts on until the app leaves the front, and the next visit pauses again.
struct PickyShortcutPauseState: Equatable {
    private(set) var isManuallyPaused = false
    private(set) var automaticApp: PickyShortcutPauseApp?
    private(set) var isResumedForAutomaticApp = false

    var cause: PickyShortcutPauseCause? {
        if isManuallyPaused { return .manual }
        if let automaticApp, !isResumedForAutomaticApp { return .automatic(appName: automaticApp.name) }
        return nil
    }

    mutating func pause() {
        // Pausing again inside an app the user resumed in only takes that resume back.
        if automaticApp != nil, isResumedForAutomaticApp {
            isResumedForAutomaticApp = false
        } else if cause == nil {
            isManuallyPaused = true
        }
    }

    mutating func resume() {
        isManuallyPaused = false
        if automaticApp != nil { isResumedForAutomaticApp = true }
    }

    /// `app` is the app in front when it meets an automatic rule, nil otherwise.
    mutating func setAutomaticApp(_ app: PickyShortcutPauseApp?) {
        if app?.bundleID != automaticApp?.bundleID { isResumedForAutomaticApp = false }
        automaticApp = app
    }
}

enum PickyShortcutPausePolicy {
    /// A reminder is not repeated within this time.
    static let reminderInterval: TimeInterval = 30

    /// The app in front when it pauses shortcuts by itself: one the user listed, or a full-screen game.
    static func automaticApp(
        front: PickyShortcutPauseFrontApp?,
        settings: PickyShortcutPauseSettings
    ) -> PickyShortcutPauseApp? {
        guard let front else { return nil }
        if let listed = settings.apps.first(where: { $0.bundleID == front.bundleID }) { return listed }
        guard settings.pausesDuringGames, front.isGame, front.isFullScreen else { return nil }
        return PickyShortcutPauseApp(bundleID: front.bundleID, name: front.name)
    }

    /// `public.app-category.games` and its kinds (`public.app-category.action-games`, ...).
    static func isGameCategory(_ category: String?) -> Bool {
        guard let category else { return false }
        return category.hasPrefix("public.app-category.") && category.hasSuffix("games")
    }

    /// A shortcut pressed while paused reminds the user only of a pause they made themselves and may have forgotten.
    /// A game or a full-screen app in front is not interrupted, and neither is a pause the app in front caused.
    static func remindsUser(cause: PickyShortcutPauseCause?, front: PickyShortcutPauseFrontApp?) -> Bool {
        guard cause == .manual else { return false }
        if let front, front.isGame || front.isFullScreen { return false }
        return true
    }

    static func isReminderDue(lastShownAt: Date?, now: Date) -> Bool {
        guard let lastShownAt else { return true }
        return now.timeIntervalSince(lastShownAt) >= reminderInterval
    }
}

/// The words that say a pause is on and what the toggle does next, the same in the menu bar and in Settings.
struct PickyShortcutPauseMenuPresentation: Equatable {
    /// Why shortcuts are paused; nil while they work.
    let note: String?
    let actionTitle: String

    init(cause: PickyShortcutPauseCause?) {
        note = cause.map(Self.description)
        actionTitle = L10n.t(cause == nil ? "shortcutPause.menu.pause" : "shortcutPause.menu.resume")
    }

    static func description(of cause: PickyShortcutPauseCause) -> String {
        switch cause {
        case .manual: L10n.t("shortcutPause.status.manual")
        case .automatic(let appName): L10n.t("shortcutPause.status.automatic", appName)
        }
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
