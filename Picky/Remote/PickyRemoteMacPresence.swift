//
//  PickyRemoteMacPresence.swift
//  Picky
//
//  Whether someone is using this Mac, which the gateway asks (`mac.presence`)
//  before it sends a phone a Pickle push the dock already shows here
//  (docs/remote-pwa-implementation.md 2.8). The readings are the ones device
//  control decides on (`PickyMacPresenceSource`, docs/device-control-design.md
//  8.5.6): hardware input with Picky's own input left out, and a hidden screen.
//  The gateway applies its own delay (`MAC_IN_USE_IDLE_SECONDS`). Reading it
//  never opens a permission prompt.
//

import Foundation

struct PickyRemoteMacPresence: Equatable, Sendable {
    /// Seconds since the user's last keyboard, mouse or trackpad input, pointer movement included.
    var idleSeconds: Double
    /// The screen is locked, asleep or showing the screen saver, the login window is in front, or this login session
    /// is not on the console: nobody reads the dock on this Mac.
    var locked: Bool

    /// Reply data of `mac.presence` (`HubMacPresenceSchema` in agentd/src/remote/hub-protocol.ts).
    var wireValue: JSONValue {
        .object(["idleSeconds": .number(idleSeconds), "locked": .bool(locked)])
    }

    /// Displays kept awake (`displayAwakeHolders`) stay out on purpose: a push skipped by mistake is lost for good, and
    /// a video left playing or a keep-awake tool holds the display for hours after the user walked away.
    @MainActor
    static func read(from source: PickyMacPresenceSource, activity: PickyMacUserActivity, now: TimeInterval) -> PickyRemoteMacPresence {
        let idle = activity.observe(hardwareIdle: source.hardwareIdleSeconds(), now: now)
        return PickyRemoteMacPresence(idleSeconds: max(0, idle), locked: source.screenIsHidden())
    }

    @MainActor
    static func current() -> PickyRemoteMacPresence {
        read(from: PickyMacSystemPresence(), activity: .shared, now: ProcessInfo.processInfo.systemUptime)
    }
}
