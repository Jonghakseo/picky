//
//  PickyMacPresence.swift
//  Picky
//
//  What macOS says about the user in front of this Mac, read the same way by everything in Picky that asks whether the
//  user is there: device control, which acts in front only while they are away (docs/device-control-design.md 8.5.6),
//  and the phone push rule, which skips a push while they use the Mac (`mac.presence`,
//  docs/remote-pwa-implementation.md 2.8). Each asker keeps its own rule and delay on top of these readings. Every reading
//  is free of permission prompts: the HID idle time, the login session's state, and the power assertions are readable
//  by any app in the session.
//

import AppKit
import CoreGraphics
import Foundation
import IOKit.pwr_mgt

/// What Picky asks macOS about the user. A protocol so tests decide what the Mac reports.
@MainActor
protocol PickyMacPresenceSource {
    /// Seconds since the last keyboard, mouse, or trackpad event of the HID system (pointer movement included).
    func hardwareIdleSeconds() -> TimeInterval
    /// The screen is locked, asleep, or showing the screen saver, the login window is in front, or this login session
    /// is not on the console. Nobody reads the screen then, and keys sent can land in the lock screen's password field.
    func screenIsHidden() -> Bool
    /// Other processes that keep the display from sleeping (a playing video, a call, a presentation, a keep-awake tool).
    func displayAwakeHolders() -> [PickyMacDisplayHolder]
}

/// A process that keeps the display from sleeping.
struct PickyMacDisplayHolder: Equatable, Sendable {
    /// The name macOS gives the process in its power assertions, shown to the agent.
    var processName: String
    /// The app's bundle identifier; nil for a command-line tool.
    var bundleID: String?
}

/// The readings from macOS.
@MainActor
struct PickyMacSystemPresence: PickyMacPresenceSource {
    private static let screenSaverBundleID = "com.apple.ScreenSaver.Engine"
    private static let loginWindowBundleID = "com.apple.loginwindow"
    /// Assertion types that keep the display on while nobody touches the Mac.
    private static let displayAssertionTypes: Set<String> = ["PreventUserIdleDisplaySleep", "NoDisplaySleepAssertion"]
    /// The device control engine holds a display assertion ("Cua Driver: an agent is working on this Mac") from its first
    /// call on (measured on 0.77.0, 2026-12-19). Those assertions belong to an agent at work: Picky's own engine is its
    /// child, and another cua-driver is another agent.
    private static let agentProcessNames: Set<String> = ["cua-driver"]

    func hardwareIdleSeconds() -> TimeInterval {
        // kCGAnyInputEventType from the HID system's state: hardware input, plus events other processes post with an HID
        // or default event source (the engine's input, VM 2026-12-20). `PickyMacUserActivity` takes Picky's own out.
        let idle = CGEventSource.secondsSinceLastEventType(.hidSystemState, eventType: CGEventType(rawValue: ~0)!)
        return idle.isFinite ? max(0, idle) : 0
    }

    func screenIsHidden() -> Bool {
        if CGDisplayIsAsleep(CGMainDisplayID()) != 0 { return true }
        if let session = CGSessionCopyCurrentDictionary() as? [String: Any] {
            if (session["CGSSessionScreenIsLocked"] as? NSNumber)?.boolValue == true { return true }
            if let onConsole = session[kCGSessionOnConsoleKey as String] as? NSNumber, !onConsole.boolValue { return true }
        }
        if NSWorkspace.shared.frontmostApplication?.bundleIdentifier == Self.loginWindowBundleID { return true }
        return !NSRunningApplication.runningApplications(withBundleIdentifier: Self.screenSaverBundleID).isEmpty
    }

    func displayAwakeHolders() -> [PickyMacDisplayHolder] {
        var unmanaged: Unmanaged<CFDictionary>?
        guard IOPMCopyAssertionsByProcess(&unmanaged) == kIOReturnSuccess,
              let byPID = unmanaged?.takeRetainedValue() as? [NSNumber: [[String: Any]]] else { return [] }
        let own = Int(ProcessInfo.processInfo.processIdentifier)
        return byPID.compactMap { pid, assertions -> PickyMacDisplayHolder? in
            guard pid.intValue != own, Self.parentPID(of: pid.intValue) != own else { return nil }
            if let name = assertions.lazy.compactMap({ $0["Process Name"] as? String }).first, Self.agentProcessNames.contains(name) { return nil }
            let holds = assertions.contains { assertion in
                guard let type = assertion[kIOPMAssertionTypeKey] as? String, Self.displayAssertionTypes.contains(type) else { return false }
                return (assertion[kIOPMAssertionLevelKey] as? NSNumber)?.intValue != 0
            }
            guard holds else { return nil }
            return PickyMacDisplayHolder(
                processName: assertions.lazy.compactMap { $0["Process Name"] as? String }.first ?? "pid \(pid.intValue)",
                bundleID: NSRunningApplication(processIdentifier: pid_t(pid.intValue))?.bundleIdentifier
            )
        }.sorted { $0.processName < $1.processName }
    }

