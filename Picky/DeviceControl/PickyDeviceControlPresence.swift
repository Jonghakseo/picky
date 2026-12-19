//
//  PickyDeviceControlPresence.swift
//  Picky
//
//  Whether the user is using this Mac right now, for device control (docs/device-control-design.md 8.5.6). While they
//  are, Picky acts only from behind their window and hands a step it cannot do there back to them. While they are away,
//  such a step is done in front. Every reading here is free of permission prompts: the input idle time, the login
//  session's state, and the power assertions are readable by any app in the session.
//

import AppKit
import CoreGraphics
import Foundation
import IOKit.pwr_mgt

/// What the executor asks macOS about the user. A protocol so tests decide what the Mac reports.
@MainActor
protocol PickyDeviceControlPresenceSource {
    /// Seconds since the last keyboard, mouse, or trackpad event of the HID system (pointer movement included).
    func hardwareIdleSeconds() -> TimeInterval
    /// The screen is locked, asleep, or showing the screen saver, the login window is in front, or this login session
    /// is not on the console. Keys sent then can land in the lock screen's password field.
    func screenIsHidden() -> Bool
    /// Other processes that keep the display from sleeping (a playing video, a call, a presentation), by name.
    func displayAwakeHolders() -> [String]
}

/// The readings from macOS.
@MainActor
struct PickyDeviceControlSystemPresence: PickyDeviceControlPresenceSource {
    private static let screenSaverBundleID = "com.apple.ScreenSaver.Engine"
    private static let loginWindowBundleID = "com.apple.loginwindow"
    /// Assertion types that keep the display on while nobody touches the Mac.
    private static let displayAssertionTypes: Set<String> = ["PreventUserIdleDisplaySleep", "NoDisplaySleepAssertion"]
    /// The device control engine holds a display assertion ("Cua Driver: an agent is working on this Mac") from its first
    /// call on (measured on 0.77.0, 2026-12-19). An agent at work is not the user: Picky's own engine is its child, and
    /// another cua-driver is another agent.
    private static let agentProcessNames: Set<String> = ["cua-driver"]

    func hardwareIdleSeconds() -> TimeInterval {
        // kCGAnyInputEventType from the HID system's state: hardware input. Events another process posts count only
        // when they go through the HID system, which `PickyDeviceControlUserActivity` accounts for Picky's own.
        let idle = CGEventSource.secondsSinceLastEventType(.hidSystemState, eventType: CGEventType(rawValue: ~0)!)
        return idle.isFinite ? max(0, idle) : 0
    }

    func screenIsHidden() -> Bool {
        if PickyRemoteMacPresence.nobodyCanSeeTheScreen() { return true }
        if NSWorkspace.shared.frontmostApplication?.bundleIdentifier == Self.loginWindowBundleID { return true }
        return !NSRunningApplication.runningApplications(withBundleIdentifier: Self.screenSaverBundleID).isEmpty
    }

    func displayAwakeHolders() -> [String] {
        var unmanaged: Unmanaged<CFDictionary>?
        guard IOPMCopyAssertionsByProcess(&unmanaged) == kIOReturnSuccess,
              let byPID = unmanaged?.takeRetainedValue() as? [NSNumber: [[String: Any]]] else { return [] }
        let own = Int(ProcessInfo.processInfo.processIdentifier)
        return byPID.compactMap { pid, assertions -> String? in
            guard pid.intValue != own, Self.parentPID(of: pid.intValue) != own else { return nil }
            if let name = assertions.lazy.compactMap({ $0["Process Name"] as? String }).first, Self.agentProcessNames.contains(name) { return nil }
            let holds = assertions.contains { assertion in
                guard let type = assertion[kIOPMAssertionTypeKey] as? String, Self.displayAssertionTypes.contains(type) else { return false }
                return (assertion[kIOPMAssertionLevelKey] as? NSNumber)?.intValue != 0
            }
            guard holds else { return nil }
            return assertions.lazy.compactMap { $0["Process Name"] as? String }.first ?? "pid \(pid.intValue)"
        }.sorted()
    }

