//
//  PickyDeviceControlSettings.swift
//  Picky
//
//  The user's device control settings as the executor reads them: whether the tool is on, which
//  apps the user blocked, and how long an input waits for the mascot (the action speed). Picky does not ask before operating (docs/device-control-design.md 8.10), so
//  there is no approval state here; the answer a `confirm` question can end in lives with its asker.
//

import Foundation

/// How a `confirm` question ended. Anything but an explicit go-ahead is `deny`.
enum PickyDeviceControlApprovalDecision: Equatable, Sendable {
    case allowOnce
    case deny

    var isAllow: Bool { self == .allowOnce }
}

/// The user's device control settings as one run sees them. Read once when the run starts.
struct PickyDeviceControlUserSettings: Equatable, Sendable {
    /// False when the built-in tool is in the disabled list.
    var isEnabled = true
    /// Bundle identifiers the user blocked, on top of the fixed list.
    var blockedBundleIDs: Set<String> = []
    var actionSpeed: PickyDeviceControlActionSpeed = .standard

    init(isEnabled: Bool = true, blockedBundleIDs: Set<String> = [], actionSpeed: PickyDeviceControlActionSpeed = .standard) {
        self.isEnabled = isEnabled
        self.blockedBundleIDs = blockedBundleIDs
        self.actionSpeed = actionSpeed
    }

    init(_ settings: PickySettings) {
        self.init(
            isEnabled: !settings.disabledBuiltinTools.contains(.deviceControl),
            blockedBundleIDs: Set(settings.deviceControlBlockedBundleIDs),
            actionSpeed: settings.deviceControlActionSpeed
        )
    }
}

/// The executor's way into settings: read them when a run starts.
struct PickyDeviceControlSettingsAccess {
    var read: () -> PickyDeviceControlUserSettings

    /// Device control on, nothing blocked. For tests and previews.
    static let standard = PickyDeviceControlSettingsAccess(read: { PickyDeviceControlUserSettings() })
}
