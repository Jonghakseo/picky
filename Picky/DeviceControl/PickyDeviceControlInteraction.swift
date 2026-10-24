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

    var kind: Kind
    /// Who asked: the CLI caller's label (a Pickle name, "Pi terminal").
    var callerLabel: String
    /// Display names of the apps the run operates.
    var appNames: [String]
}

@MainActor
protocol PickyDeviceControlApproving: AnyObject {
    /// Returns true only for an explicit allow. Closing, timing out, and denying all return false.
    func requestApproval(_ request: PickyDeviceControlApprovalRequest) async -> Bool
}

@MainActor
protocol PickyDeviceControlPresenting: AnyObject {
    func runStarted(appName: String?, totalSteps: Int)
    func stepStarted(number: Int, total: Int, appName: String?)
    /// Rings an input target. `frame` is in global display coordinates (top-left origin).
    func highlight(frame: CGRect)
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
    /// Activations the executor causes itself (launching an app) are ignored for this long.
    func suppressActivations(for seconds: TimeInterval)
    /// Set once the user takes over; stays set until `begin`.
    var interruption: PickyDeviceControlInterruption? { get }
}

/// What the watcher decides from one event. Pure, so the rules are testable without a window server.
enum PickyDeviceControlInterventionPolicy {
    enum Event: Equatable, Sendable {
        case appActivated(pid: Int)
        /// Global display coordinates, top-left origin.
        case leftMouseDown(point: CGPoint)
        /// A key went down while `frontmostPID` was the front app.
        case keyDown(frontmostPID: Int?)
    }

    struct Watch: Equatable, Sendable {
        var pids: Set<Int> = []
        var frames: [CGRect] = []
        var activationsSuppressed = false
    }

    static func interruption(for event: Event, watch: Watch) -> PickyDeviceControlInterruption? {
        switch event {
        case .appActivated(let pid):
            guard !watch.activationsSuppressed, watch.pids.contains(pid) else { return nil }
            return .userActivatedTarget
        case .leftMouseDown(let point):
            return watch.frames.contains(where: { $0.contains(point) }) ? .userInteractedWithTarget : nil
        case .keyDown(let frontmostPID):
            guard let frontmostPID, watch.pids.contains(frontmostPID) else { return nil }
            return .userInteractedWithTarget
        }
    }
}
