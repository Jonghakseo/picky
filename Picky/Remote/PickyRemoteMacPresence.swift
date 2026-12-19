//
//  PickyRemoteMacPresence.swift
//  Picky
//
//  Whether someone is using this Mac, which the gateway asks (`mac.presence`)
//  before it sends a phone a Pickle push the dock already shows here
//  (docs/remote-pwa-implementation.md 2.8). Reading it never opens a
//  permission prompt: the input idle time and the login session's state are
//  readable by any app in the session, the same way Chromium measures idle time
//  on macOS.
//

import CoreGraphics
import Foundation

struct PickyRemoteMacPresence: Equatable, Sendable {
    /// Seconds since the last keyboard, mouse or trackpad input in this login session.
    var idleSeconds: Double
    /// The screen is locked or asleep, or this login session is not on the console.
    var locked: Bool

    /// Reply data of `mac.presence` (`HubMacPresenceSchema` in agentd/src/remote/hub-protocol.ts).
    var wireValue: JSONValue {
        .object(["idleSeconds": .number(idleSeconds), "locked": .bool(locked)])
    }

    nonisolated static func current() -> PickyRemoteMacPresence {
        // kCGAnyInputEventType: keyboard, mouse and tablet input, not app-defined events.
        let anyInput = CGEventType(rawValue: ~0)!
        let idle = CGEventSource.secondsSinceLastEventType(.combinedSessionState, eventType: anyInput)
        return PickyRemoteMacPresence(idleSeconds: idle.isFinite ? max(0, idle) : 0, locked: nobodyCanSeeTheScreen())
    }

    /// Also read by device control, which never acts in front of a hidden screen (docs/device-control-design.md 8.5.6).
    nonisolated static func nobodyCanSeeTheScreen() -> Bool {
        if CGDisplayIsAsleep(CGMainDisplayID()) != 0 { return true }
        guard let session = CGSessionCopyCurrentDictionary() as? [String: Any] else { return false }
        if (session["CGSSessionScreenIsLocked"] as? NSNumber)?.boolValue == true { return true }
        if let onConsole = session[kCGSessionOnConsoleKey as String] as? NSNumber, !onConsole.boolValue { return true }
        return false
    }
}
