//
//  PickyDeviceControlInteraction.swift
//  Picky
//
//  The seams between the executor and everything the user sees or does while a run is active:
//  approval, presentation, and detecting that the user took the target back (design 8.5,
//  plan 7 item 9). The executor knows only these protocols.
//

import CoreGraphics
import Foundation

struct PickyDeviceControlApprovalRequest: Equatable, Sendable {
    enum Kind: Equatable, Sendable {
        /// The run is about to change something in other apps.
        case operate
        /// A `confirm` step: stop here until the user says go.
        case confirm(label: String)
    }

    /// Longest the user is given to answer, summed over every ask of one run. The daemon's own wait
    /// for a run is `maxDurationMs + 120 s` (agentd DEVICE_CONTROL_APPROVAL_WAIT_MS), so one run's
    /// asks together must stay inside this.
    static let runWaitBudget: TimeInterval = 110

    var kind: Kind
    /// Who asked, already worded for the panel (`PickyDeviceControlCallerName`).
    var callerLabel: String
    /// Display names of the apps the run operates.
    var appNames: [String]
    /// True when the caller is a session (the main agent or a Pickle): the question then offers the
    /// task-wide and standing answers. Callers outside Picky only get allow once and deny.
    var isSessionCaller = false
    /// True when the caller's task came from the phone: the question is then posed as the main agent's
    /// own question, which the phone draws, instead of in the Mac's local panel.
    var isRemote = false
    /// How long this ask may wait before it counts as a no.
    var timeout: TimeInterval = PickyDeviceControlApprovalRequest.runWaitBudget
}

/// Words the caller for the approval panel. The app adds the wording itself: a Pickle's title is
/// model-chosen text, so it is trimmed, cut, and quoted after a "Pickle" marker and can never pose as
/// the panel's own sentence.
enum PickyDeviceControlCallerName {
    static let maxTitleCharacters = 40

    /// The session id the daemon gives the main agent's own calls.
    static let mainAgentSessionID = "picky"

    static func display(for caller: PickyDeviceControlCaller, mainAgentName: String = PickyMainAgentNamePolicy.defaultName) -> String {
        guard caller.origin != .external else { return L10n.t("deviceControl.caller.external") }
        if caller.sessionId == mainAgentSessionID { return sanitizedTitle(mainAgentName) ?? PickyMainAgentNamePolicy.defaultName }
        guard let title = sanitizedTitle(caller.label) else { return L10n.t("deviceControl.caller.pickleUntitled") }
        return L10n.t("deviceControl.caller.pickle", title)
    }

    static func sanitizedTitle(_ raw: String?) -> String? {
        guard let raw else { return nil }
        let quotes: Set<Character> = ["\"", "'", "\u{2018}", "\u{2019}", "\u{201C}", "\u{201D}"]
        let flattened = raw.unicodeScalars
            .map { CharacterSet.controlCharacters.contains($0) || CharacterSet.newlines.contains($0) ? " " : Character($0) }
            .filter { !quotes.contains($0) }
        let collapsed = String(flattened).split(separator: " ", omittingEmptySubsequences: true).joined(separator: " ")
        guard !collapsed.isEmpty else { return nil }
        guard collapsed.count > maxTitleCharacters else { return collapsed }
        return String(collapsed.prefix(maxTitleCharacters - 1)) + "\u{2026}"
    }
}

@MainActor
protocol PickyDeviceControlApproving: AnyObject {
    /// Allows only on an explicit answer. Closing, timing out, and denying all return `.deny`.
    func requestApproval(_ request: PickyDeviceControlApprovalRequest) async -> PickyDeviceControlApprovalDecision
    /// Withdraws the question on screen, if any; its `requestApproval` then returns `.deny`.
    func cancelPending()
}

extension PickyDeviceControlApproving {
    func cancelPending() {}
}

/// Where an input step acts, for the mascot to go to. Every frame is in global display coordinates
/// (top-left origin of the primary display), the same space as the engine's accessibility frames.
struct PickyDeviceControlMascotTarget: Equatable, Sendable {
    /// The element the step acts on; nil for `key` and `menu`, which act on the window.
    var element: CGRect?
    var window: CGRect?
    /// The window's id, to find what covers it.
    var windowID: Int?
}

@MainActor
protocol PickyDeviceControlPresenting: AnyObject {
    func runStarted(appName: String?, totalSteps: Int)
    func stepStarted(number: Int, total: Int, appName: String?)
    /// The mascot goes to the target and presses it; the step's action is dispatched when this returns.
    /// Returns at once when nothing can be shown (Reduce Motion, a covered or unknown window) and
    /// never later than two seconds after the call. Returns early when the calling task is cancelled.
    func approach(_ target: PickyDeviceControlMascotTarget) async
    /// The step that began with `approach` is done. A success spreads a ripple, a failure shakes the
    /// mascot's head. Does nothing when that step showed no target.
    func stepEnded(succeeded: Bool)
    /// The run is over: the ring goes, the mascot returns to the cursor, and the chip clears.
    func runEnded()
}

enum PickyDeviceControlInterruption: Equatable, Sendable {
    /// The user brought the target app to the front.
    case userActivatedTarget
    /// The user clicked or typed in the target window.
    case userInteractedWithTarget

    var detail: String {
        switch self {
        case .userActivatedTarget: "The user switched to the app being operated."
        case .userInteractedWithTarget: "The user clicked or typed in the window being operated."
        }
    }
}

@MainActor
protocol PickyDeviceControlIntervening: AnyObject {
    /// Starts watching. Every `begin` is paired with an `end`.
    func begin()
    func end()
    /// The apps and windows to protect. Called again whenever the run reads a window.
    func watch(pids: Set<Int>, frames: [CGRect])
    /// Activations the executor causes itself (launching an app) are ignored for this long, and
    /// only for that app: by process when it is known, by bundle identifier when it is still starting.
    /// Any other app coming to the front still counts.
    func suppressActivations(for seconds: TimeInterval, pid: Int?, bundleID: String?)
    /// Set once the user takes over; stays set until `begin`.
    var interruption: PickyDeviceControlInterruption? { get }
}

/// What the watcher decides from one event. Pure, so the rules are testable without a window server.
enum PickyDeviceControlInterventionPolicy {
    enum Event: Equatable, Sendable {
        case appActivated(pid: Int, bundleID: String? = nil)
        /// Global display coordinates, top-left origin.
        case leftMouseDown(point: CGPoint)
        /// A key went down while `frontmostPID` was the front app.
        case keyDown(frontmostPID: Int?)
    }

    struct Watch: Equatable, Sendable {
        var pids: Set<Int> = []
        var frames: [CGRect] = []
        /// Apps whose activation the executor itself causes right now.
        var suppressedPIDs: Set<Int> = []
        var suppressedBundleIDs: Set<String> = []
    }

    static func interruption(for event: Event, watch: Watch) -> PickyDeviceControlInterruption? {
        switch event {
        case .appActivated(let pid, let bundleID):
            guard watch.pids.contains(pid), !watch.suppressedPIDs.contains(pid) else { return nil }
            if let bundleID, watch.suppressedBundleIDs.contains(bundleID) { return nil }
            return .userActivatedTarget
        case .leftMouseDown(let point):
            return watch.frames.contains(where: { $0.contains(point) }) ? .userInteractedWithTarget : nil
        case .keyDown(let frontmostPID):
            guard let frontmostPID, watch.pids.contains(frontmostPID) else { return nil }
            return .userInteractedWithTarget
        }
    }
}
