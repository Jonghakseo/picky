//
//  PickyDeviceControlSettings.swift
//  Picky
//
//  The user's device control settings as the executor reads them: whether the tool is on, which
//  apps the user blocked, how long an input waits for the mascot (the action speed), and when the user counts as away
//  (design 8.5.6). Picky does not ask before operating (docs/device-control-design.md 8.10), so
//  there is no approval state here; the answer a `confirm` question can end in lives with its asker.
//

import Foundation

/// How a `confirm` question ended. Anything but an explicit go-ahead is `deny`.
enum PickyDeviceControlApprovalDecision: Equatable, Sendable {
    case allowOnce
    case deny

    var isAllow: Bool { self == .allowOnce }
}

/// How long without hardware input on an unlocked Mac counts as the user being away (design 8.5.6). Stored as minutes.
/// - 2: the phone push rule's "in use" window (`MAC_IN_USE_IDLE_SECONDS`), the shortest pause that still reads as
///   someone who left. Shorter would catch reading or thinking at the desk.
/// - 5: the default since 2026-12-19. Covers reading, thinking, or an audio-only call without touching anything, and
///   stays under macOS's default display sleep on power (10 minutes).
/// - 10 and 15: for a Mac whose display stays on longer (a longer display sleep, or a keep-awake tool the user lets
///   Picky ignore). Once the display sleeps the screen counts as hidden and nothing is done in front, so a choice at or
///   past the display sleep leaves every step to the user.
enum PickyDeviceControlAwayDelay: Int, Codable, CaseIterable, Equatable, Sendable {
    case twoMinutes = 2
    case fiveMinutes = 5
    case tenMinutes = 10
    case fifteenMinutes = 15

    static let standard: PickyDeviceControlAwayDelay = .fiveMinutes

    var seconds: TimeInterval { TimeInterval(rawValue * 60) }

    /// The stored choice; a settings file without one, or with a value from another build, gets the standard delay.
    init(storedMinutes: Int?) {
        self = storedMinutes.flatMap(Self.init(rawValue:)) ?? .standard
    }
}

/// The user's device control settings as one run sees them. Read once when the run starts.
struct PickyDeviceControlUserSettings: Equatable, Sendable {
    /// False when the built-in tool is in the disabled list.
    var isEnabled = true
    /// Bundle identifiers the user blocked, on top of the fixed list.
    var blockedBundleIDs: Set<String> = []
    var actionSpeed: PickyDeviceControlActionSpeed = .standard
    var awayDelay: PickyDeviceControlAwayDelay = .standard
    /// A display assertion held by a keep-awake tool (`PickyDeviceControlKeepAwakeTools`) does not count as the user
    /// being there. Off by default: such a tool keeps the display on whether or not anyone watches, and before this
    /// setting existed it always counted as the user being there.
    var ignoresKeepAwakeTools = false

    init(
        isEnabled: Bool = true, blockedBundleIDs: Set<String> = [], actionSpeed: PickyDeviceControlActionSpeed = .standard,
        awayDelay: PickyDeviceControlAwayDelay = .standard, ignoresKeepAwakeTools: Bool = false
    ) {
        self.isEnabled = isEnabled
        self.blockedBundleIDs = blockedBundleIDs
        self.actionSpeed = actionSpeed
        self.awayDelay = awayDelay
        self.ignoresKeepAwakeTools = ignoresKeepAwakeTools
    }

    init(_ settings: PickySettings) {
        self.init(
            isEnabled: !settings.disabledBuiltinTools.contains(.deviceControl),
            blockedBundleIDs: Set(settings.deviceControlBlockedBundleIDs),
            actionSpeed: settings.deviceControlActionSpeed,
            awayDelay: settings.deviceControlAwayDelay,
            ignoresKeepAwakeTools: settings.deviceControlIgnoresKeepAwakeTools
        )
    }
}

/// The executor's way into settings: read them when a run starts.
struct PickyDeviceControlSettingsAccess {
    var read: () -> PickyDeviceControlUserSettings

    /// Device control on, nothing blocked. For tests and previews.
    static let standard = PickyDeviceControlSettingsAccess(read: { PickyDeviceControlUserSettings() })
}
