//
//  PickyDeviceControlApprovalState.swift
//  Picky
//
//  What the executor needs to decide whether to ask before it operates another app: the user's
//  device control settings, the answer a question can end in, and the per-task grants that let
//  one answer cover a whole request (docs/device-control-design.md 8.8).
//

import Foundation

/// How an approval question ended. Only `allowOnce` is offered to callers outside Picky; the two
/// wider answers are offered to a session (the main agent or a Pickle).
enum PickyDeviceControlApprovalDecision: Equatable, Sendable {
    case allowOnce
    /// Allowed until the caller session's current task (turn) ends.
    case allowTask
    /// Allowed from now on for sessions; saved in settings.
    case allowAlways
    case deny

    var isAllow: Bool { self != .deny }
}

/// The user's device control settings as one run sees them. Read once when the run starts.
struct PickyDeviceControlUserSettings: Equatable, Sendable {
    /// False when the built-in tool is in the disabled list.
    var isEnabled = true
    var alwaysAllow = false
    /// Bundle identifiers the user blocked, on top of the fixed list.
    var blockedBundleIDs: Set<String> = []

    init(isEnabled: Bool = true, alwaysAllow: Bool = false, blockedBundleIDs: Set<String> = []) {
        self.isEnabled = isEnabled
        self.alwaysAllow = alwaysAllow
        self.blockedBundleIDs = blockedBundleIDs
    }

    init(_ settings: PickySettings) {
        self.init(
            isEnabled: !settings.disabledBuiltinTools.contains(.deviceControl),
            alwaysAllow: settings.deviceControlAlwaysAllow,
            blockedBundleIDs: Set(settings.deviceControlBlockedBundleIDs)
        )
    }
}

/// The executor's two ways into settings: read them, and save "always allow" after the user picks it.
struct PickyDeviceControlSettingsAccess {
    var read: () -> PickyDeviceControlUserSettings
    var setAlwaysAllow: (Bool) -> Void

    /// Device control on, nothing blocked, nothing saved. For tests and previews.
    static let standard = PickyDeviceControlSettingsAccess(read: { PickyDeviceControlUserSettings() }, setAlwaysAllow: { _ in })
}

/// "Allow for this task" answers, kept in memory only. A grant names a session and the task number
/// the daemon stamped on its request; the next task of that session asks again, and a restart forgets all.
@MainActor
final class PickyDeviceControlTaskGrants {
    private static let maxSessions = 128
    private var turnBySession: [String: Int] = [:]

    func grant(sessionID: String, turn: Int) {
        if turnBySession.count >= Self.maxSessions, turnBySession[sessionID] == nil { turnBySession.removeAll() }
        turnBySession[sessionID] = turn
    }

    func isGranted(sessionID: String, turn: Int?) -> Bool {
        guard let turn else { return false }
        return turnBySession[sessionID] == turn
    }
}