    private static func parentPID(of pid: Int) -> Int? {
        var info = kinfo_proc()
        var size = MemoryLayout<kinfo_proc>.stride
        var name: [Int32] = [CTL_KERN, KERN_PROC, KERN_PROC_PID, Int32(pid)]
        guard sysctl(&name, 4, &info, &size, nil, 0) == 0, size > 0 else { return nil }
        return Int(info.kp_eproc.e_ppid)
    }
}

/// When the user counts as using the Mac. Pure, so the rule is testable without a Mac's state.
enum PickyDeviceControlPresencePolicy {
    /// No hardware input for this long on an unlocked screen, with nothing keeping the display awake, means the user is
    /// away. Longer than the phone push rule's two minutes (`MAC_IN_USE_IDLE_SECONDS`): a push skipped by mistake is a
    /// lost notice, while a step done in front by mistake moves the user's window. Five minutes covers reading, thinking,
    /// or an audio-only call without touching anything, and stays under macOS's default ten-minute display sleep on
    /// power, after which the screen counts as hidden and nothing is done in front (design 8.5.6).
    static let awaySeconds: TimeInterval = 300

    enum Decision: Equatable, Sendable {
        case inUse(Reason)
        /// The user is away, but the screen is locked or hidden: nothing may be done in front of it.
        case screenHidden
        case away
    }

    enum Reason: Equatable, Sendable {
        /// Hardware input within `awaySeconds`.
        case recentInput
        /// The user clicked, typed, or scrolled since this run started.
        case inputDuringRun
        /// Another app keeps the display awake, as a video, a call, or a presentation does without any input.
        case displayKeptAwake([String])
    }

    /// A hidden screen comes first: nobody uses a locked Mac, and whatever else holds, nothing is done in front of it.
    static func decide(userIdleSeconds: TimeInterval, screenHidden: Bool, displayAwakeHolders: [String], inputDuringRun: Bool) -> Decision {
        if screenHidden { return .screenHidden }
        if inputDuringRun { return .inUse(.inputDuringRun) }
        if userIdleSeconds < awaySeconds { return .inUse(.recentInput) }
        if !displayAwakeHolders.isEmpty { return .inUse(.displayKeptAwake(displayAwakeHolders)) }
        return .away
    }
}

/// When the user last used the Mac, with Picky's own input left out. The HID idle time also resets for events a process
/// posts through the HID system, which the engine's foreground delivery does, so a reading whose last event falls inside
/// one of Picky's own inputs says nothing about the user and the last reading that did is kept. Pure value type.
struct PickyDeviceControlUserActivity: Equatable, Sendable {
    /// How far around one of Picky's inputs an event still counts as Picky's.
    static let ownInputSlack: TimeInterval = 0.5
    /// Picky's own inputs, oldest first, in system uptime seconds. Only the latest few can still hold the last event.
    private(set) var ownInputs: [ClosedRange<TimeInterval>] = []
    /// The latest hardware event known to be the user's, in system uptime seconds.
    private(set) var lastUserInputAt: TimeInterval?
    /// The latest event read as Picky's. The HID system keeps naming it until a newer event comes, so it stays Picky's
    /// after its input window has left the list.
    private(set) var lastPickyEventAt: TimeInterval?

    mutating func pickySentInput(from start: TimeInterval, to end: TimeInterval) {
        ownInputs.append(min(start, end)...max(start, end))
        if ownInputs.count > 16 { ownInputs.removeFirst(ownInputs.count - 16) }
    }

    /// Folds in one reading of the HID idle time and answers the seconds since the user's own last input.
    @discardableResult
    mutating func observe(hardwareIdle: TimeInterval, now: TimeInterval) -> TimeInterval {
        let lastEvent = now - hardwareIdle
        let pickys = ownInputs.contains { $0.lowerBound - Self.ownInputSlack <= lastEvent && lastEvent <= $0.upperBound + Self.ownInputSlack }
            || lastPickyEventAt.map { abs($0 - lastEvent) <= Self.ownInputSlack } == true
        if pickys { lastPickyEventAt = lastEvent } else { lastUserInputAt = max(lastUserInputAt ?? lastEvent, lastEvent) }
        // Nothing known yet, and the only event seen is Picky's: the HID idle time is the closest the user can be.
        return now - (lastUserInputAt ?? lastEvent)
    }
}