    private static func parentPID(of pid: Int) -> Int? {
        var info = kinfo_proc()
        var size = MemoryLayout<kinfo_proc>.stride
        var name: [Int32] = [CTL_KERN, KERN_PROC, KERN_PROC_PID, Int32(pid)]
        guard sysctl(&name, 4, &info, &size, nil, 0) == 0, size > 0 else { return nil }
        return Int(info.kp_eproc.e_ppid)
    }
}

/// When the user last used the Mac, with Picky's own input left out. The HID idle time also resets for events another
/// process posts, which the device control engine's input does from behind and in front (VM 2026-12-20), so a reading
/// whose last event falls inside one of Picky's own inputs is Picky's and the last reading of the user's is kept.
/// One record per app (`shared`): device control writes its inputs here and every asker reads through it, so a phone
/// push right after Picky typed in front of an empty Mac still sees the user away. Times are system uptime seconds.
@MainActor
final class PickyMacUserActivity {
    static let shared = PickyMacUserActivity()

    /// How far around one of Picky's inputs an event still counts as Picky's.
    static let ownInputSlack: TimeInterval = 0.5
    /// Picky's own inputs, oldest first. Only the latest few can still hold the last event.
    private(set) var ownInputs: [ClosedRange<TimeInterval>] = []
    /// One input Picky is sending, from `pickyStartsInput` to `pickyEndsInput`.
    struct Input: Hashable, Sendable { fileprivate let id: Int }
    /// When each input Picky is sending now went out; their ends are not known yet. More than one when a cancelled call
    /// is still out while the next one goes.
    private var inputsInFlight: [Input: TimeInterval] = [:]
    private var nextInputID = 0
    /// The latest hardware event known to be the user's.
    private(set) var lastUserInputAt: TimeInterval?
    /// The latest event read as Picky's. The HID system keeps naming it until a newer event comes, so it stays Picky's
    /// after its input window has left the list.
    private(set) var lastPickyEventAt: TimeInterval?

    /// Picky starts sending an input. A reading taken before it ends (another asker, while the engine call is out)
    /// counts an event after this moment as Picky's.
    func pickyStartsInput(at start: TimeInterval) -> Input {
        nextInputID += 1
        let input = Input(id: nextInputID)
        inputsInFlight[input] = start
        return input
    }

    /// `recorded` false: the input ends without leaving its window, as when the user's own input came during it.
    func pickyEndsInput(_ input: Input, at end: TimeInterval, recorded: Bool = true) {
        guard let start = inputsInFlight.removeValue(forKey: input), recorded else { return }
        pickySentInput(from: start, to: end)
    }

    /// Picky's input went out between these two moments, sent all at once (no reading can come in between).
    func pickySentInput(from start: TimeInterval, to end: TimeInterval) {
        ownInputs.append(min(start, end)...max(start, end))
        if ownInputs.count > 16 { ownInputs.removeFirst(ownInputs.count - 16) }
    }

    /// Folds in one reading of the HID idle time and answers the seconds since the user's own last input.
    @discardableResult
    func observe(hardwareIdle: TimeInterval, now: TimeInterval) -> TimeInterval {
        let lastEvent = now - hardwareIdle
        let slack = Self.ownInputSlack
        let pickys = ownInputs.contains { $0.lowerBound - slack <= lastEvent && lastEvent <= $0.upperBound + slack }
            || inputsInFlight.values.contains { $0 - slack <= lastEvent }
            || lastPickyEventAt.map { abs($0 - lastEvent) <= slack } == true
        if pickys { lastPickyEventAt = lastEvent } else { lastUserInputAt = max(lastUserInputAt ?? lastEvent, lastEvent) }
        // Nothing known yet, and the only event seen is Picky's: the HID idle time is the closest the user can be.
        return now - (lastUserInputAt ?? lastEvent)
    }
}
